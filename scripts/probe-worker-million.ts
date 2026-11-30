import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { LocalStore } from "../packages/storage/local.ts";
import { activate, prepareSeries } from "./release.ts";
import { validateRegistry } from "./validate.ts";
import type { Observation, Provenance } from "../packages/core/types.ts";
import type { SeriesRelease } from "../packages/delivery/model.ts";

const outer = await mkdtemp(join(tmpdir(), "atlas-workerd-million-"));
try {
  const store = new LocalStore(outer);
  const datasetIds = Object.keys(validateRegistry().snapshots);
  const codes = new Set(["BRA", "DEU", "JPN", "USA"]);
  for (let i = 0; codes.size < 2000; i++) codes.add(String.fromCharCode(65 + Math.floor(i / 676), 65 + Math.floor(i / 26) % 26, 65 + i % 26));
  const regions = [...codes].sort();
  const entities = Object.fromEntries(regions.map(code => [code, code]));
  const provenance: Provenance = {
    source_url: "https://synthetic.invalid/", source_updated_at: "2000-01-01", retrieved_at: "2000-01-01T00:00:00Z",
    sha256: "0".repeat(64), pages: []
  };
  const entries: Record<string, SeriesRelease> = {};
  for (const [series, id] of datasetIds.entries()) {
    const rows: Observation[] = [];
    for (const [index, code] of regions.entries()) {
      for (let year = 1930; year <= 2029; year++) rows.push([code, year, (index + year) % 41 === 0 ? null : series * 100000 + index + year / 10]);
    }
    entries[id] = await prepareSeries(store, { kind: "time_series", dataset_id: id, rows, entities, provenance });
  }
  const release = await activate(store, entries, id => datasetIds.includes(id));
  const rows = Object.values(release.series).reduce((sum, series) => sum + series.rows, 0);
  assert.equal(rows, 1000000);
  const probes = [1, 8].map(concurrency => {
    const probe = spawnSync(process.execPath, ["scripts/probe-worker.ts"], { encoding: "utf8",
      env: { ...process.env, ATLAS_DELIVERY_DIR: outer, ATLAS_PROBE_CONCURRENCY: String(concurrency) } });
    if (probe.status !== 0) throw probe.error ?? new Error(probe.stderr || "Workerd workload stopped");
    return JSON.parse(probe.stdout);
  });
  console.log(JSON.stringify({ origin: "synthetic", rows, payloads: Object.values(entries).reduce((sum, entry) => sum + entry.chunks.length, 0),
    series: datasetIds.length, manifest_files: datasetIds.length, probes }, null, 2));
} finally { await rm(outer, { recursive: true, force: true }); }
