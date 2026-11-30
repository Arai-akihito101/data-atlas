import { AtlasError } from "../core/errors.ts";

export type Access = { protocol: "https"; operation: "external_reference"; url: string; rights: "allowed" | "unknown" | "prohibited" };
export interface Location {
  id: string;
  role: "replica" | "origin";
  verified_at?: string;
  credential_ref?: string;
  status: "active" | "degraded" | "disabled" | "revoked";
  storage_id: string;
  object: string;
  priority: number;
  sha256?: string;
  access?: Access;
}
export interface Asset {
  id: string;
  version: string;
  kind: "file" | "bundle" | "virtual_store" | "hierarchy" | "partitions";
  format_id: string;
  media_type?: string;
  conforms_to?: string[];
  compression?: string;
  packaging?: string;
  partition_strategy?: string;
  payload_format?: string;
  dimensions?: string[];
  sha256?: string;
  lineage?: { asset_id: string; version: string; transformation: string; rights_url: string }[];
  rights?: "allowed" | "unknown" | "prohibited";
  locations: Location[];
}
export interface MetadataRecord {
  schema_version: 1;
  id: string;
  source_id: string;
  source_identifier: string;
  source_url: string;
  data_model: string;
  titles: Record<string, string>;
  descriptions: Record<string, string>;
  status: "active" | "deprecated" | "withdrawn";
  metadata_rights: "allowed" | "unknown" | "prohibited";
  rights_url: string;
  assets: Asset[];
  item_index?: { asset_id: string };
  superseded_by?: string;
  timestamps?: { published_by_source?: string; revised_by_source?: string; collected?: string; verified?: string; delivered?: string };
  domain_metadata?: Record<string, unknown>;
}
const ident = /^[a-z][a-z0-9_-]{1,79}$/;
const digest = /^[a-f0-9]{64}$/;
const domain = /^[a-z][a-z0-9.-]{1,79}:[a-z][a-z0-9_-]{0,79}$/;
const bounded = (value: unknown, length = 4000): value is string => typeof value === "string" && value.length > 0 && value.length <= length;
const fail = () => { throw new AtlasError("INVALID_PARAMETER", "Invalid catalogue metadata or schema"); };

export function publicHttps(value: string) {
  if (!bounded(value, 2048)) return false;
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase().replace(/\.$/, "");
    return url.protocol === "https:" && !url.username && !url.password && !url.port && !url.hash && !url.search &&
      /^(?:[a-z0-9-]+\.)+[a-z]{2,63}$/.test(host) && !/\.(?:localhost|local|internal|test|invalid|example|onion|lan|home|arpa)$/.test(host);
  } catch { return false; }
}
function labels(value: Record<string, string>) {
  return value && Object.keys(value).length > 0 && Object.keys(value).length <= 30 &&
    Object.entries(value).every(([lang, title]) => /^[a-z]{2,8}(?:-[a-zA-Z0-9]{1,8})*$/.test(lang) && bounded(title));
}
function boundedJson(value: unknown, depth = 0): boolean {
  if (depth > 5) return false;
  if (value === null || typeof value === "boolean" || typeof value === "string" && value.length <= 4096 || typeof value === "number" && Number.isFinite(value)) return true;
  if (Array.isArray(value)) return value.length <= 60 && value.every(child => boundedJson(child, depth + 1));
  return !!value && typeof value === "object" && Object.keys(value).length <= 60 &&
    Object.entries(value).every(([key, child]) => key.length <= 120 && !["__proto__", "constructor", "prototype"].includes(key) && boundedJson(child, depth + 1));
}

