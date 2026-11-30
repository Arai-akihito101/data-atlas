import { datasetId, queryProperties, queryRequired, searchProperties, multiQueryProperties, multiQueryRequired } from "../packages/core/inputs.ts";
import { codes } from "../packages/core/errors.ts";

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const array = (items: object) => ({ type: "array", items });
const string = { type: "string" };
const boolean = { type: "boolean" };
const integer = { type: "integer" };
const nullable = (schema: object) => ({ anyOf: [schema, { type: "null" }] });
const object = (properties: Record<string, object>, required = Object.keys(properties)) => ({ type: "object", properties, required });
const json = (schema: object) => ({ "application/json": { schema } });
const reply = (description: string, schema: object) => ({ description, content: json(schema) });
const errors = Object.fromEntries([...new Set(Object.values(codes))].map(status => [status, reply("Machine-readable error", ref("Error"))]));
const dataset = object({
  id: string, source_id: string, connector_id: string, license_id: string, kind: { enum: ["time_series", "table"] },
  intent: string, code: string, title: string, title_ja: string, keywords: string, definition: string, upstream_provider: string,
  unit: string, reference_url: { type: "string", format: "uri" }, level: { ...integer, minimum: 0, maximum: 5 },
  capabilities: object({ retrievable: boolean, licensed: boolean, health: { enum: ["verified", "unverified", "unavailable"] }, normalized: boolean })
});
export const openapi = {
  openapi: "3.1.1",
  info: { title: "DATA ATLAS", version: "0.4.0", description: "Static, license-gated public data snapshots. No authentication is required for released operations. No live upstream forwarding." },
  servers: [{ url: "/" }],
  paths: {
    "/v1/search": { get: {
      operationId: "search_datasets",
      summary: "Search the Japanese and English catalog",
      parameters: Object.entries(searchProperties).map(([name, schema]) => ({ name, in: "query", schema, description: name === "cursor" ? "Use next_cursor with the same filters." : name })),
      responses: { 200: reply("Matching datasets", object({ status: { const: "ok" }, results: array(ref("Dataset")), total: integer, next_cursor: nullable(string) })), ...errors }
    } },
    "/v1/datasets/{dataset_id}": { get: {
      operationId: "describe_dataset",
      summary: "Inspect metadata, coverage, operations and license",
      parameters: [{ name: "dataset_id", in: "path", required: true, schema: { type: "string", pattern: datasetId } }],
      responses: { 200: reply("Dataset detail", ref("Description")), ...errors }
    } },
    "/v1/query": { post: {
      operationId: "fetch_data",
      summary: "Fetch one series or join 2–5 compatible series",
      description: "At most 30 unique ISO3 regions, 100 inclusive years and 1,000 rows per page. Repeat unchanged filters with next_cursor. Explicit source nulls are returned. Absent observations do not generate rows. complete is true on the final page only when every requested entity-year pair has a source row.",
      requestBody: { required: true, content: json({ oneOf: [{ ...object(queryProperties, queryRequired), additionalProperties: false }, { ...object(multiQueryProperties, multiQueryRequired), additionalProperties: false }] }) },
      responses: { 200: reply("Observations with provenance and license", { oneOf: [ref("QueryResult"), ref("JoinedResult")] }), ...errors }
    } },
    "/v1/status": { get: { operationId: "status", summary: "Check snapshot API status", responses: {
      200: reply("Local snapshot service available", object({ status: { const: "ok" }, mode: { const: "snapshot" }, datasets: integer, queryable: integer })), ...errors
    } } }
  },
  components: { schemas: {
    Error: object({ status: { const: "error" }, complete: { const: false }, error: object({ code: { enum: Object.keys(codes) }, message: string }) }),
    Dataset: dataset,
    Description: { allOf: [ref("Dataset"), object({
      license: ref("License"), source_terms: ref("License"), provenance: nullable(ref("Provenance")), last_retrieved_at: nullable({ type: "string", format: "date-time" }),
      period: nullable(object({ start_year: integer, end_year: integer })), entities: { type: "object", additionalProperties: string }, operations: array({ enum: ["describe", "query", "external_reference"] })
    })] },
    License: object({ id: string, terms_url: string, checked_at: string, evidence: string, attribution: string, conditions_satisfied: boolean,
      permissions: { type: "object", additionalProperties: { enum: ["allowed", "conditional", "prohibited", "unknown"] } } }),
    Provenance: object({ source_url: string, retrieved_at: { type: "string", format: "date-time" }, source_updated_at: string,
      sha256: string, pages: array(object({ url: string, sha256: string })) }),
    JoinedResult: object({ dataset_ids: array(string), release_id: string, join: { const: "inner" },
      status: { enum: ["ok", "partial"] }, complete: boolean,
      dimensions: object({ entities: array(string), start_year: integer, end_year: integer }), columns: array(string),
      rows: array({ type: "array", prefixItems: [string, integer], items: { type: ["number", "null"] }, minItems: 4, maxItems: 7 }),
      series: array(object({ dataset_id: string, unit: string, provenance: ref("Provenance"), license: ref("License") })),
      source_terms: ref("License"), warnings: array(string), next_cursor: nullable(string) }),
    QueryResult: (() => {
      const schema = object({ dataset_id: string, status: { enum: ["ok", "partial"] }, complete: boolean,
        dimensions: object({ entities: array(string), start_year: integer, end_year: integer }), unit: string,
        columns: { const: ["entity_id", "year", "value"] },
        rows: array({ type: "array", prefixItems: [string, integer, { type: ["number", "null"] }], minItems: 3, maxItems: 3 }),
        provenance: ref("Provenance"), license: ref("License"), source_terms: ref("License"), warnings: array(string), next_cursor: nullable(string) });
      return { ...schema, properties: { ...schema.properties, observation_status: object({
        numeric: integer, explicit_null: integer, absent_at_source: integer, uncollected: integer
      }) } };
    })()
  } }
};
if (import.meta.main) console.log(JSON.stringify(openapi, null, 2));
