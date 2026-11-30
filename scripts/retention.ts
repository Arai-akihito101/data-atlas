import { readBounded } from "../packages/core/errors.ts";
import { LocalStore } from "../packages/storage/local.ts";
import type { ObjectStore } from "../packages/storage/index.ts";
import { withCollectionLock } from "./live-lock.ts";

export async function archiveRuns(archive: ObjectStore) {
  const runs: { id: string; updated: number; committed: boolean }[] = [];
  let cursor: string | null = null;
  do {
    const page = await archive.list("runs", { after: cursor ?? undefined });
    for (const item of page.items) {
      const match = /^runs\/([a-z0-9-]+)\/state\.json$/.exec(item.key);
      if (!match) continue;
      const body = await archive.read(item.key);
      if (!body) continue;
      const { updated_at, status } = JSON.parse(await readBounded(body, 8192));
      const updated = Date.parse(updated_at);
      if (!Number.isFinite(updated)) throw new Error("Archive run has invalid retention metadata");
      runs.push({ id: match[1], updated, committed: status === "committed" });
    }
    cursor = page.next;
  } while (cursor);
  return runs.sort((a, b) => b.updated - a.updated);
}

export async function retentionPlan(archive: ObjectStore, days: number, generations: number, now = Date.now()) {
  if (!Number.isInteger(days) || days < 1 || days > 365 || !Number.isInteger(generations) || generations < 1 || generations > 30) throw new Error("Invalid retention policy");
  const runs = await archiveRuns(archive);
  const committed = runs.filter(run => run.committed);
  const kept = new Set(committed.slice(0, generations).map(run => run.id));
  if (committed[0]) kept.add(committed[0].id);
  return runs.filter(run => (run.committed && !kept.has(run.id)) ||
    (run.id !== committed[0]?.id && now - run.updated > days * 86400000)).map(run => run.id);
}

if (import.meta.main) await withCollectionLock(async () => {
  const archive = new LocalStore(process.env.ATLAS_ARCHIVE_DIR ?? ".atlas-archive");
  const [days = "90", generations = "3", apply] = process.argv.slice(2);
  const runs = await retentionPlan(archive, Number(days), Number(generations));
  if (apply !== undefined && apply !== "--apply") throw new Error("Expected --apply or omitted third argument");
  if (apply === "--apply") for (const run of runs) {
    let cursor: string | null = null;
    const prefix = `runs/${run}`;
    do {
      const page = await archive.list(prefix, { after: cursor ?? undefined });
      for (const item of page.items) if (item.key !== `${prefix}/state.json`) await archive.remove(item.key);
      cursor = page.next;
    } while (cursor);
    await archive.remove(`${prefix}/state.json`);
  }
  console.log(JSON.stringify({ expired_runs: runs, mode: apply ? "applied" : "report" }));
});
