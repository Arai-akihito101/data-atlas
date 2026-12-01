import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { AtlasError } from "../core/errors.ts";
import type { Snapshot } from "../core/types.ts";
import { decodePage } from "./world-bank-envelope.ts";
import { normalizeWorldBank } from "../normalizers/world-bank.ts";
import { assertTarget, requestWorldBank } from "./transport.ts";
import type { Transport, TransportOptions, UpstreamResponse } from "./transport.ts";

export interface Connector extends TransportOptions {
  enabled: boolean;
  pagination: { page_size: number; max_pages: number };
  retry: { max_retries: number; statuses: number[] };
  rate_limit: { min_interval_ms: number; max_requests_per_run: number; min_run_interval_ms: number };
}
const hash = (value: Buffer | string) => createHash("sha256").update(value).digest("hex");

export interface RawPage { url: string; sha256: string; body: Buffer }
export function createWorldBankCollector(config: Connector, transport: Transport = requestWorldBank,
    archivePage?: (page: RawPage) => Promise<void>) {
  let requests = 0;
  let active = false;
  let nextRequest = 0;

  async function get(url: URL) {
    assertTarget(url);
    for (let attempt = 0; ; attempt++) {
      if (!config.enabled || requests >= config.rate_limit.max_requests_per_run) {
        throw new AtlasError("BUDGET_EXHAUSTED", "Collection request budget exhausted");
      }
      await delay(Math.max(0, nextRequest - Date.now()));
      requests++;
      nextRequest = Date.now() + config.rate_limit.min_interval_ms;
      let response: UpstreamResponse;
      try {
        response = await transport(url, config);
      } catch (error) {
        if (error instanceof AtlasError) throw error;
        if (attempt >= config.retry.max_retries) {
          const code = (error as NodeJS.ErrnoException | null)?.code;
          const known = ["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "ENETUNREACH",
            "EHOSTUNREACH", "UND_ERR_CONNECT_TIMEOUT", "CERT_HAS_EXPIRED", "SELF_SIGNED_CERT_IN_CHAIN",
            "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "ERR_TLS_CERT_ALTNAME_INVALID"];
          const detail = code && known.includes(code) ? ` (${code})` : "";
          throw new AtlasError("UPSTREAM_UNAVAILABLE", "World Bank transport failed" + detail);
        }
        continue;
      }
      if (response.status === 200) {
        if (response.body.length > config.max_response_bytes) throw new AtlasError("RESPONSE_TOO_LARGE", "Upstream body too large");
        return response.body;
      }
      if (response.status === 429) throw new AtlasError("UPSTREAM_RATE_LIMITED", "World Bank requested backoff. Stop this run and retry later");
      if (attempt >= config.retry.max_retries || !config.retry.statuses.includes(response.status)) {
        throw new AtlasError("UPSTREAM_UNAVAILABLE", "World Bank request failed");
      }
    }
  }

  return async (datasetId: string, code: string, entities: string[], start: number, end: number): Promise<Snapshot> => {
    if (!/^[A-Z0-9]+(\.[A-Z0-9]+)+$/.test(code) || entities.length < 1 || entities.length > 30 ||
        entities.some(entity => !/^[A-Z]{3}$/.test(entity)) || new Set(entities).size !== entities.length ||
        !Number.isInteger(start) || !Number.isInteger(end) || start < 1900 || end > 2100 || end < start || end - start >= 100) {
      throw new AtlasError("INVALID_PARAMETER", "Invalid collection scope");
    }
    if (active) throw new AtlasError("BUDGET_EXHAUSTED", "Collection already running");
    active = true;
    try {
      const url = new URL(`https://api.worldbank.org/v2/country/${entities.join(";")}/indicator/${code}`);
      url.search = new URLSearchParams({ source: "2", format: "json", date: `${start}:${end}`, per_page: String(config.pagination.page_size) }).toString();
      const source_url = url.href;
      const pages: Snapshot["provenance"]["pages"] = [];
      const records: unknown[] = [];
      let first: ReturnType<typeof decodePage> | undefined;
      for (let page = 1; page <= (first?.pages ?? 1); page++) {
        url.searchParams.set("page", String(page));
        const bytes = await get(url);
        let value: unknown;
        try {
          value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
        } catch {
          throw new AtlasError("UPSTREAM_SCHEMA_CHANGED", "World Bank returned invalid JSON");
        }
        const parsed = decodePage(value, page, config.pagination.max_pages);
        first ??= parsed;
        if (parsed.total !== first.total || parsed.pages !== first.pages || parsed.updated !== first.updated ||
            parsed.total > entities.length * (end - start + 1) || parsed.records.length > config.pagination.page_size) {
          throw new AtlasError("UPSTREAM_SCHEMA_CHANGED", "Inconsistent pagination");
        }
        const pageInfo = { url: url.href, sha256: hash(bytes) };
        await archivePage?.({ ...pageInfo, body: bytes });
        pages.push(pageInfo);
        records.push(...parsed.records);
      }
      if (!first || records.length !== first.total) throw new AtlasError("UPSTREAM_SCHEMA_CHANGED", "Collection was incomplete");
      const normalized = normalizeWorldBank(records, code, entities, start, end);
      if (!normalized.rows.length) throw new AtlasError("NO_DATA", "No numeric observations in collection scope");
      return {
        kind: "time_series", dataset_id: datasetId, ...normalized,
        provenance: { source_url, retrieved_at: new Date().toISOString(), sha256: hash(JSON.stringify(pages.map(page => page.sha256))), source_updated_at: first.updated, pages }
      };
    } finally {
      active = false;
    }
  };
}
