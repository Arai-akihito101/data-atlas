import { spawnSync } from "node:child_process";
import { mkdir, readFile, writeFile, rename } from "node:fs/promises";
import { resolve, join } from "node:path";

const argument = process.argv[2];
if (!(argument === "1" || argument === "2") || !process.env.ATLAS_ARCHIVE_DIR || !process.env.ATLAS_DELIVERY_DIR) {
  throw new Error("Select stage 1 or 2 and set persistent archive/delivery directories");
}
const stage = Number(argument);
const control = resolve(process.env.ATLAS_ARCHIVE_DIR!, "verification");
await mkdir(control, { recursive: true, mode: 0o700 });
const run = "wdi-expansion-stage-" + stage;
const report = join(control, run + ".json");
const verified = async (path: string, expected: number) => {
  const match = await readFile(path, "utf8").catch(error => { if (error.code === "ENOENT") return ""; throw error; });
  if (!match) return false;
  const data = JSON.parse(match);
  return data.mode === "all_rows" && data.scopes?.length === expected && data.scopes.every((scope: { pages?: unknown[] }) => scope.pages?.length);
};
if (await verified(report, 20)) {
  console.log("This stage is already collected and independently verified");
  process.exit(0);
}
if (stage === 2 && !await verified(join(control, "wdi-expansion-stage-1.json"), 20)) {
  throw new Error("Complete and independently verify WDI stage 1 first");
}
const ledger = await readFile(new URL("../.atlas-collection-last-run", import.meta.url), "utf8").catch(error => {
  if (error.code === "ENOENT") return "";
  throw error;
});
if (!/^\d{1,16}$/.test(ledger) || !Number.isSafeInteger(Number(ledger)) || Number(ledger) <= 0) {
  throw new Error("Restore the original WDI collection ledger before resuming expansion");
}
const env = { ...process.env, ATLAS_COLLECTION_PLAN: `docs/collection-plans/${run}.json` };
const collect = spawnSync(process.execPath, ["scripts/collect.ts", run], { env, stdio: "inherit" });
if (collect.status !== 0) throw collect.error ?? new Error("Collection stopped. The ledger and existing interval still apply.");
const compare = spawnSync(process.execPath, ["scripts/live-compare.ts"], { env, encoding: "utf8", maxBuffer: 4 * 1024 * 1024 });
if (compare.status !== 0) throw compare.error ?? new Error(compare.stderr || "Source comparison failed");
const tmp = report + "." + process.pid + ".tmp";
await writeFile(tmp, compare.stdout, { flag: "wx", mode: 0o600 });
if (!await verified(tmp, 20)) throw new Error("Unexpected independent comparison report");
await rename(tmp, report);
console.log("Verified", run);
