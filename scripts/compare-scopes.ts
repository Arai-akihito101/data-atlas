import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { decodePage } from "../packages/connector-runtime/world-bank-envelope.ts";
import { normalizeWorldBank } from "../packages/normalizers/world-bank.ts";
import type { Connector } from "../packages/connector-runtime/world-bank.ts";
import type { Transport } from "../packages/connector-runtime/transport.ts";
import type { Observation } from "../packages/core/types.ts";
import { AtlasError } from "../packages/core/errors.ts";

export interface Scope {
  id: string; code: string; entities: string[]; start: number; end: number;
  revision: string; rows: Observation[]; compareBlank?: true;
}

export async function compareScopes(scopes: Scope[], connector: Connector, transport: Transport) {
  // Budget both the number of scopes and a full matrix of upstream pages before issuing any requests.
  const pageSize = 50;
  const requestedPages = scopes.reduce((sum, scope) => sum + Math.ceil(scope.entities.length * (scope.end - scope.start + 1) / pageSize), 0);
  if (!connector.enabled || requestedPages > connector.rate_limit.max_requests_per_run ||
      scopes.some(scope => Math.ceil(scope.entities.length * (scope.end - scope.start + 1) / pageSize) > connector.pagination.max_pages)) {
    throw new AtlasError("BUDGET_EXHAUSTED", "Comparison plan exceeds source page or request limits");
  }
  const report = [];
  let hits = 0;
  for (const scope of scopes) {
    const { id, entities, code, start, end } = scope;
    const url = new URL(`https://api.worldbank.org/v2/country/${entities.join(";")}/indicator/${code}`);
    url.search = new URLSearchParams({ source: "2", format: "json", date: `${start}:${end}`, per_page: String(pageSize) }).toString();
    const live: unknown[] = [];
    const pages = [];
    let total: number | undefined;
    let pageCount = 1;
    for (let page = 1; page <= pageCount; page++) {
      if (++hits > connector.rate_limit.max_requests_per_run) throw new AtlasError("BUDGET_EXHAUSTED", "Comparison request budget exhausted");
      url.searchParams.set("page", String(page));
      await delay(connector.rate_limit.min_interval_ms);
      const response = await transport(url, connector);
      assert.equal(response.status, 200, "Stop on any upstream error");
      const decoded = decodePage(JSON.parse(response.body.toString("utf8")), page, connector.pagination.max_pages);
      assert.equal(decoded.updated, scope.revision, "Source revision has changed. Review before refreshing.");
      if (page === 1) {
        total = decoded.total;
        pageCount = decoded.pages;
        assert.ok(total <= entities.length * (end - start + 1), "Source returned more rows than requested keys");
        assert.equal(pageCount, Math.max(1, Math.ceil(total / pageSize)));
      } else {
        assert.equal(decoded.total, total, "Source row count changed between pages");
        assert.equal(decoded.pages, pageCount, "Source page count changed between pages");
      }
      pages.push({ url: url.href, sha256: createHash("sha256").update(response.body).digest("hex") });
      live.push(...decoded.records);
    }
    assert.equal(live.length, total, "Source page sequence is incomplete");
    const actual = normalizeWorldBank(live, code, entities, start, end);
    if (scope.compareBlank) {
      assert.equal(entities.length, 1);
      assert.equal(start, end);
      assert.ok(actual.rows.every(([, , value]) => value === null), `${id}: CSV blank disagrees with numeric API value`);
    } else {
      assert.deepEqual(actual.rows, scope.rows, `${id}: observation keys, values or explicit nulls differ`);
    }
    report.push({ scope: id, revision: scope.revision, rows: actual.rows.length, explicit_nulls: actual.rows.filter(row => row[2] === null).length,
      absent_keys: entities.length * (end - start + 1) - actual.rows.length, pages });
  }
  assert.ok(report.some(item => item.rows > 0), "A nonempty release is required for comparison");
  return { checked_at: new Date().toISOString(), mode: "all_rows", requests: hits, scopes: report };
}
