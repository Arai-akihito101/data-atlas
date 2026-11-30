import sources from "../../registry/sources/world-bank.json" with { type: "json" };
import datasets from "../../registry/datasets/world-bank.json" with { type: "json" };
import licenses from "../../registry/licenses/world-bank.json" with { type: "json" };
import snapshots from "../../data/snapshots.json" with { type: "json" };
import type { Catalog, Snapshot } from "../../packages/core/types.ts";
import { canDistribute } from "../../packages/license-engine/index.ts";

const allLicenses = Object.fromEntries((licenses as Catalog["baseLicense"][]).map(license => [license.id, license]));
const baseLicense = allLicenses[sources.license_id];
const publicSnapshots: Catalog["snapshots"] = Object.fromEntries(
  Object.entries(snapshots).map(([id, snapshot]) => {
    const rows = snapshot.rows.map(([entity, year, value, ...extra]): Snapshot["rows"][number] => {
      if (typeof entity !== "string" || typeof year !== "number" ||
          (value !== null && typeof value !== "number") || extra.length) throw new Error("Invalid compiled observation");
      return [entity, year, value];
    });
    return [id, { ...snapshot, kind: "time_series", rows }];
  })
);
export const catalog: Catalog = {
  datasets: (datasets as Catalog["datasets"]).map(dataset => {
    const licensed = canDistribute(baseLicense) && canDistribute(allLicenses[dataset.license_id]);
    const normalized = licensed && Object.hasOwn(publicSnapshots, dataset.id);
    return { ...dataset, level: normalized ? 4 : dataset.level, capabilities: { ...dataset.capabilities, licensed, normalized } };
  }),
  licenses: allLicenses,
  snapshots: publicSnapshots,
  baseLicense
};
