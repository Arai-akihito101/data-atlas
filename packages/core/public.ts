import type { Dataset, Provenance } from "./types.ts";
import type { License } from "../license-engine/index.ts";
import { operations } from "../license-engine/index.ts";

export function publicDataset(dataset: Dataset): Dataset {
  const { id, source_id, connector_id, license_id, kind, intent, code, title, title_ja, keywords, definition, upstream_provider, unit, reference_url, level,
    capabilities: { retrievable, licensed, health, normalized } } = dataset;
  return { id, source_id, connector_id, license_id, kind, intent, code, title, title_ja, keywords, definition, upstream_provider, unit, reference_url, level,
    capabilities: { retrievable, licensed, health, normalized } };
}
export function publicLicense(license: License): License {
  const { id, terms_url, checked_at, evidence, attribution, conditions_satisfied } = license;
  return { id, terms_url, checked_at, evidence, attribution, conditions_satisfied,
    permissions: Object.fromEntries(operations.map(operation => [operation, license.permissions[operation]])) as License["permissions"] };
}
export function publicProvenance(provenance: Provenance): Provenance {
  const { source_url, retrieved_at, sha256, source_updated_at, pages } = provenance;
  return { source_url, retrieved_at, sha256, source_updated_at, pages: pages.map(({ url, sha256 }) => ({ url, sha256 })) };
}
