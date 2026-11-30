import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { readBounded, AtlasError } from "../packages/core/errors.ts";
import type { Snapshot } from "../packages/core/types.ts";
import type { ObjectStore } from "../packages/storage/index.ts";
import type { SeriesRelease } from "../packages/delivery/model.ts";
import { archiveRuns } from "./retention.ts";
import { activate, prepareSeries, previousRelease } from "./release.ts";

export interface Unit { id: string; dataset: string; region: string[]; start: number; end: number }
export interface Completed {
  snapshot: Snapshot;
  normalized: { key: string; sha256: string; bytes: number };
  raw: { key: string; sha256: string; url: string }[];
  verification: "all_rows_schema_and_key_validation";
}
type Job = { completed: Record<string, Completed>; status: "in_progress" | "review" | "committed"; reason?: string };
const encode = (data: unknown) => new TextEncoder().encode(JSON.stringify(data));

export async function update(
  archive: ObjectStore, delivery: ObjectStore, run: string, units: Unit[],
  fetchUnit: (unit: Unit, save: (url: string, sha256: string, bytes: Uint8Array) => Promise<void>) => Promise<Snapshot>,
  allowed: (id: string) => boolean, lookupOld: (entry: SeriesRelease) => Promise<Snapshot["rows"]>,
  allowedPublish = allowed
) {
  if (!/^[a-z0-9-]{1,64}$/.test(run) || !units.length || new Set(units.map(unit => unit.id)).size !== units.length) throw new Error("Invalid update plan");
  if (units.some(unit => !allowed(unit.dataset))) throw new AtlasError("LICENSE_RESTRICTED", "Update plan includes a restricted dataset");
  const root = `runs/${run}`;
  const state = `${root}/state.json`;
  const previous = await previousRelease(delivery);
  const plan = createHash("sha256").update(encode(units)).digest("hex");
  const existing = await archive.read(state);
  const saved = existing ? JSON.parse(await readBounded(existing, 8192)) as { plan: string; status: Job["status"]; reason?: string } : null;
  if (saved && saved.plan !== plan) throw new Error("Resume requires the original plan and run ID");
  if (saved?.status === "committed") return previous?.release;
  if (!saved && (await archiveRuns(archive)).length >= 5) {
    throw new AtlasError("BUDGET_EXHAUSTED", "Archive run cap reached; review the retention report before the next run");
  }
  const job: Job = { completed: {}, status: "in_progress" };
  const saveState = () => archive.write(state, encode({ plan, status: job.status, reason: job.reason, updated_at: new Date().toISOString() }));
  await saveState();
  try {
    let revision: string | undefined;
    for (const unit of units) {
      const prefix = `${root}/${unit.id}`;
      const checkpoint = `${prefix}/checkpoint.json`;
      const prior = await archive.read(checkpoint);
      if (prior) {
        job.completed[unit.id] = JSON.parse(await readBounded(prior, 1024 * 1024));
        const record = job.completed[unit.id];
        if (!await archive.verify(record.normalized.key, record.normalized.sha256)) throw new Error("Archived normalized checksum mismatch");
        for (const page of record.raw) if (!await archive.verify(page.key, page.sha256)) throw new Error("Archived raw checksum mismatch");
      } else {
        const raw: Completed["raw"] = [];
        const snapshot = await fetchUnit(unit, async (url, sha256, bytes) => {
          if (!/^[a-f0-9]{64}$/.test(sha256) || createHash("sha256").update(bytes).digest("hex") !== sha256) throw new Error("Raw page checksum mismatch");
          const key = `${prefix}/raw/${sha256}.json`;
          await archive.write(key, bytes);
          raw.push({ key, sha256, url });
        });
        if (snapshot.dataset_id !== unit.dataset || snapshot.rows.some(([entity, year]) => !unit.region.includes(entity) || year < unit.start || year > unit.end)) throw new Error("Unexpected update scope");
        if (snapshot.rows.some(row => row[2] !== null)) await prepareSeries(delivery, snapshot);
        if (raw.length !== snapshot.provenance.pages.length || raw.some((page, index) =>
          page.sha256 !== snapshot.provenance.pages[index].sha256 || page.url !== snapshot.provenance.pages[index].url)) throw new Error("Incomplete raw provenance");
        const key = `${prefix}/normalized.csv.gz`;
        const csv = ["entity_id,year,value", ...snapshot.rows.map(row => row.join(","))].join("\n") + "\n";
        const normalized = { key, ...await archive.write(key, gzipSync(csv)) };
        const record: Completed = { snapshot, raw, normalized, verification: "all_rows_schema_and_key_validation" };
        await archive.write(checkpoint, encode(record));
        job.completed[unit.id] = record;
      }
      const updated = job.completed[unit.id].snapshot.provenance.source_updated_at;
      if (revision && revision !== updated) throw new Error("Source revision changed mid-update; review and use a fresh run ID");
      revision = updated;
    }

    const series = { ...previous?.release.series };
    for (const id of new Set(units.map(unit => unit.dataset))) {
      const completed = units.filter(unit => unit.dataset === id).map(unit => job.completed[unit.id].snapshot);
      const rows = completed.flatMap(item => item.rows).sort(([a, y], [b, z]) => a.localeCompare(b, "en") || y - z);
      const first = completed[0];
      const pages = completed.flatMap(item => item.provenance.pages);
      const aggregate: Snapshot = {
        ...first, rows, entities: Object.assign({}, ...completed.map(item => item.entities)),
        provenance: { ...first.provenance, retrieved_at: completed.map(item => item.provenance.retrieved_at).sort().at(-1)!,
          pages, sha256: createHash("sha256").update(JSON.stringify(pages.map(page => page.sha256))).digest("hex") }
      };
      const keys = new Set(rows.map(([entity, year]) => entity + year));
      const old = series[id] ? await lookupOld(series[id]) : [];
      if (old.some(([entity, year]) => !keys.has(entity + year))) {
        throw new Error(`${id}: upstream rows are absent or plan coverage shrank; removal requires review`);
      }
      const keyValues = new Map(old.map(([entity, year, value]) => [entity + year, value]));
      const revised = rows.filter(([entity, year, value]) => keyValues.has(entity + year) && keyValues.get(entity + year) !== value).length;
      const changed = revised > 0 || rows.length !== old.length;
      await archive.write(`${root}/changes/${id}.json`, encode({ before: old.length, after: rows.length, revised,
        added: rows.length - old.length, comparison: "all_rows_against_previous_release", indexed_at: new Date().toISOString() }));
      if (changed || !series[id] || series[id].provenance.source_updated_at !== revision) series[id] = await prepareSeries(delivery, aggregate);
    }
    const release = await activate(delivery, series, allowedPublish);
    job.status = "committed";
    await saveState();
    return release;
  } catch (error) {
    job.status = "review";
    job.reason = error instanceof AtlasError ? error.code : error instanceof Error ? error.message.slice(0, 200) : "UNKNOWN";
    await saveState();
    throw error;
  }
}
