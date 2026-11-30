import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { configuredTransport } from "../packages/connector-runtime/transport.ts";
import { decodePage } from "../packages/connector-runtime/world-bank-envelope.ts";
import { normalizeWorldBank } from "../packages/normalizers/world-bank.ts";
import { validateRegistry } from "./validate.ts";
import { withCollectionLock } from "./live-lock.ts";

await withCollectionLock(async () => {
  const { datasets, snapshots, connector } = validateRegistry();
  const transport = configuredTransport();
  let checked = 0;
  for (const [id, snapshot] of Object.entries(snapshots)) {
    const dataset = datasets.find(item => item.id === id)!;
    const entities = Object.keys(snapshot.entities);
    const start = Math.min(...snapshot.rows.map(row => row[1]));
    const end = Math.max(...snapshot.rows.map(row => row[1]));
    const url = new URL(snapshot.provenance.source_url);
    url.searchParams.set("per_page", "50");
    const live: unknown[] = [];
    for (let page = 1, pages = 1; page <= pages; page++) {
      url.searchParams.set("page", String(page));
      await delay(connector.rate_limit.min_interval_ms);
      const response = await transport(url, connector);
      assert.equal(response.status, 200, "Stop on any upstream error");
      const decoded = decodePage(JSON.parse(response.body.toString("utf8")), page, connector.pagination.max_pages);
      assert.equal(decoded.total, snapshot.rows.length);
      assert.equal(decoded.updated, snapshot.provenance.source_updated_at, "Source revision has changed. Review before refreshing.");
      pages = decoded.pages;
      live.push(...decoded.records);
    }
    const actual = normalizeWorldBank(live, dataset.code, entities, start, end);
    assert.deepEqual(actual, { rows: snapshot.rows, entities: snapshot.entities });
    checked += actual.rows.length;
    console.log(`${id}: ${actual.rows.length} matching rows`);
  }
  assert.ok(checked > 0, "A snapshot is required for an original-source comparison");
  console.log(`Live comparison: ${checked} rows matched exactly`);
});
