import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { LocalStore } from "../packages/storage/local.ts";
import { deliveryReader } from "../packages/delivery/read.ts";
import { localDelivery } from "../packages/delivery/local.ts";
import { activate, prepareSeries } from "./release.ts";
import { catalog } from "../packages/core/catalog.ts";
import { createService } from "../packages/core/service.ts";
import type { Observation, Provenance } from "../packages/core/types.ts";
import type { SeriesRelease } from "../packages/delivery/model.ts";

const root = await mkdtemp(join(tmpdir(), "atlas-v04-runtime-"));
try {
  const store = new LocalStore(root);
  const series: Record<string, SeriesRelease> = {};
  const regions = Array.from({ length: 1000 }, (_, i) =>
    String.fromCharCode(65 + Math.floor(i / 676), 65 + Math.floor(i / 26) % 26, 65 + i % 26));
  const entities = Object.fromEntries(regions.map(code => [code, code]));
  const provenance: Provenance = { source_url: "https://synthetic.invalid/", retrieved_at: "2000-01-01T00:00:00Z",
    sha256: "0".repeat(64), source_updated_at: "2000-01-01", pages: [] };
  const started = performance.now();
  for (let i = 0; i < 10; i++) {
    const id = "bench-v04-" + i;
    const rows: Observation[] = [];
    for (const [index, code] of regions.entries()) for (let year = 1930; year < 2030; year++) {
      rows.push([code, year, (index + year) % 41 === 0 ? null : i * 100000 + index + year / 10]);
    }
    series[id] = await prepareSeries(store, { kind: "time_series", dataset_id: id, entities, rows, provenance });
  }
  await activate(store, series, () => true);
  const build_ms = performance.now() - started;
  const phases: Record<string, { calls: number; ms: number }> = {};
  const record = (name: string, ms: number) => {
    const phase = phases[name] ??= { calls: 0, ms: 0 };
    phase.calls++;
    phase.ms += ms;
  };
  const reader = deliveryReader(localDelivery(store).read, record);
  const { release, revoked } = await reader.current();
  const ids = Object.keys(release.series);
  const source = catalog.datasets.find(dataset => dataset.id === "wdi-eg-elc-accs-zs")!;
  const service = createService({ ...catalog, datasets: ids.map(id => ({ ...source, id })) },
    { id: release.id, revoked, series: release.series,
      joins: Object.fromEntries(ids.map(id => [id, "synthetic-iso3-calendar-year"])), read: reader.read, chunks: reader.chunks }, ms => record("inner_join", ms));
  const scope = { entities: [0, 81, 162, 270].map(index => regions[index]), start_year: 2000, end_year: 2024 };
  const query = () => service.query({ dataset_id: ids[0], ...scope });
  const queryMany = () => service.queryMany({ dataset_ids: ids.slice(0, 5), ...scope });
  const observations = await query();
  const join = await queryMany();
  const results = [];
  for (const [name, run] of [["single", query], ["join-5", queryMany]] as const) {
    for (const key of Object.keys(phases)) delete phases[key];
    const started = performance.now();
    const samples = 64;
    for (let i = 0; i < samples; i++) {
      await reader.current();
      await run();
    }
    results.push({ name, samples, mean_wall_ms: (performance.now() - started) / samples,
      phases: Object.fromEntries(Object.entries(phases).map(([phase, { calls, ms }]) =>
        [phase, { mean_calls: calls / samples, mean_ms: ms / samples }])) });
  }
  assert.equal(observations.rows.length, 100);
  assert.equal(join.rows.length, 100);
  assert.equal(join.rows[0].length, 7);
  assert.equal(Object.values(release.series).reduce((sum, entry) => sum + entry.rows, 0), 1000000);
  console.log(JSON.stringify({ origin: "synthetic", results, rows: 1000000, payload_files: Object.values(series).reduce((sum, entry) => sum + entry.chunks.length, 0),
    manifest_files: ids.length, root_bytes: (await store.stat("current.json"))?.bytes, build_ms,
    query_rows: observations.rows.length, joined_rows: join.rows.length, peak_rss_kib: process.resourceUsage().maxRSS }));
} finally { await rm(root, { force: true, recursive: true }); }
