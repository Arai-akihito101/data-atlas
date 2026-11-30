import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync, gunzipSync } from "node:zlib";
import { compactRows, decodeCompact } from "../packages/delivery/codec.ts";
import { chunkBytes } from "../packages/delivery/model.ts";
import { catalog } from "../packages/core/catalog.ts";
import { searchIndex } from "../packages/search/index.ts";
import type { Observation } from "../packages/core/types.ts";
import { validateRegistry } from "./validate.ts";

const [layout, scenario] = process.argv.slice(2);
assert.ok(["A", "B", "C", "D", "E"].includes(layout));
assert.ok(["real", "million", "many"].includes(scenario));
const compact = layout === "D" || layout === "E";
const group = layout === "C" || compact;
const hash = (buffer: Buffer) => createHash("sha256").update(buffer).digest("hex");
const elapsed = (start: number) => +(performance.now() - start).toFixed(3);
const cpu = (start: NodeJS.CpuUsage) => { const time = process.cpuUsage(start); return (time.user + time.system) / 1000; };
const root = await mkdtemp(join(tmpdir(), "atlas-v04-bench-"));
const ids = scenario === "real" ? Object.keys(validateRegistry().snapshots) :
  Array.from({ length: scenario === "many" ? 100 : 10 }, (_, i) => "bench-v04-" + i);
