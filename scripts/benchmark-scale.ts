import assert from "node:assert/strict";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalStore } from "../packages/storage/local.ts";
import { catalogueBytes, manifestKey } from "../packages/delivery/model.ts";
import type { SeriesRelease } from "../packages/delivery/model.ts";
import { deliveryReader } from "../packages/delivery/read.ts";
import { deliveryRoot, localDelivery } from "../packages/delivery/local.ts";
import type { Observation, Provenance } from "../packages/core/types.ts";
import { encodePublication, prepareSeries } from "./release.ts";
import { releasedService } from "../packages/delivery/service.ts";
import { createService } from "../packages/core/service.ts";
import { catalog } from "../packages/core/catalog.ts";

const percentile = (samples: number[], fraction: number) => samples.slice().sort((a, b) => a - b)[Math.ceil(samples.length * fraction) - 1];
const ms = (time: number) => Number(time.toFixed(3));
const attempts = 15;
const repeat = async <T>(run: () => Promise<T>) => {
  const samples = [];
  let result: T | undefined;
  for (let i = -1; i < attempts; i++) {
    const start = performance.now();
    result = await run();
    if (i >= 0) samples.push(performance.now() - start);
  }
  return { result: result!, median_ms: ms(percentile(samples, 0.5)), p95_ms: ms(percentile(samples, 0.95)) };
};
function entity(index: number) {
  return String.fromCharCode(65 + Math.floor(index / 676), 65 + Math.floor(index / 26) % 26, 65 + index % 26);
}
const provenance: Provenance = { source_url: "https://synthetic.invalid/", retrieved_at: "2000-01-01T00:00:00Z",
  sha256: "0".repeat(64), source_updated_at: "2000-01-01", pages: [] };

async function sample(store: LocalStore, series: Record<string, SeriesRelease>, dataset: string, indexKey: string,
    origin: "real" | "synthetic", regions: string[]) {
  const local = localDelivery(store);
  let reads = 0, bytes = 0, manifestBytes = 0;
  const delivery = deliveryReader(async path => {
    if (path === "current") return store.read(indexKey);
    if (path.startsWith("manifest/")) {
      manifestBytes += (await store.stat(manifestKey(path.slice("manifest/".length))))?.bytes ?? 0;
      return local.read(path);
    }
    reads++;
    return local.read(path);
  });
  const source = catalog.datasets.find(item => item.id === "wdi-eg-elc-accs-zs")!;
  const results = [];
  for (const [name, entities, first, last] of [
    ["narrow", regions.slice(0, 1), 2020, 2020],
    ["regional", regions.slice(0, 4), 2000, 2024]
  ] as const) {
    const seriesChunks = series[dataset].chunks.filter(chunk => entities.some(entity => entity >= chunk.entity && entity <= (chunk.last_entity ?? chunk.entity)) && chunk.start <= last && chunk.end >= first);
    bytes = seriesChunks.reduce((sum, chunk) => sum + chunk.bytes, 0);
    const run = await repeat(async () => {
      reads = 0;
      manifestBytes = 0;
      const { release, revoked } = await delivery.current();
      const service = origin === "real" ? await releasedService({ ...delivery, current: async () => ({ release, revoked }) }) :
        createService({ ...catalog, datasets: [{ ...source, id: dataset }] },
          { id: release.id, series: release.series, revoked, joins: {}, read: delivery.read });
      return service.query({ dataset_id: dataset, entities, start_year: first, end_year: last });
    });
    assert.equal(reads, seriesChunks.length);
    results.push({ query: name, rows: run.result.rows.length, chunk_reads: reads, chunk_bytes_read: bytes,
      manifest_bytes_read: manifestBytes, total_payload_bytes_read: bytes + manifestBytes + (await store.stat(indexKey))!.bytes, median_ms: run.median_ms, p95_ms: run.p95_ms });
  }
  return results;
}

async function synthetic(rowCount: number) {
  const root = await mkdtemp(join(tmpdir(), "data-atlas-synthetic-"));
  try {
    const store = new LocalStore(root);
    const start = performance.now();
    const series: Record<string, SeriesRelease> = {};
    const regionCount = rowCount / 1000;
    const regions = Array.from({ length: regionCount }, (_, index) => entity(index));
    const entities = Object.fromEntries(regions.map(code => [code, "Synthetic " + code]));
    for (let i = 0; i < 10; i++) {
      const id = "bench-series-" + i;
      const rows: Observation[] = [];
      for (const [n, code] of regions.entries()) {
        for (let year = 1930; year < 2030; year++) rows.push([code, year, (n + year) % 41 === 0 ? null : i * 100000 + n + year / 10]);
      }
      series[id] = await prepareSeries(store, { kind: "time_series", dataset_id: id, entities, rows, provenance });
    }
    const buildMs = ms(performance.now() - start);
    const index = encodePublication(series, []).publication;
    await store.write("full-index.json", index);
    const chunks = Object.values(series).flatMap(entry => entry.chunks);
    assert.equal(chunks.reduce((sum, chunk) => sum + chunk.rows, 0), rowCount);
    const dataset = "bench-series-0";
    let mode = "full_index";
    let key = "full-index.json";
    if (index.length > catalogueBytes) {
      await assert.rejects(deliveryReader(() => store.read(key)).current(), { code: "RESPONSE_TOO_LARGE" });
      mode = "single_series_index_experiment";
      key = "single-series-index.json";
      await store.write(key, encodePublication({ [dataset]: series[dataset] }, []).publication);
    }
    return { origin: "synthetic", rows: rowCount, regions: regionCount, series: 10,
      chunks: chunks.length, chunk_bytes: chunks.reduce((sum, chunk) => sum + chunk.bytes, 0),
      full_index_bytes: index.length, full_index_admitted: index.length <= catalogueBytes,
      measured_index: mode, measured_index_bytes: (await store.stat(key))!.bytes,
      build_chunks_ms: buildMs, queries: await sample(store, series, dataset, key, "synthetic", regions) };
  } finally { await rm(root, { recursive: true, force: true }); }
}

const mode = process.argv[2] ?? "all";
if (!["real", "100000", "1000000", "all"].includes(mode)) throw new Error("Expected real, 100000, 1000000 or all");
if (mode === "real" || mode === "all") {
  const store = new LocalStore(deliveryRoot());
  const reader = localDelivery(store).delivery;
  const { release } = await reader.current();
  for (const entry of Object.values(release.series)) entry.chunks = await reader.chunks!(entry);
  const entries = Object.values(release.series), chunks = entries.flatMap(entry => entry.chunks);
  const dataset = "wdi-eg-elc-accs-zs";
  console.log(JSON.stringify({ origin: "real", rows: entries.reduce((sum, entry) => sum + entry.rows, 0),
    series: entries.length, chunks: chunks.length, chunk_bytes: chunks.reduce((sum, chunk) => sum + chunk.bytes, 0),
    full_index_bytes: (await stat(join(store.root, "current.json"))).size,
    queries: await sample(store, release.series, dataset, "current.json", "real", ["JPN", "BRA", "DEU", "USA"]) }));
}
for (const size of [100000, 1000000]) if (mode === "all" || mode === String(size)) console.log(JSON.stringify(await synthetic(size)));
