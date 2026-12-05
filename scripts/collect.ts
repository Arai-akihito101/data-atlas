import { createHash } from "node:crypto";
import { readBounded } from "../packages/core/errors.ts";
import { catalog } from "../packages/core/catalog.ts";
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
import { validatePlan } from "./collection-plan.ts";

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
  const units = validatePlan(planPath ? JSON.parse(await readFile(planPath, "utf8")) : eligible.flatMap(dataset =>
    [[2000, 2009], [2010, 2019], [2020, 2024]].map(([start, end]) =>
      ({ id: `${dataset.id}-${start}`, dataset: dataset.id, region: ["BRA", "DEU", "JPN", "USA"], start, end }))),
    id => eligible.some(dataset => dataset.id === id));
  const savedState = await archive.read(`runs/${run}/state.json`);
  if (savedState) {
    const saved = JSON.parse(await readBounded(savedState, 8192));
    if (saved.plan !== createHash("sha256").update(JSON.stringify(units)).digest("hex")) throw new Error("Run ID belongs to a different plan");
    if (saved.status === "committed") { console.log("WDI run already committed"); return; }
  }
  const last = await readFile(ledger, "utf8").catch(error => {
    if (error.code === "ENOENT") return "0";
    throw error;
  });
  if (!/^\d+$/.test(last) || Date.now() - Number(last) < connector.rate_limit.min_run_interval_ms) {
    throw new AtlasError("BUDGET_EXHAUSTED", "Collection interval has not elapsed");
  }
  const bulkControl = await archive.read("control/wdi-bulk-state.json");
  if (bulkControl) {
    const { api_retry_not_before_ms } = JSON.parse(await readBounded(bulkControl, 8192));
    if (api_retry_not_before_ms !== undefined &&
        (!Number.isSafeInteger(api_retry_not_before_ms) || Date.now() < api_retry_not_before_ms)) {
      throw new AtlasError("BUDGET_EXHAUSTED", "World Bank API Retry-After is active");
    }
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
  }, id => catalog.datasets.some(dataset => dataset.id === id && dataset.capabilities.licensed));
  console.log("Verified delivery", release?.id);
}
withCollectionLock(main).catch(error => {
  console.error(failure(error).body);
  process.exitCode = 1;
});
