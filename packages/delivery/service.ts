import policy from "../../registry/policy/world-bank.json" with { type: "json" };
import { catalog } from "../core/catalog.ts";
import { createService } from "../core/service.ts";
import type { Delivery } from "./model.ts";

export async function releasedCatalog(delivery: Delivery) {
  const { release, revoked, inventory } = await delivery.current();
  const series = Object.fromEntries(Object.entries(release.series).filter(([id]) =>
    !revoked.includes(id) && catalog.datasets.some(dataset => dataset.id === id && dataset.capabilities.licensed)));
  return {
    catalog: {
      ...catalog,
      datasets: catalog.datasets.map(dataset => {
        const normalized = Object.hasOwn(series, dataset.id);
        return { ...dataset, level: normalized ? 4 as const : dataset.level, capabilities: {
          ...dataset.capabilities, licensed: dataset.capabilities.licensed && !revoked.includes(dataset.id), normalized
        } };
      })
    },
    context: { id: release.id, series, revoked, inventory, joins: policy.joins, read: delivery.read, chunks: delivery.chunks }
  };
}
export async function releasedService(delivery: Delivery) {
  const current = await releasedCatalog(delivery);
  return createService(current.catalog, current.context);
}
