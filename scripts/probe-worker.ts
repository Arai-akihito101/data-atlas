import { execFileSync } from "node:child_process";
import { readFile, readdir, stat } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";
import { localWorker } from "./worker-dev.ts";
import { localDelivery, deliveryRoot } from "../packages/delivery/local.ts";
import { LocalStore } from "../packages/storage/local.ts";
import { chunkKey, manifestKey } from "../packages/delivery/model.ts";

const concurrency = Number(process.env.ATLAS_PROBE_CONCURRENCY ?? 1);
assert.ok(concurrency === 1 || concurrency === 8);
const repeats = 64;
const ticks = Number(execFileSync("getconf", ["CLK_TCK"], { encoding: "utf8" }));
assert.ok(Number.isFinite(ticks) && ticks > 0);
const store = new LocalStore(deliveryRoot());
let calls: string[] = [];
const worker = localWorker({ onDeliveryRead: path => calls.push(path) });
let closed: ReturnType<typeof localWorker> | undefined;
try {
  const base = await worker.ready;
  const children = execFileSync("ps", ["-o", "pid=,comm=", "--ppid", String(process.pid)], { encoding: "utf8" });
  const pid = children.split("\n").map(line => /^\s*(\d+)\s+workerd(?:\S*)?\s*$/.exec(line)).find(match => match)?.[1];
  if (!pid) throw new Error("Cannot identify Workerd child for process metrics");
  async function processStats() {
    const stat = await readFile(`/proc/${pid}/stat`, "utf8");
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    const status = await readFile(`/proc/${pid}/status`, "utf8");
    return { cpu: (Number(fields[11]) + Number(fields[12])) * 1000 / ticks, rss: Number(/^VmRSS:\s+(\d+)/m.exec(status)?.[1]) };
  }
  const release = (await localDelivery(store).delivery.current()).release;
  const datasets = Object.keys(release.series);
  assert.ok(datasets.length >= 5);
  const entities = ["BRA", "DEU", "JPN", "USA"];
  const post = (body: object) => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const cases = [
    { name: "search", path: "/v1/search?q=electric", init: undefined },
    { name: "single-point", path: "/v1/query", init: post({ dataset_id: "wdi-eg-elc-accs-zs", entities: ["JPN"], start_year: 2020, end_year: 2020 }) },
    { name: "series-100", path: "/v1/query", init: post({ dataset_id: "wdi-eg-elc-accs-zs", entities, start_year: 2000, end_year: 2024 }) },
    { name: "join-2", path: "/v1/query", init: post({ dataset_ids: datasets.slice(0, 2), entities, start_year: 2000, end_year: 2024 }) },
    { name: "join-5", path: "/v1/query", init: post({ dataset_ids: datasets.slice(0, 5), entities, start_year: 2000, end_year: 2024 }) }
  ];
  const results = [];
  for (const test of cases) {
    async function fetchCase() {
      const reply = await fetch(new URL(test.path, base), test.init);
      assert.equal(reply.status, 200, await (reply.ok ? Promise.resolve("") : reply.text()));
      return (await reply.arrayBuffer()).byteLength;
    }
    for (let i = 0; i < 6; i++) await fetchCase();
    await delay(30);
    const start = await processStats(), ms: number[] = [];
    let response_bytes = 0, peak_rss_kib = start.rss;
    let batchReads = 0;
    for (let i = 0; i < repeats; i += concurrency) {
      calls = [];
      await Promise.all(Array.from({ length: concurrency }, async () => {
        const t = performance.now();
        response_bytes = await fetchCase();
        ms.push(performance.now() - t);
      }));
      batchReads += calls.length;
      peak_rss_kib = Math.max(peak_rss_kib, (await processStats()).rss);
    }
    const end = await processStats();
    let delivery_bytes = 0;
    for (const path of calls) {
      const [kind, hash] = path.split("/");
      const key = kind === "current" ? "current.json" : kind === "manifest" ? manifestKey(hash) : chunkKey(hash);
      delivery_bytes += (await store.stat(key))!.bytes;
    }
    ms.sort((a, b) => a - b);
    results.push({ case: test.name, delivery_reads: batchReads / repeats, delivery_bytes: delivery_bytes / concurrency, response_bytes,
      wall_median_ms: +((ms[repeats / 2 - 1] + ms[repeats / 2]) / 2).toFixed(3), wall_p95_ms: +ms[Math.ceil(repeats * .95) - 1].toFixed(3),
      workerd_process_mean_cpu_ms: +((end.cpu - start.cpu) / repeats).toFixed(3), sampled_process_peak_rss_kib: peak_rss_kib });
  }
  closed = localWorker({ local: false });
  const closedResponse = await fetch(new URL("/v1/search", await closed.ready));
  assert.equal(closedResponse.status, 429);
  const assets = await readdir("dist/web", { withFileTypes: true });
  const sizes = await Promise.all(assets.filter(entry => entry.isFile()).map(async entry => (await stat("dist/web/" + entry.name)).size));
  console.log(JSON.stringify({ static_asset_files: sizes.length, largest_static_asset_bytes: Math.max(0, ...sizes),
    runtime: process.version, samples_per_case: repeats, concurrency, process_ticks_per_second: ticks,
    release: release.id, closed_without_budget: closedResponse.status, results }, null, 2));
} finally { await Promise.all([worker.dispose(), closed?.dispose()]); }
