import { annualScope, innerAnnual, annualCoverage } from "./annual.ts";
import { publicDataset, publicLicense, publicProvenance } from "./public.ts";
import { publicMetadata } from "../catalog/model.ts";
import { AtlasError } from "./errors.ts";
import type { Catalog } from "./types.ts";
import { operations, requireDistribution } from "../license-engine/index.ts";
import { normalize, searchIndex } from "../search/index.ts";
import type { Delivery, SeriesRelease, Inventory, Chunk } from "../delivery/model.ts";
import type { Dataset, Observation } from "./types.ts";
import { cursorPattern, datasetId, searchProperties } from "./inputs.ts";

const invalid = (message: string) => new AtlasError("INVALID_PARAMETER", message);
const idPattern = new RegExp(datasetId);
const cursorRegex = new RegExp(cursorPattern);
function object(input: unknown, allowed: string[]): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).some(key => !allowed.includes(key))) throw invalid("Unexpected input fields");
  return input as Record<string, unknown>;
}
function integer(value: unknown, min: number, max: number) {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) throw invalid("Integer outside allowed range");
  return value;
}
async function paginate<T>(rows: T[], limit: number, cursor: unknown, scope: unknown[]) {
  const signature = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(scope))));
  const key = Array.from(signature, byte => byte.toString(16).padStart(2, "0")).join("");
  let offset = 0;
  if (cursor !== undefined) {
    if (typeof cursor !== "string" || !cursorRegex.test(cursor)) throw invalid("Invalid cursor");
    let decoded: string;
    try {
      decoded = atob(cursor.replaceAll("-", "+").replaceAll("_", "/"));
    } catch {
      throw invalid("Invalid cursor encoding");
    }
    const [token, position, extra] = decoded.split(":");
    if (token !== key || !/^[1-9]\d{0,6}$/.test(position ?? "") || extra !== undefined || Number(position) >= rows.length) throw invalid("Cursor does not match this request or snapshot");
    offset = Number(position);
  }
  const next = offset + limit;
  return { rows: rows.slice(offset, next), next_cursor: next < rows.length ? btoa(`${key}:${next}`).replace(/=+$/, "").replaceAll("+", "-").replaceAll("/", "_") : null };
}