export function validateMetadata(record: MetadataRecord) {
  if (!record || record.schema_version !== 1 || !/^ds_[a-z0-9]{8,64}$/.test(record.id) || !ident.test(record.source_id) ||
      !bounded(record.source_identifier) || !ident.test(record.data_model) || !labels(record.titles) || !labels(record.descriptions) ||
      !publicHttps(record.source_url) || !publicHttps(record.rights_url) ||
      !["active", "deprecated", "withdrawn"].includes(record.status) || !["allowed", "unknown", "prohibited"].includes(record.metadata_rights) ||
      !Array.isArray(record.assets) || record.assets.length > 60) fail();
  if (record.domain_metadata && (!Object.keys(record.domain_metadata).every(key => domain.test(key)) ||
      !boundedJson(record.domain_metadata) || JSON.stringify(record.domain_metadata).length > 16384)) fail();
  const ids = new Set<string>();
  for (const asset of record.assets) {
    if (!asset || !/^as_[a-z0-9]{8,64}$/.test(asset.id) || ids.has(asset.id) || !bounded(asset.version, 80) ||
        !ident.test(asset.format_id) ||
        (asset.rights !== undefined && !["allowed", "unknown", "prohibited"].includes(asset.rights)) ||
        (asset.media_type !== undefined && !/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(asset.media_type)) ||
        (asset.conforms_to !== undefined && (!Array.isArray(asset.conforms_to) || asset.conforms_to.length > 20 || !asset.conforms_to.every(publicHttps))) ||
        ([asset.compression, asset.packaging, asset.partition_strategy, asset.payload_format].some(value => value !== undefined && !bounded(value, 120))) ||
        (asset.dimensions !== undefined && (!Array.isArray(asset.dimensions) || asset.dimensions.length > 32 || !asset.dimensions.every(value => bounded(value, 120)))) || !["file", "bundle", "virtual_store", "hierarchy", "partitions"].includes(asset.kind) ||
        (asset.sha256 !== undefined && !digest.test(asset.sha256)) || !Array.isArray(asset.locations) || asset.locations.length > 20) fail();
    ids.add(asset.id);
    for (const location of asset.locations) {
      if (!location || !/^loc_[a-z0-9]{8,64}$/.test(location.id) || ids.has(location.id) || !ident.test(location.storage_id) ||
          !bounded(location.object) || !Number.isSafeInteger(location.priority) ||
          !["active", "degraded", "disabled", "revoked"].includes(location.status) || !["replica", "origin"].includes(location.role) ||
          (location.role === "replica" && (!asset.sha256 || location.sha256 !== asset.sha256)) ||
          (location.access && (location.access.protocol !== "https" || location.access.operation !== "external_reference" ||
            !["allowed", "unknown", "prohibited"].includes(location.access.rights) || !publicHttps(location.access.url)))) fail();
      ids.add(location.id);
    }
  }
  if (record.item_index && !record.assets.some(asset => asset.id === record.item_index!.asset_id)) fail();
  return record;
}

export function registerMetadata(records: MetadataRecord[]) {
  const result = new Map<string, MetadataRecord>();
  const owners = new Map<string, string>();
  for (const input of records) {
    const record = validateMetadata(input);
    const previous = result.get(record.id);
    if (previous && (previous.status === "withdrawn" || previous.source_id !== record.source_id ||
        previous.source_identifier !== record.source_identifier)) fail();
    for (const asset of record.assets) {
      if (owners.has(asset.id) && owners.get(asset.id) !== record.id) fail();
      owners.set(asset.id, record.id);
      for (const location of asset.locations) {
        if (owners.has(location.id) && owners.get(location.id) !== asset.id) fail();
        owners.set(location.id, asset.id);
      }
    }
    result.set(record.id, structuredClone(record));
  }
  return result;
}

export function publicMetadata(record: MetadataRecord) {
  const visible = record.status !== "withdrawn" && record.metadata_rights === "allowed";
  return { id: record.id, data_model: record.data_model, status: record.status,
    titles: Object.fromEntries(Object.entries(record.titles)), descriptions: Object.fromEntries(Object.entries(record.descriptions)),
    source_url: record.source_url, rights_url: record.rights_url,
    item_index: record.item_index ? { asset_id: record.item_index.asset_id } : undefined,
    effective_capabilities: { describe: visible, query: false,
      external_reference: visible && record.assets.some(asset => asset.locations.some(location => location.role === "origin" && location.status === "active" && location.access?.rights === "allowed")) },
    assets: record.assets.map(asset => ({ id: asset.id, version: asset.version, kind: asset.kind, format_id: asset.format_id,
      access: visible ? asset.locations.filter(location => location.role === "origin" && location.status === "active" && location.access?.rights === "allowed")
        .map(location => ({ protocol: "https", operation: "external_reference", url: location.access!.url })) : [] })) };
}

/** AssetStore selection is internal and never follows an origin reference. */
export async function verifiedReplica(asset: Asset, read: (location: Location) => Promise<Uint8Array<ArrayBuffer> | null>, allowed: () => boolean) {
  if (!allowed() || asset.rights !== "allowed" || !asset.sha256) throw new AtlasError("LICENSE_RESTRICTED", "Asset retrieval is unavailable");
  for (const location of asset.locations.slice().sort((a, b) => a.priority - b.priority)) {
    if (location.role !== "replica" || location.status !== "active" || location.sha256 !== asset.sha256) continue;
    const bytes = await read(location).catch(() => null);
    if (!bytes || bytes.length > 8 * 1024 * 1024) continue;
    const hash = await crypto.subtle.digest("SHA-256", bytes);
    const actual = Array.from(new Uint8Array(hash), value => value.toString(16).padStart(2, "0")).join("");
    if (actual === asset.sha256 && allowed()) return bytes;
  }
  throw new AtlasError("NO_DATA", "No verified replica is available");
}
