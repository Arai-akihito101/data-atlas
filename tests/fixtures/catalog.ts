import type { Catalog } from "../../packages/core/types.ts";
import { catalog } from "./verified-catalog.ts";
import { normalizeWorldBank } from "../../packages/normalizers/world-bank.ts";
import page from "./world-bank-page.json" with { type: "json" };

export const id = "wdi-sp-pop-totl";
export const input = { dataset_id: id, entities: ["JPN", "DEU"], start_year: 2020, end_year: 2021 };
export function fixtureCatalog(): Catalog {
  const copy = structuredClone(catalog);
  const dataset = copy.datasets.find(item => item.id === id)!;
  dataset.level = 4;
  dataset.capabilities = { retrievable: true, licensed: true, health: "verified", normalized: true };
  copy.licenses[id] = { ...structuredClone(copy.baseLicense), id };
  copy.snapshots[id] = {
    kind: "time_series", dataset_id: id, ...normalizeWorldBank(page[1] as unknown[], dataset.code, input.entities, 2020, 2021),
    provenance: { source_url: "https://api.worldbank.org/v2/country/JPN;DEU/indicator/SP.POP.TOTL", retrieved_at: "2026-11-30T00:00:00.000Z", source_updated_at: "2026-11-11", sha256: "0".repeat(64), pages: [] }
  };
  return copy;
}
