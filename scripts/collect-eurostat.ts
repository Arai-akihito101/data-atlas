import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { assertEurostatTarget, eurostatDataset, eurostatRegions, eurostatUrl, eurostatYears, normalizeEurostat } from "../packages/connector-runtime/eurostat.ts";
import { configuredTransport } from "../packages/connector-runtime/transport.ts";
import { AtlasError, readBounded } from "../packages/core/errors.ts";
import { catalog } from "../packages/core/catalog.ts";
import { requireDistribution } from "../packages/license-engine/index.ts";
import { LocalStore } from "../packages/storage/local.ts";
import { localDelivery, deliveryRoot } from "../packages/delivery/local.ts";
import { previousRelease } from "./release.ts";
import { update } from "./update.ts";
import { withCollectionLock } from "./live-lock.ts";

const ledger = new URL("../.atlas-eurostat-last-run", import.meta.url);
const hash = (value: Buffer | string) => createHash("sha256").update(value).digest("hex");
await withCollectionLock(async () => {
  const [run] = process.argv.slice(2);
  if (!run || !/^[a-z0-9-]{1,64}$/.test(run)) throw new Error("Supply a Eurostat run ID");
  const store = new LocalStore(deliveryRoot()), archive = new LocalStore(process.env.ATLAS_ARCHIVE_DIR ?? ".atlas-archive");
  const previous = await previousRelease(store);
  if (!previous) throw new Error("Bootstrap delivery before collecting");
  if (previous.revoked.includes(eurostatDataset)) throw new AtlasError("LICENSE_RESTRICTED", "Eurostat series is revoked");
  requireDistribution(catalog.sourceLicenses!.eurostat, catalog.licenses[eurostatDataset]);
  const state = await archive.read(`runs/${run}/state.json`);
  const unit = { id: eurostatDataset, dataset: eurostatDataset, region: Object.values(eurostatRegions), start: 2021, end: 2023 };
  const planHash = hash(JSON.stringify([unit]));
  if (state) {
    const stored = JSON.parse(await readBounded(state, 8192));
    if (stored.plan !== planHash) throw new Error("Run ID belongs to a different plan");
    if (stored.status === "committed") { console.log("Eurostat run already committed"); return; }
  }
  const last = await readFile(ledger, "utf8").catch(error => { if (error.code === "ENOENT") return "0"; throw error; });
  if (!/^\d+$/.test(last) || Date.now() - Number(last) < 86400000) {
    throw new AtlasError("BUDGET_EXHAUSTED", "Eurostat collection interval has not elapsed");
  }
  await writeFile(ledger, String(Date.now()), { mode: 0o600 });
  const transport = configuredTransport(assertEurostatTarget);
  const read = async (geo: string[]) => {
    const url = eurostatUrl(geo, eurostatYears);
    await delay(1200);
    const reply = await transport(url, { timeout_ms: 15000, max_response_bytes: 2 * 1024 * 1024 });
    if (reply.status !== 200) throw new AtlasError(reply.status === 429 ? "UPSTREAM_RATE_LIMITED" : "UPSTREAM_UNAVAILABLE", "Eurostat request stopped");
    return { url: url.href, body: reply.body, sha256: hash(reply.body), ...normalizeEurostat(JSON.parse(reply.body.toString()), geo, eurostatYears) };
  };
  const verification: { url: string; sha256: string; rows: number }[] = [];
  const local = localDelivery(store).delivery;
  const release = await update(archive, store, run, [unit], async (_unit, save) => {
    const raw = await read(Object.keys(eurostatRegions));
    const independent = [];
    for (const geo of Object.keys(eurostatRegions)) {
      const check = await read([geo]);
      assert.equal(check.updated, raw.updated);
      independent.push(...check.rows);
      verification.push({ url: check.url, sha256: check.sha256, rows: check.rows.length });
    }
    assert.deepEqual(independent, raw.rows, "Eurostat multi-region and single-region requests differ");
    await save(raw.url, raw.sha256, raw.body);
    const pages = [{ url: raw.url, sha256: raw.sha256 }];
    return { kind: "time_series", dataset_id: eurostatDataset, rows: raw.rows,
      entities: { DEU: "Germany", FRA: "France", ITA: "Italy" },
      provenance: { source_url: raw.url, retrieved_at: new Date().toISOString(), source_updated_at: raw.updated,
        sha256: hash(JSON.stringify([raw.sha256])), pages } };
  }, id => id === eurostatDataset, async entry => {
    const rows = [];
    for (const chunk of entry.chunks) rows.push(...await local.read(chunk));
    return rows;
  }, id => catalog.datasets.some(dataset => dataset.id === id && dataset.capabilities.licensed));
  const entry = release!.series[eurostatDataset];
  console.log(JSON.stringify({ release: release!.id, rows: entry.rows, explicit_nulls: entry.nulls, series: eurostatDataset,
    revision: entry.provenance.source_updated_at, provenance: entry.provenance, independent: verification }, null, 2));
});