export interface ReleaseContext {
  id: string;
  series: Record<string, SeriesRelease>;
  revoked: string[];
  inventory?: Inventory;
  joins: Record<string, string>;
  read: Delivery["read"];
  chunks?: Delivery["chunks"];
}
export function createService(catalog: Catalog, release?: ReleaseContext, onJoinTiming?: (milliseconds: number) => void) {
  const sourceLicense = (dataset: Dataset) => catalog.sourceLicenses?.[dataset.source_id] ?? catalog.baseLicense;
  const records = [...(catalog.metadata?.values() ?? [])].filter(record =>
    record.status !== "withdrawn" && record.metadata_rights === "allowed" && !release?.revoked.includes(record.id));
  const projections: Dataset[] = records.map(record => ({
    id: record.id, source_id: record.source_id, connector_id: "metadata", license_id: "", kind: "table", intent: "",
    code: record.source_identifier, title: record.titles.en ?? Object.values(record.titles)[0],
    title_ja: record.titles.ja ?? record.titles.en ?? Object.values(record.titles)[0], keywords: [...Object.values(record.titles), record.data_model].join(" "),
    definition: record.descriptions.en ?? Object.values(record.descriptions)[0], upstream_provider: record.source_id,
    unit: "", reference_url: record.source_url, level: 0,
    capabilities: { retrievable: false, licensed: false, health: "unverified", normalized: false }
  }));
  const catalogueDatasets = [...catalog.datasets.map(publicDataset), ...projections];
  const catalogRevision = JSON.stringify([release?.id, catalogueDatasets]);
  function checkProfile(id: unknown) {
    const record = typeof id === "string" ? catalog.metadata?.get(id) : undefined;
    if (!record) return;
    if (record.metadata_rights !== "allowed" || record.status === "withdrawn" || release?.revoked.includes(record.id)) {
      throw new AtlasError("LICENSE_RESTRICTED", "Dataset access is unavailable");
    }
    const alternative = publicMetadata(record).effective_capabilities.external_reference ? " See describe_dataset for the approved origin reference." : "";
    throw new AtlasError("UNSUPPORTED_OPERATION", "This data model does not support annual observations." + alternative);
  }
  function find(id: unknown) {
    if (typeof id !== "string" || !idPattern.test(id)) throw invalid("Invalid dataset_id");
    const dataset = catalog.datasets.find(item => item.id === id);
    if (!dataset) throw new AtlasError("DATASET_NOT_FOUND", "Dataset does not exist");
    const license = catalog.licenses[dataset.license_id];
    const snapshot = catalog.snapshots[id];
    return { dataset, license, snapshot, entry: release?.series[id] };
  }
  async function selectedChunks(entry: SeriesRelease | undefined, { selected, start, end }: ReturnType<typeof annualScope>) {
    if (!entry) return [];
    const chunks = release?.chunks ? await release.chunks(entry) : entry.chunks;
    return chunks.filter(chunk => selected.some(entity => entity >= chunk.entity && entity <= (chunk.last_entity ?? chunk.entity))
      && chunk.start <= end && chunk.end >= start);
  }
  function ensureReadBudget(groups: Chunk[][], indexReads: number) {
    if (indexReads + groups.reduce((count, chunks) => count + chunks.length, 0) > 48) {
      throw new AtlasError("RESPONSE_TOO_LARGE", "Request exceeds 48 data and index reads; narrow the region, period or series count");
    }
  }
  async function observations(id: unknown, selection: ReturnType<typeof annualScope>, chunks: Chunk[]) {
    const { dataset, license, snapshot, entry } = find(id);
    requireDistribution(sourceLicense(dataset), license);
    if (release?.revoked.includes(dataset.id)) throw new AtlasError("LICENSE_RESTRICTED", "Dataset delivery was revoked");
    const provenance = entry?.provenance ?? snapshot?.provenance;
    if (!provenance) throw new AtlasError("NO_DATA", "Dataset has no verified snapshot");
    const { selected, start, end } = selection;
    const matches = (entity: string, from: number, to: number) => selected.includes(entity) && from <= end && to >= start;
    const rows: Observation[] = [];
    if (entry && release) {
      for (const chunk of chunks) rows.push(...(await release.read(chunk)).filter(([entity, year]) => matches(entity, year, year)));
    } else {
      rows.push(...(snapshot?.rows.filter(([entity, year]) => matches(entity, year, year)) ?? []));
    }
    return { dataset, license, rows, provenance };
  }
  return {
    async search(input: unknown) {
      const { q = "", intent = "", min_level = 0, license = "any", limit = 25, cursor } = object(input, ["q", "intent", "min_level", "license", "limit", "cursor"]);
      if (typeof q !== "string" || q.length > 120 || typeof intent !== "string" ||
          (intent && !searchProperties.intent.enum.some(value => value === intent)) ||
          (license !== "any" && license !== "commercial_redistributable")) throw invalid("Invalid search filters");
      const results = searchIndex(catalogueDatasets, q, intent, integer(min_level, 0, 5), license !== "any");
      const page = await paginate(results, integer(limit, 1, 100), cursor, ["search", catalogRevision, normalize(q), intent, min_level, license]);
      return { status: "ok", results: page.rows, total: results.length, next_cursor: page.next_cursor };
    },
    describe(input: unknown) {
      const { dataset_id } = object(input, ["dataset_id"]);
      const record = typeof dataset_id === "string" ? records.find(item => item.id === dataset_id) : undefined;
      const projection = record ? projections.find(item => item.id === record.id) : undefined;
      if (record && projection) {
        const metadata = publicMetadata(record);
        const metadataTerms = { id: "", terms_url: record.rights_url, evidence: "Catalogue metadata is approved for display.",
          checked_at: "", attribution: record.source_id, conditions_satisfied: false,
          permissions: Object.fromEntries(operations.map(key => [key, "unknown"])) as typeof catalog.baseLicense.permissions };
        return { ...projection, metadata, license: metadataTerms, source_terms: metadataTerms,
          provenance: null, last_retrieved_at: null, period: null, coverage: undefined, entities: {} as Record<string, string>,
          operations: metadata.effective_capabilities.external_reference ? ["describe", "external_reference"] : ["describe"] };
      }
      const { dataset, license, snapshot, entry } = find(dataset_id);
      const years = snapshot?.rows.map(row => row[1]) ?? [];
      const published = entry ?? snapshot;
      const stored = release?.inventory?.[dataset.id] ?? entry;
      const revoked = release?.revoked.includes(dataset.id) ?? false;
      const period = entry ? { start_year: entry.start, end_year: entry.end } : years.length ? { start_year: Math.min(...years), end_year: Math.max(...years) } : null;
      return { ...publicDataset(dataset), metadata: undefined, license: publicLicense(license), ...(release ? {
        release_id: release.id,
        states: { discovery: "registered", storage: stored ? "recorded" : "unknown", verification: stored ? "verified" : "unverified",
          license: revoked ? "revoked" : dataset.capabilities.licensed ? "eligible" : "unconfirmed", delivery: published ? "available" : "unavailable" },
        coverage: { source: null, stored: stored ? { period: { start_year: stored.start, end_year: stored.end }, entities: Object.keys(stored.entities), rows: stored.rows, explicit_nulls: stored.nulls } : null,
          available: published ? { period, entities: Object.keys(published.entities) } : null, absent: "Unobserved entity-year keys are omitted" }
      } : {}), source_terms: publicLicense(sourceLicense(dataset)), provenance: published ? publicProvenance(published.provenance) : null, last_retrieved_at: published?.provenance.retrieved_at ?? null,
        period, entities: published?.entities ?? {}, operations: published ? ["describe", "query"] : ["describe"] };
    },
    async query(input: unknown) {
      const request = object(input, ["dataset_id", "dataset_ids", "entities", "start_year", "end_year", "limit", "cursor"]);
      if (request.dataset_ids !== undefined) throw invalid("Use the multi-series query operation");
      checkProfile(request.dataset_id);
      const selection = annualScope(request);
      const { start, end, count, selected } = selection;
      const target = find(request.dataset_id);
      requireDistribution(sourceLicense(target.dataset), target.license);
      if (release?.revoked.includes(target.dataset.id)) throw new AtlasError("LICENSE_RESTRICTED", "Dataset delivery was revoked");
      const chunks = await selectedChunks(target.entry, selection);
      ensureReadBudget([chunks], Number(!!target.entry?.manifest));
      const { dataset, license, provenance, rows } = await observations(request.dataset_id, selection, chunks);
      if (!rows.length) throw new AtlasError("NO_DATA", "No stored observation rows match the request");
      const warnings = rows.length < selected.length * (end - start + 1) ? ["Some requested entity-year pairs are outside the snapshot or absent at source."] : [];
      const page = await paginate(rows, count, request.cursor, ["query", release?.id, dataset.id, provenance.sha256, selected, start, end]);
      return { dataset_id: dataset.id, status: warnings.length ? "partial" : "ok", complete: !page.next_cursor && warnings.length === 0,
        dimensions: { entities: selected, start_year: start, end_year: end }, unit: dataset.unit, columns: ["entity_id", "year", "value"],
        ...page, provenance: publicProvenance(provenance), license: publicLicense(license), source_terms: publicLicense(sourceLicense(dataset)), warnings,
        ...(target.entry?.coverage ? { observation_status: annualCoverage(rows, selection, target.entry.coverage) } : {}) };
    },
    async queryMany(input: unknown) {
      const request = object(input, ["dataset_ids", "entities", "start_year", "end_year", "limit", "cursor"]);
      const ids = request.dataset_ids;
      if (!Array.isArray(ids) || ids.length < 2 || ids.length > 5 || new Set(ids).size !== ids.length) throw invalid("Supply 2–5 unique dataset_ids");
      const selection = annualScope(request);
      const { start, end, count, selected } = selection;
      ids.forEach(checkProfile);
      const datasets: Dataset[] = ids.map(id => find(id).dataset);
      const profile = release?.joins[datasets[0].id];
      for (const dataset of datasets) {
        const license = catalog.licenses[dataset.license_id];
        requireDistribution(sourceLicense(dataset), license);
        if (release?.revoked.includes(dataset.id)) throw new AtlasError("LICENSE_RESTRICTED", "Dataset delivery was revoked");
        if (!profile || dataset.kind !== "time_series" || release?.joins[dataset.id] !== profile) {
          throw new AtlasError("INCOMPATIBLE_DATASETS", `${dataset.id} has no matching verified grain, regional scheme and definition profile`);
        }
      }
      const groups = await Promise.all(datasets.map(dataset => selectedChunks(release?.series[dataset.id], selection)));
      ensureReadBudget(groups, datasets.filter(dataset => release?.series[dataset.id]?.manifest).length);
      const results = [];
      for (const [index, id] of ids.entries()) results.push(await observations(id, selection, groups[index]));
      const joinStarted = onJoinTiming ? performance.now() : 0;
      const rows = innerAnnual(results.map(result => result.rows));
      onJoinTiming?.(performance.now() - joinStarted);
      if (!rows.length) throw new AtlasError("NO_DATA", "No common observation keys");
      const warnings = rows.length < selected.length * (end - start + 1) ? ["Some requested keys have no observation row in at least one series."] : [];
      const page = await paginate(rows, count, request.cursor, ["join", release?.id, ids, selected, start, end]);
      return { dataset_ids: ids as string[], release_id: release!.id, join: "inner", status: warnings.length ? "partial" : "ok",
        complete: !page.next_cursor && !warnings.length, columns: ["entity_id", "year", ...ids as string[]], ...page,
        dimensions: { entities: selected, start_year: start, end_year: end },
        series: results.map(({ dataset, provenance, license }) => ({ dataset_id: dataset.id, unit: dataset.unit, provenance: publicProvenance(provenance), license: publicLicense(license) })),
        source_terms: publicLicense(sourceLicense(datasets[0])), warnings };
    }
  };
}
