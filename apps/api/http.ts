import { AtlasError, failure, readBounded } from "../../packages/core/errors.ts";
import { createService } from "../../packages/core/service.ts";
import type { ReleaseContext } from "../../packages/core/service.ts";
import { isMultiQuery } from "../../packages/core/inputs.ts";
import type { Catalog } from "../../packages/core/types.ts";

const maxResponse = 512 * 1024;
const searchKeys = new Set(["q", "intent", "min_level", "license", "limit", "cursor"]);
function json(value: unknown, status = 200) {
  const body = JSON.stringify(value);
  if (new TextEncoder().encode(body).length > maxResponse) throw new AtlasError("RESPONSE_TOO_LARGE", "Reduce the requested limit");
  return new Response(body, { status, headers: {
    "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff"
  } });
}
function parseSearch(url: URL) {
  const values: Record<string, unknown> = {};
  for (const [key, value] of url.searchParams) {
    if (!searchKeys.has(key) || Object.hasOwn(values, key)) throw new AtlasError("INVALID_PARAMETER", "Unexpected or repeated search parameter");
    if (key === "limit" || key === "min_level") {
      if (!/^\d{1,4}$/.test(value)) throw new AtlasError("INVALID_PARAMETER", "Expected an integer");
      values[key] = Number(value);
    } else values[key] = value;
  }
  return values;
}
export interface Budget {
  consume(): Promise<boolean>;
}
export function createHttp(catalog: Catalog, context?: ReleaseContext) {
  const service = createService(catalog, context);
  return async (request: Request, budget?: Budget) => {
    try {
      const url = new URL(request.url);
      if (!budget || !(await budget.consume())) throw new AtlasError("BUDGET_EXHAUSTED", "Request budget unavailable or exhausted");
      if (url.search.length > 2048) throw new AtlasError("INVALID_PARAMETER", "Query string too long");
      if (request.method === "GET" && url.pathname === "/v1/status" && !url.search) {
        return json({ status: "ok", mode: "snapshot", datasets: catalog.datasets.length, queryable: Object.keys(context?.series ?? catalog.snapshots).length });
      }
      if (request.method === "GET" && url.pathname === "/v1/search") return json(await service.search(parseSearch(url)));
      const details = /^\/v1\/datasets\/([^/]+)$/.exec(url.pathname);
      if (!url.search && request.method === "GET" && details) return json(service.describe({ dataset_id: details[1] }));
      if (!url.search && request.method === "POST" && url.pathname === "/v1/query") {
        if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
          throw new AtlasError("INVALID_PARAMETER", "Expected application/json");
        }
        let input: unknown;
        try {
          input = JSON.parse(await readBounded(request.body, 8192));
        } catch (error) {
          if (error instanceof AtlasError) throw error;
          throw new AtlasError("INVALID_PARAMETER", "Invalid JSON body");
        }
        return json(await (isMultiQuery(input) ? service.queryMany(input) : service.query(input)));
      }
      const method = url.pathname === "/v1/query" ? "POST" : "GET";
      if ((details || ["/v1/query", "/v1/search", "/v1/status"].includes(url.pathname)) && method !== request.method) {
        const response = json({ status: "error", complete: false, error: { code: "INVALID_PARAMETER", message: "Method not allowed" } }, 405);
        response.headers.set("allow", method);
        return response;
      }
      throw new AtlasError("INVALID_PARAMETER", "Invalid route or unsupported query string");
    } catch (error) {
      const result = failure(error);
      return json(result.body, result.status);
    }
  };
}
