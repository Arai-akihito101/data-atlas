import records from "../../registry/catalog-v04.json" with { type: "json" };
import { registerMetadata } from "../catalog/model.ts";
import sources from "../../registry/sources/world-bank.json" with { type: "json" };
import datasets from "../../registry/datasets/world-bank.json" with { type: "json" };
import licenses from "../../registry/licenses/world-bank.json" with { type: "json" };
import type { Catalog } from "./types.ts";
import { canDistribute } from "../license-engine/index.ts";

const allLicenses = Object.fromEntries((licenses as Catalog["baseLicense"][]).map(license => [license.id, license]));
const baseLicense = allLicenses[sources.license_id];
const publicSnapshots: Catalog["snapshots"] = {};
export const catalog: Catalog = {
  datasets: (datasets as Catalog["datasets"]).map(dataset => {
    const licensed = canDistribute(baseLicense) && canDistribute(allLicenses[dataset.license_id]);
    const normalized = licensed && Object.hasOwn(publicSnapshots, dataset.id);
    return { ...dataset, level: normalized ? 4 : dataset.level, capabilities: { ...dataset.capabilities, licensed, normalized } };
  }),
  metadata: registerMetadata(records),
  licenses: allLicenses,
  snapshots: publicSnapshots,
  baseLicense
};
