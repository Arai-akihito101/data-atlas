import type { CoverageRange } from "../core/annual.ts";
import type { Observation, Provenance } from "../core/types.ts";
export interface Chunk {
  id: string;
  dataset_id: string;
  entity: string;
  start: number;
  end: number;
  rows: number;
  bytes: number;
  sha256: string;
  format: "json" | "compact-json";
  last_entity?: string;
  version: 1;
}
export interface SeriesRelease {
  entities: Record<string, string>;
  start: number;
  end: number;
  rows: number;
  nulls: number;
  provenance: Provenance;
  chunks: Chunk[];
  manifest?: string;
  coverage?: CoverageRange[];
}
export interface Release {
  version: 1 | 2;
  id: string;
  series: Record<string, SeriesRelease>;
}
export type Inventory = Record<string, Pick<SeriesRelease, "start" | "end" | "entities" | "rows" | "nulls">>;
export interface Delivery {
  current(): Promise<{ release: Release; revoked: string[]; inventory?: Inventory }>;
  chunks?(entry: SeriesRelease): Promise<Chunk[]>;
  read(chunk: Chunk): Promise<Observation[]>;
}
export const chunkBytes = 64 * 1024;
export const catalogueBytes = 8 * 1024 * 1024;
export const logicalId = /^[a-f0-9]{64}$/;
export const manifestKey = (id: string) => `manifests/${id.slice(0, 2)}/${id}.json`;
export const chunkKey = (id: string) => `chunks/${id.slice(0, 2)}/${id}.json`;
export async function sha256(bytes: Uint8Array<ArrayBuffer>) {
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
}
