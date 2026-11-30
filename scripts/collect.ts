import { configuredTransport } from "../packages/connector-runtime/transport.ts";
import { readFile, writeFile } from "node:fs/promises";
import { createWorldBankCollector } from "../packages/connector-runtime/world-bank.ts";
import { AtlasError, failure } from "../packages/core/errors.ts";
import { canUse, requireDistribution } from "../packages/license-engine/index.ts";
import { LocalStore } from "../packages/storage/local.ts";
import { deliveryRoot, localDelivery } from "../packages/delivery/local.ts";
import { previousRelease } from "./release.ts";
import { validateRegistry } from "./validate.ts";
import { withCollectionLock } from "./live-lock.ts";
import { update } from "./update.ts";
import type { Unit } from "./update.ts";

const ledger = new URL("../.atlas-collection-last-run", import.meta.url);
async function main() {
  const { connector, datasets, licenseMap, base } = validateRegistry();
  const [run, ...selected] = process.argv.slice(2);
  if (!run || !/^[a-z0-9-]{1,64}$/.test(run)) throw new AtlasError("INVALID_PARAMETER", "Supply a run ID, then optional dataset IDs");
  const store = new LocalStore(deliveryRoot());
  const previous = await previousRelease(store);
  if (!previous) throw new AtlasError("INVALID_PARAMETER", "Bootstrap the first delivery release before collection");
  const archive = new LocalStore(process.env.ATLAS_ARCHIVE_DIR ?? ".atlas-archive");
  const allowed = (id: string) => datasets.some(dataset => dataset.id === id && dataset.capabilities.licensed &&
    !previous.revoked.includes(id) && canUse(base, ["cache", "transformation", "third_party"]) &&
    canUse(licenseMap.get(dataset.license_id), ["cache", "transformation", "third_party"]));
  if (selected.some(id => !allowed(id))) throw new AtlasError("LICENSE_RESTRICTED", "Requested dataset is not approved for collection");
  const eligible = datasets.filter(dataset => allowed(dataset.id) && (!selected.length || selected.includes(dataset.id)));
  if (!eligible.length) throw new AtlasError("LICENSE_RESTRICTED", "No approved datasets");
  const planPath = process.env.ATLAS_COLLECTION_PLAN;
  const units: Unit[] = planPath ? JSON.parse(await readFile(planPath, "utf8")) : eligible.flatMap(dataset =>
    [[2000, 2009], [2010, 2019], [2020, 2024]].map(([start, end]) =>
      ({ id: `${dataset.id}-${start}`, dataset: dataset.id, region: ["BRA", "DEU", "JPN", "USA"], start, end })));
  if (!Array.isArray(units) || !units.length || units.length > 300 ||
      units.some(unit => !unit || typeof unit.id !== "string" || !/^[a-z0-9-]{1,80}$/.test(unit.id) ||
        !eligible.some(dataset => dataset.id === unit.dataset) || !Array.isArray(unit.region) ||
        unit.region.length < 1 || unit.region.length > 30 || new Set(unit.region).size !== unit.region.length ||
        unit.region.some(entity => typeof entity !== "string" || !/^[A-Z]{3}$/.test(entity)) ||
        !Number.isInteger(unit.start) || !Number.isInteger(unit.end) || unit.start < 1900 || unit.end > 2100 ||
        unit.end < unit.start || unit.end - unit.start >= 10) || new Set(units.map(unit => unit.id)).size !== units.length) {
    throw new AtlasError("INVALID_PARAMETER", "Invalid collection plan or unit scope");
  }
  const last = await readFile(ledger, "utf8").catch(error => {
    if (error.code === "ENOENT") return "0";
    throw error;
  });
  if (!/^\d+$/.test(last) || Date.now() - Number(last) < connector.rate_limit.min_run_interval_ms) {
    throw new AtlasError("BUDGET_EXHAUSTED", "Collection interval has not elapsed");
  }
  await writeFile(ledger, String(Date.now()));
  const transport = configuredTransport();
  let archivePage: Parameters<typeof createWorldBankCollector>[2];
  const collect = createWorldBankCollector(connector, transport, page => archivePage!(page));
  const local = localDelivery(store).delivery;
  const release = await update(archive, store, run, units, async (unit, save) => {
    const dataset = eligible.find(item => item.id === unit.dataset)!;
    requireDistribution(base, licenseMap.get(dataset.license_id)!);
    archivePage = page => save(page.url, page.sha256, page.body);
    return collect(dataset.id, dataset.code, unit.region, unit.start, unit.end);
  }, allowed, async entry => {
    const rows = [];
    for (const chunk of entry.chunks) rows.push(...await local.read(chunk));
    return rows;
  });
  console.log("Verified delivery", release?.id);
}
withCollectionLock(main).catch(error => {
  console.error(failure(error).body);
  process.exitCode = 1;
});