const n = scenario === "many" ? 260 : 1000;
const start = scenario === "many" ? 1975 : 1930;
const lastYear = scenario === "million" ? 2029 : 2024;
let seed = 712903;
function rowsFor(id: string): Observation[] {
  if (scenario === "real") return validateRegistry().snapshots[id].rows;
  const rows: Observation[] = [];
  for (let region = 0; region < n; region++) {
    const entity = String.fromCharCode(65 + Math.floor(region / 676), 65 + Math.floor(region / 26) % 26, 65 + region % 26);
    for (let year = start; year <= lastYear; year++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      if (scenario === "many" && seed % 29 === 0) continue;
      const value = (scenario === "million" ? (region + year) % 41 : seed % 37) === 0 ? null : scenario === "million" ? ids.indexOf(id) * 100000 + region + year / 10 : (seed % 999983) / 17 - year;
      rows.push([entity, year, value]);
    }
  }
  return rows;
}
function encode(id: string, rows: Observation[]) {
  const raw = Buffer.from(JSON.stringify({ dataset_id: id, ...(compact ? { blocks: compactRows(rows) } : { rows }) }));
  return { raw: raw.length, bytes: layout === "E" ? gzipSync(raw) : raw };
}
function decode(bytes: Buffer): Observation[] {
  const data = JSON.parse((layout === "E" ? gunzipSync(bytes) : bytes).toString());
  return compact ? decodeCompact(data.blocks) : data.rows;
}
type Entry = [file: string, firstEntity: string, lastEntity: string, from: number, to: number, bytes: number, hash: string];
let files = 0, dataBytes = 0, rawBytes = 0, indexBytes = 0, rowCount = 0, updateBefore = 0, updateAfter = 0;
const indices = new Map<string, string>();
const entities = new Set<string>();
const firstRows = new Map<string, Observation[]>();
let pending: Promise<unknown>[] = [];
async function write(path: string, data: Buffer) {
  pending.push(writeFile(join(root, path), data));
  if (pending.length === 32) { await Promise.all(pending); pending = []; }
}
try {
  const generationStart = performance.now(), generationCpu = process.cpuUsage();
  for (const id of ids) {
    const rows = rowsFor(id), entries: Entry[] = [];
    rowCount += rows.length;
    if (firstRows.size < 5) firstRows.set(id, rows);
    for (const row of rows) if (id === ids[0]) entities.add(row[0]);
    for (let offset = 0; offset < rows.length;) {
      const first = rows[offset];
      let end = offset + 1;
      while (end < rows.length && (group ? end - offset < 1600 :
        rows[end][0] === first[0] && (layout === "B" || Math.floor(rows[end][1] / 10) === Math.floor(first[1] / 10)))) end++;
      const part = rows.slice(offset, end);
      const { raw, bytes } = encode(id, part);
      assert.ok(raw <= chunkBytes && bytes.length <= chunkBytes);
      assert.deepEqual(decode(bytes), part);
      const file = "p" + files++;
      const years = part.map(row => row[1]);
      entries.push([file, first[0], part.at(-1)![0], Math.min(...years), Math.max(...years), bytes.length, hash(bytes)]);
      await write(file, bytes);
      rawBytes += raw;
      dataBytes += bytes.length;
      if (id === ids[0] && offset === 0) {
        const revised = part.slice();
        revised[0] = [first[0], first[1], first[2] === 2 ? 3 : 2];
        updateBefore = bytes.length;
        updateAfter = encode(id, revised).bytes.length;
      }
      offset = end;
    }
    const file = "i" + indices.size;
    indices.set(id, file);
    const data = Buffer.from(JSON.stringify(entries));
    indexBytes += data.length;
    await write(file, data);
  }
  await Promise.all(pending);
  const generateMs = elapsed(generationStart), generateCpuMs = cpu(generationCpu);
  const searchData = scenario === "real" ? catalog.datasets : ids.map(id => ({ ...catalog.datasets[0], id, title: id }));
  const searchBytes = Buffer.from(JSON.stringify(searchData));
  const rootBytes = Buffer.byteLength(JSON.stringify(Object.fromEntries(indices)));
  await writeFile(join(root, "catalog"), searchBytes);
  await writeFile(join(root, "root"), JSON.stringify(Object.fromEntries(indices)));
  async function trial(kind: string, regions: string[], from: number, to: number, count: number) {
    const times: number[] = [], cpus: number[] = [];
    let reads = 0, bytes = 0, result = 0;
    for (let attempt = -1; attempt < 15; attempt++) {
      const t = performance.now(), c = process.cpuUsage();
      reads = 0; bytes = 0;
      async function load(file: string) { const data = await readFile(join(root, file)); reads++; bytes += data.length; return data; }
      if (!count) {
        result = searchIndex(JSON.parse((await load("catalog")).toString()), "", "", 0, false).length;
      } else {
        const manifest = JSON.parse((await load("root")).toString());
        const selected = new Set(regions);
        const keys: Set<string>[] = [];
        for (const id of ids.slice(0, count)) {
          const values = [];
          for (const [file, first, last, begin, end, size, digest] of JSON.parse((await load(manifest[id])).toString()) as Entry[]) {
            if (from > end || to < begin || !regions.some(region => first <= region && region <= last)) continue;
            const payload = await load(file);
            assert.equal(payload.length, size);
            assert.equal(hash(payload), digest);
            values.push(...decode(payload).filter(([region, year]) => selected.has(region) && year >= from && year <= to));
          }
          assert.deepEqual(values, firstRows.get(id)!.filter(([region, year]) => selected.has(region) && year >= from && year <= to));
          keys.push(new Set(values.map(row => row[0] + row[1])));
        }
        result = [...keys[0]].filter(key => keys.every(set => set.has(key))).length;
      }
      if (attempt >= 0) { times.push(elapsed(t)); cpus.push(cpu(c)); }
    }
    const quantile = (numbers: number[], p: number) => +numbers.sort((a, b) => a - b)[Math.ceil(p * numbers.length) - 1].toFixed(3);
    return { kind, rows: result, reads, bytes, median_ms: quantile(times, .5), p95_ms: quantile(times, .95),
      cpu_median_ms: quantile(cpus, .5), cpu_p95_ms: quantile(cpus, .95) };
  }
  const regions = [...entities];
  const begin = scenario === "real" ? 2000 : start;
  const queries = [
    await trial("one-point", regions.slice(0, 1), 2020, 2020, 1),
    await trial("one-full", regions.slice(0, 1), begin, lastYear, 1),
    await trial("four-point", regions.slice(0, 4), 2020, 2020, 1),
    await trial("four-long", regions.slice(0, 4), 2000, 2024, 1),
    await trial("five-join", regions.slice(0, 4), 2020, 2024, 5),
    await trial("search", [], 0, 0, 0)
  ];
  console.log(JSON.stringify({ layout, scenario, rows: rowCount, files: files + indices.size + 2, payload_files: files, data_bytes: dataBytes,
    raw_bytes: rawBytes, index_bytes: indexBytes, catalog_bytes: searchBytes.length, root_bytes: rootBytes,
    total_bytes: dataBytes + indexBytes + searchBytes.length + rootBytes, generate_ms: generateMs, generate_cpu_ms: generateCpuMs,
    peak_rss_kib: process.resourceUsage().maxRSS, update_payload_before: updateBefore, update_payload_after: updateAfter, queries }));
} finally { await rm(root, { recursive: true, force: true }); }
