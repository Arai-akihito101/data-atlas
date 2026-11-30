import type { MetadataRecord } from "../catalog/model.ts";
import type { License } from "../license-engine/index.ts";

export interface Dataset {
  id: string;
  source_id: string;
  connector_id: string;
  license_id: string;
  kind: "time_series" | "table";
  intent: string;
  code: string;
  title: string;
  title_ja: string;
  keywords: string;
  definition: string;
  upstream_provider: string;
  unit: string;
  reference_url: string;
  level: 0 | 1 | 2 | 3 | 4 | 5;
  capabilities: {
    retrievable: boolean;
    licensed: boolean;
    health: "verified" | "unverified" | "unavailable";
    normalized: boolean;
  };
}
export type Observation = [entity: string, year: number, value: number | null];
export interface Provenance {
  source_url: string;
  retrieved_at: string;
  sha256: string;
  source_updated_at: string;
  pages: { url: string; sha256: string }[];
}
export interface Snapshot {
  kind: "time_series";
  dataset_id: string;
  rows: Observation[];
  entities: Record<string, string>;
  provenance: Provenance;
}
export interface Catalog {
  datasets: Dataset[];
  metadata?: ReadonlyMap<string, MetadataRecord>;
  licenses: Record<string, License>;
  snapshots: Record<string, Snapshot>;
  baseLicense: License;
  sourceLicenses?: Record<string, License>;
}
