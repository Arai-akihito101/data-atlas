import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { readBounded } from "../packages/core/errors.ts";
import { catalog } from "../packages/core/catalog.ts";
import { configuredTransport } from "../packages/connector-runtime/transport.ts";
import { LocalStore } from "../packages/storage/local.ts";
import { localDelivery } from "../packages/delivery/local.ts";
import type { Observation } from "../packages/core/types.ts";
import { withCollectionLock } from "./live-lock.ts";
import { update } from "./update.ts";
import { compareScopes } from "./compare-scopes.ts";
import type { Scope } from "./compare-scopes.ts";
import { validateBulkCandidate } from "./wdi-bulk-candidate.ts";
import policy from "../registry/policy/collection-v05.json" with { type: "json" };
import connector from "../registry/connectors/world-bank-wdi.json" with { type: "json" };

const hash = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
const ledger = new URL("../.atlas-collection-last-run", import.meta.url);

await withCollectionLock(async () => {
  const [revision, digest, ...extra] = process.argv.slice(2);
  assert.ok(!extra.length && /^\d{4}-\d{2}-\d{2}$/.test(revision ?? "") && Number.isFinite(Date.parse(revision)) &&
    /^[a-f0-9]{64}$/.test(digest ?? ""), "Supply official WDI revision date and trusted candidate SHA-256");
  const { ATLAS_ARCHIVE_DIR, ATLAS_DELIVERY_DIR } = process.env;
  assert.ok(ATLAS_ARCHIVE_DIR && ATLAS_DELIVERY_DIR, "Specify active archive and delivery stores");
  const archive = new LocalStore(ATLAS_ARCHIVE_DIR), delivery = new LocalStore(ATLAS_DELIVERY_DIR);
  const reader = localDelivery(delivery).delivery;
  const { release, revoked } = await reader.current();
  const key = `bulk/wdi/${digest}.json`;
  const control = JSON.parse(await readBounded(await archive.read("control/wdi-bulk-state.json"), 8192));
  assert.equal(control.candidate_sha256, digest, "Review must use the current archived candidate");
  assert.ok(control.origin === policy.wdi_csv.url && Number.isFinite(Date.parse(control.retrieved_at)), "Missing official download provenance");
  const contents = await readBounded(await archive.read(key), 32 * 1024 * 1024);
  assert.equal(hash(contents), digest, "Candidate hash mismatch");
  const allowed = new Set(catalog.datasets.filter(item => item.capabilities.licensed).map(item => item.id));
  const { candidate, series } = validateBulkCandidate(JSON.parse(contents), allowed, revoked);
  assert.equal(control.sha256, candidate.source_zip_sha256);
  const { start, end, countries } = candidate.selected_scope;
  const units = [...series.values()].map(entry => ({ id: entry.dataset.id, dataset: entry.dataset.id, region: countries, start, end }));
  const byId = new Map([...series.values()].map(entry => [entry.dataset.id, entry]));
  const scopes: Scope[] = [];
  const oldRows = async (entry: typeof release.series[string]) => {
    const rows: Observation[] = [];
    for (const chunk of await reader.chunks!(entry)) rows.push(...await reader.read(chunk));
    return rows;
  };
  for (const { dataset, rows, cells } of series.values()) {
    assert.ok(rows.length, "Empty series requires review");
    const old = release.series[dataset.id] ? await oldRows(release.series[dataset.id]) : [];
    const rowKeys = new Set(rows.map(([country, year]) => country + year));
    const blanks = new Set(cells.filter(cell => cell[3] === "").map(([, country, year]) => country + year));
    const explicit = old.filter(row => row[2] === null && blanks.has(row[0] + row[1]));
    for (const row of explicit) if (!rowKeys.has(row[0] + row[1])) {
      rows.push(row);
      rowKeys.add(row[0] + row[1]);
    }
    assert.ok(old.every(([country, year]) => rowKeys.has(country + year)), "Candidate would drop an existing observation");
    const nonNull = rows.filter(row => row[2] !== null);
    const samples = [nonNull[0], nonNull.at(-1)!, nonNull.reduce((a,b) => a[2]! < b[2]! ? a : b),
      nonNull.reduce((a,b) => a[2]! > b[2]! ? a : b), ...explicit];
    const seen = new Set<string>();
    for (const row of samples) {
      const [country, year] = row;
      const key = country + year;
      if (seen.has(key)) continue;
      seen.add(key);
      scopes.push({ id: dataset.id + "-" + key.toLowerCase(), code: dataset.code, entities: [country], start: year, end: year, revision, rows: [row] });
    }
    const blank = cells.find(([, country, year, token]) => token === "" && !seen.has(country + year));
    if (blank) {
      const [, country, year] = blank;
      scopes.push({ id: dataset.id + "-blank-" + country.toLowerCase() + year, code: dataset.code,
        entities: [country], start: year, end: year, revision, rows: [], compareBlank: true });
    }
  }
  assert.ok(scopes.length <= connector.rate_limit.max_requests_per_run, "Independent sample exceeds the request budget");
  const last = Number(await readFile(ledger, "utf8"));
  const now = Date.now();
  assert.ok(Number.isSafeInteger(last) && last > 0 && now >= Math.max(last + connector.rate_limit.min_run_interval_ms,
    control.api_retry_not_before_ms ?? 0), "WDI API interval has not elapsed");
  const transport = configuredTransport();
  await writeFile(ledger, String(now), { mode: 0o600 });
  const report = await compareScopes(scopes, connector, async (url, options) => {
    const reply = await transport(url, options);
    if (reply.status === 429 || reply.status === 503) {
      const until = reply.retryAfter && /^\d{1,9}$/.test(reply.retryAfter) ? Date.now() + Number(reply.retryAfter) * 1000 : Date.parse(reply.retryAfter ?? "");
      if (Number.isFinite(until)) await archive.write("control/wdi-bulk-state.json", new TextEncoder().encode(JSON.stringify({ ...control, api_retry_not_before_ms: until })));
    }
    return reply;
  });
  const run = "wdi-bulk-" + digest.slice(0, 40);
  const published = await update(archive, delivery, run, units, async (unit, save) => {
    const entry = byId.get(unit.dataset)!;
    const raw = new TextEncoder().encode(JSON.stringify({ source_zip_sha256: candidate.source_zip_sha256,
      candidate_sha256: digest, revision, source_cells: entry.cells,
      independent: report.scopes.filter(scope => scope.scope.startsWith(unit.dataset + "-")) }));
    const sha256 = hash(raw);
    await save(control.origin, sha256, raw);
    const rows = entry.rows.sort(([a, x], [b, y]) => a.localeCompare(b, "en") || x - y);
    const entities = Object.fromEntries(countries.map(code => [code, release.series[unit.dataset]?.entities[code] ?? code]));
    return { kind: "time_series", dataset_id: unit.dataset, rows, entities,
      provenance: { source_url: control.origin, source_updated_at: revision, retrieved_at: control.retrieved_at,
        sha256: hash(JSON.stringify([sha256])), pages: [{ url: control.origin, sha256 }] } };
  }, id => allowed.has(id) && !revoked.includes(id), oldRows);
  console.log(JSON.stringify({ release: published?.id, independent_samples: report.scopes.length }));
});
