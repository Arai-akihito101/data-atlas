import { AtlasError } from "./errors.ts";
import type { Catalog } from "./types.ts";
import { requireDistribution } from "../license-engine/index.ts";
import { normalize, searchIndex } from "../search/index.ts";
import type { Delivery, SeriesRelease, Inventory } from "../delivery/model.ts";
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
}
export function createService(catalog: Catalog, release?: ReleaseContext) {
  const catalogRevision = release?.id ?? JSON.stringify(catalog.datasets);
  function find(id: unknown) {
    if (typeof id !== "string" || !idPattern.test(id)) throw invalid("Invalid dataset_id");
    const dataset = catalog.datasets.find(item => item.id === id);
    if (!dataset) throw new AtlasError("DATASET_NOT_FOUND", "Dataset does not exist");
    const license = catalog.licenses[dataset.license_id];
    const snapshot = catalog.snapshots[id];
    return { dataset, license, snapshot, entry: release?.series[id] };
  }
  function scope(input: { entities?: unknown; start_year?: unknown; end_year?: unknown; limit?: unknown }) {
    const { entities, start_year, end_year, limit = 1000 } = input;
    const start = integer(start_year, 1900, 2100);
    const end = integer(end_year, start, Math.min(start + 99, 2100));
    const count = integer(limit, 1, 1000);
    if (!Array.isArray(entities) || entities.length < 1 || entities.length > 30 ||
        entities.some(entity => typeof entity !== "string" || !/^[A-Z]{3}$/.test(entity)) || new Set(entities).size !== entities.length) throw invalid("Supply 1–30 unique ISO3 entity IDs");
    return { start, end, count, selected: (entities as string[]).slice().sort() };
  }
  function selectedChunks(entry: SeriesRelease | undefined, { selected, start, end }: ReturnType<typeof scope>) {
    return entry?.chunks.filter(chunk => selected.includes(chunk.entity) && chunk.start <= end && chunk.end >= start) ?? [];
  }
  function ensureReadBudget(entries: (SeriesRelease | undefined)[], selection: ReturnType<typeof scope>) {
    if (entries.reduce((count, entry) => count + selectedChunks(entry, selection).length, 0) > 48) {
      throw new AtlasError("RESPONSE_TOO_LARGE", "Request spans more than 48 chunks; narrow the region, period or series count");
    }
  }
  async function observations(id: unknown, selection: ReturnType<typeof scope>) {
    const { dataset, license, snapshot, entry } = find(id);
    requireDistribution(catalog.baseLicense, license);
    if (release?.revoked.includes(dataset.id)) throw new AtlasError("LICENSE_RESTRICTED", "Dataset delivery was revoked");
    const provenance = entry?.provenance ?? snapshot?.provenance;
    if (!provenance) throw new AtlasError("NO_DATA", "Dataset has no verified snapshot");
    const { selected, start, end } = selection;
    const matches = (entity: string, from: number, to: number) => selected.includes(entity) && from <= end && to >= start;
    const rows: Observation[] = [];
    if (entry && release) {
      const chunks = selectedChunks(entry, selection);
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
      const results = searchIndex(catalog.datasets, q, intent, integer(min_level, 0, 5), license !== "any");
      const page = await paginate(results, integer(limit, 1, 100), cursor, ["search", catalogRevision, normalize(q), intent, min_level, license]);
      return { status: "ok", results: page.rows, total: results.length, next_cursor: page.next_cursor };
    },
    describe(input: unknown) {
      const { dataset_id } = object(input, ["dataset_id"]);
      const { dataset, license, snapshot, entry } = find(dataset_id);
      const years = snapshot?.rows.map(row => row[1]) ?? [];
      const published = entry ?? snapshot;
      const stored = release?.inventory?.[dataset.id] ?? entry;
      const revoked = release?.revoked.includes(dataset.id) ?? false;
      const period = entry ? { start_year: entry.start, end_year: entry.end } : years.length ? { start_year: Math.min(...years), end_year: Math.max(...years) } : null;
      return { ...dataset, license, ...(release ? {
        release_id: release.id,
        states: { discovery: "registered", storage: stored ? "recorded" : "unknown", verification: stored ? "verified" : "unverified",
          license: revoked ? "revoked" : dataset.capabilities.licensed ? "eligible" : "unconfirmed", delivery: published ? "available" : "unavailable" },
        coverage: { source: null, stored: stored ? { period: { start_year: stored.start, end_year: stored.end }, entities: Object.keys(stored.entities), rows: stored.rows, explicit_nulls: stored.nulls } : null,
          available: published ? { period, entities: Object.keys(published.entities) } : null, absent: "Unobserved entity-year keys are omitted" }
      } : {}), source_terms: catalog.baseLicense, provenance: published?.provenance ?? null, last_retrieved_at: published?.provenance.retrieved_at ?? null,
        period, entities: published?.entities ?? {}, operations: published ? ["describe", "query"] : ["describe"] };
    },
    async query(input: unknown) {
      const request = object(input, ["dataset_id", "dataset_ids", "entities", "start_year", "end_year", "limit", "cursor"]);
      if (request.dataset_ids !== undefined) throw invalid("Use the multi-series query operation");
      const selection = scope(request);
      const { start, end, count, selected } = selection;
      ensureReadBudget([find(request.dataset_id).entry], selection);
      const { dataset, license, provenance, rows } = await observations(request.dataset_id, selection);
      if (!rows.length) throw new AtlasError("NO_DATA", "No stored observation rows match the request");
      const warnings = rows.length < selected.length * (end - start + 1) ? ["Some requested entity-year pairs are outside the snapshot or absent at source."] : [];
      const page = await paginate(rows, count, request.cursor, ["query", release?.id, dataset.id, provenance.sha256, selected, start, end]);
      return { dataset_id: dataset.id, status: warnings.length ? "partial" : "ok", complete: !page.next_cursor && warnings.length === 0,
        dimensions: { entities: selected, start_year: start, end_year: end }, unit: dataset.unit, columns: ["entity_id", "year", "value"],
        ...page, provenance, license, source_terms: catalog.baseLicense, warnings };
    },
    async queryMany(input: unknown) {
      const request = object(input, ["dataset_ids", "entities", "start_year", "end_year", "limit", "cursor"]);
      const ids = request.dataset_ids;
      if (!Array.isArray(ids) || ids.length < 2 || ids.length > 5 || new Set(ids).size !== ids.length) throw invalid("Supply 2–5 unique dataset_ids");
      const selection = scope(request);
      const { start, end, count, selected } = selection;
      const datasets: Dataset[] = ids.map(id => find(id).dataset);
      const profile = release?.joins[datasets[0].id];
      for (const dataset of datasets) {
        const license = catalog.licenses[dataset.license_id];
        requireDistribution(catalog.baseLicense, license);
        if (release?.revoked.includes(dataset.id)) throw new AtlasError("LICENSE_RESTRICTED", "Dataset delivery was revoked");
        if (!profile || dataset.kind !== "time_series" || release?.joins[dataset.id] !== profile) {
          throw new AtlasError("INCOMPATIBLE_DATASETS", `${dataset.id} has no matching verified grain, regional scheme and definition profile`);
        }
      }
      ensureReadBudget(datasets.map(dataset => release?.series[dataset.id]), selection);
      const results = [];
      for (const id of ids) results.push(await observations(id, selection));
      const maps = results.map(result => new Map(result.rows.map(([entity, year, value]) => [entity + year, value])));
      const rows: [string, number, ...(number | null)[]][] = [];
      for (const [entity, year] of results[0].rows) {
        const key = entity + year;
        if (maps.every(map => map.has(key))) rows.push([entity, year, ...maps.map(map => map.get(key)!)]);
      }
      if (!rows.length) throw new AtlasError("NO_DATA", "No common observation keys");
      const warnings = rows.length < selected.length * (end - start + 1) ? ["Some requested keys have no observation row in at least one series."] : [];
      const page = await paginate(rows, count, request.cursor, ["join", release?.id, ids, selected, start, end]);
      return { dataset_ids: ids as string[], release_id: release!.id, join: "inner", status: warnings.length ? "partial" : "ok",
        complete: !page.next_cursor && !warnings.length, columns: ["entity_id", "year", ...ids as string[]], ...page,
        dimensions: { entities: selected, start_year: start, end_year: end },
        series: results.map(({ dataset, provenance, license }) => ({ dataset_id: dataset.id, unit: dataset.unit, provenance, license })),
        source_terms: catalog.baseLicense, warnings };
    }
  };
}
