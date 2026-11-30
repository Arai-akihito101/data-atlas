import { manifestKey } from "../../packages/delivery/model.ts";
import { afterEach, expect, test } from "vitest";
import { mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalStore } from "../../packages/storage/local.ts";
import { reserveCloud, metrics } from "../../packages/storage/budget.ts";
import type { Usage } from "../../packages/storage/budget.ts";
import { localDelivery } from "../../packages/delivery/local.ts";
import { releasedService } from "../../packages/delivery/service.ts";
import { chunkKey } from "../../packages/delivery/model.ts";
import { activate, prepareSeries, previousRelease } from "../../scripts/release.ts";
import { update } from "../../scripts/update.ts";
import { retentionPlan } from "../../scripts/retention.ts";
import { validateRegistry } from "../../scripts/validate.ts";
import { localWorker } from "../../scripts/worker-dev.ts";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createHash } from "node:crypto";

const dirs: string[] = [];
const encode = (x: unknown) => new TextEncoder().encode(JSON.stringify(x));
const a = "wdi-eg-elc-accs-zs";
const b = "wdi-ne-exp-gnfs-cd";
const c = "wdi-nv-agr-totl-cd";
const allowed = (id: string) => [a, b, c].includes(id);
const input = { entities: ["JPN"], start_year: 2020, end_year: 2022 };
const { snapshots } = validateRegistry();
async function store() {
  const root = await mkdtemp(join(tmpdir(), "atlas-phase2-"));
  dirs.push(root);
  return new LocalStore(root);
}
afterEach(async () => { for (const root of dirs.splice(0)) await rm(root, { force: true, recursive: true }); });
async function published(backend: LocalStore) {
  return activate(backend, Object.fromEntries(await Promise.all(
    [a, b, c].map(async id => [id, await prepareSeries(backend, snapshots[id])] as const))), allowed);
}

test("local backend streams, pages, verifies checksums, removes and rejects path escapes", async () => {
  const backend = await store();
  const stream = new ReadableStream<Uint8Array>({ start(controller) {
    controller.enqueue(new TextEncoder().encode("hello"));
    controller.enqueue(new TextEncoder().encode(" world"));
    controller.close();
  } });
  const { sha256 } = await backend.write("data/a.json", stream);
  expect(await backend.stat("data/a.json")).toEqual({ key: "data/a.json", bytes: 11 });
  expect(await backend.verify("data/a.json", sha256)).toBe(true);
  expect(await backend.verify("data/a.json", "0".repeat(64))).toBe(false);
  await backend.write("data/b.json", encode({}));
  expect(await backend.list("data/", { limit: 1 })).toMatchObject({ next: "data/a.json" });
  expect((await backend.list("data/", { after: "data/a.json" })).items[0].key).toBe("data/b.json");
  await expect(backend.read("data/../escape")).rejects.toThrow();
  await symlink("/tmp", join(backend.root, "linked"));
  await expect(backend.read("linked/secret")).rejects.toThrow();
  await backend.remove("data/a.json");
  expect(await backend.stat("data/a.json")).toBeNull();
});
test("all 500 checked rows survive chunk encoding byte counts and checksums", async () => {
  const backend = await store();
  const local = localDelivery(backend).delivery;
  let count = 0;
  for (const snapshot of Object.values(snapshots)) {
    const series = await prepareSeries(backend, snapshot);
    const actual = (await Promise.all(series.chunks.map(chunk => local.read(chunk)))).flat();
    expect(actual).toEqual(snapshot.rows);
    count += actual.length;
  }
  expect(count).toBe(500);
});
test("search and describe read only index, query reads one overlapping chunk", async () => {
  const backend = await store();
  await published(backend);
  const local = localDelivery(backend).delivery;
  const reads: string[] = [];
  let manifests = 0;
  const service = await releasedService({ ...local,
    async chunks(entry) { manifests++; return local.chunks!(entry); },
    async read(chunk) { reads.push(chunk.id); return local.read(chunk); } });
  await service.search({ q: "electricity" });
  expect(service.describe({ dataset_id: a }).coverage?.stored?.rows).toBe(100);
  expect(reads).toEqual([]);
  expect(manifests).toBe(0);
  const result = await service.query({ ...input, dataset_id: a });
  expect(result.rows).toHaveLength(3);
  expect(reads).toHaveLength(1);
  expect(manifests).toBe(1);
});
test("failed validation does not publish a partial release", async () => {
  const backend = await store();
  const current = await published(backend);
  const broken = structuredClone(current.series);
  broken[a].chunks[0].id = "0".repeat(64);
  await expect(activate(backend, broken, allowed)).rejects.toThrow("missing or corrupt");
  expect((await previousRelease(backend))?.release.id).toBe(current.id);
});
test("bad chunk bytes fail checksum verification at read time", async () => {
  const backend = await store();
  const release = await published(backend);
  const chunk = release.series[a].chunks[0];
  await backend.write(chunkKey(chunk.id), encode({ invalid: true }));
  await expect(localDelivery(backend).delivery.read(chunk)).rejects.toThrow("Verified delivery");
});
test("joins preserve distinct units, source nulls and omit unpublished keys", async () => {
  const backend = await store();
  await published(backend);
  const service = await releasedService(localDelivery(backend).delivery);
  const row = snapshots[c].rows.find(([, , value]) => value === null)!;
  const joined = await service.queryMany({ dataset_ids: [a, c], entities: [row[0]], start_year: row[1] - 1, end_year: row[1] });
  expect(joined.series[0].unit).not.toBe(joined.series[1].unit);
  expect(joined.rows.at(-1)?.at(-1)).toBeNull();
  expect(joined.rows.every(item => item[1] >= 2000)).toBe(true);
});
test("incompatible definitions are rejected with a reason before reading chunks", async () => {
  const backend = await store();
  await published(backend);
  const delivery = localDelivery(backend).delivery;
  const { createService } = await import("../../packages/core/service.ts");
  const { releasedCatalog } = await import("../../packages/delivery/service.ts");
  const context = await releasedCatalog(delivery);
  context.context.joins = { [a]: "annual", [b]: "monthly" } as typeof context.context.joins;
  await expect(createService(context.catalog, context.context).queryMany({ ...input, dataset_ids: [a, b] }))
    .rejects.toMatchObject({ code: "INCOMPATIBLE_DATASETS", message: expect.stringContaining("grain") });
});
test("archival batch resumes completed units without changing the prior release on failure", async () => {
  const archive = await store(), backend = await store();
  const original = await published(backend);
  const units = [a, b].map(dataset => ({ id: dataset, dataset, region: ["JPN", "USA", "BRA", "DEU"], start: 2000, end: 2024 }));
  const seen: string[] = [];
  const reader = localDelivery(backend).delivery;
  const load = async (entry: typeof original.series[string]) => (await Promise.all(entry.chunks.map(chunk => reader.read(chunk)))).flat();
  let interrupt = true;
  const get: Parameters<typeof update>[4] = async (unit, save) => {
    seen.push(unit.id);
    if (unit.id === b && interrupt) throw new Error("interrupted");
    const snapshot = structuredClone(snapshots[unit.id]);
    const bytes = encode({ fixture: unit.id });
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const url = snapshot.provenance.source_url;
    await save(url, sha256, bytes);
    snapshot.provenance.pages = [{ url, sha256 }];
    return snapshot;
  };
  await expect(update(archive, backend, "test-run", units, get, allowed, load)).rejects.toThrow("interrupted");
  expect((await previousRelease(backend))?.release.id).toBe(original.id);
  interrupt = false;
  await update(archive, backend, "test-run", units, get, allowed, load);
  await update(archive, backend, "test-run", units, get, allowed, load);
  expect(seen).toEqual([a, b, b]);
  expect((await previousRelease(backend))?.release.id).toBe(original.id);
  expect((await archive.list("runs/test-run")).items.some(item => item.key.endsWith(".csv.gz"))).toBe(true);
});
test("quota admission rejects unknown evidence and serializes over-budget calls", async () => {
  const backend = await store();
  const metric = (n: number) => Object.fromEntries(metrics.map(key => [key, n])) as Usage;
  const now = Date.now();
  const evidence = { provider: "demo", period: "day", checkedAt: now, expiresAt: now + 100, periodEndsAt: now + 100,
    automaticChargesPrevented: true, free: metric(100), used: metric(10), forecastOther: metric(10) };
  await expect(reserveCloud(backend.root, undefined, metric(1), now)).rejects.toMatchObject({ code: "BUDGET_EXHAUSTED" });
  const results = await Promise.allSettled([reserveCloud(backend.root, evidence, metric(10), now), reserveCloud(backend.root, evidence, metric(10), now)]);
  expect(results.filter(item => item.status === "fulfilled")).toHaveLength(1);
  await expect(reserveCloud(backend.root, evidence, metric(7), now)).rejects.toMatchObject({ code: "BUDGET_EXHAUSTED" });
});
test("retention dry run honors age and generation and retains last committed run", async () => {
  const archive = await store();
  for (const [id, updated_at] of [["old", "2026-01-01"], ["newer", "2026-11-28"], ["latest", "2026-11-29"]]) {
    await archive.write(`runs/${id}/state.json`, encode({ status: "committed", updated_at }));
  }
  expect((await retentionPlan(archive, 90, 1, Date.parse("2026-11-30"))).sort()).toEqual(["newer", "old"]);
});
test("REST and MCP agree on joined output and live revocation blocks old private paths", async () => {
  const backend = await store();
  const release = await published(backend);
  const worker = localWorker({ deliveryDir: backend.root });
  const client = new Client({ name: "phase2-test", version: "1.0.0" });
  const transport = new StdioClientTransport({ command: process.execPath, args: ["apps/mcp/server.ts"],
    env: { ATLAS_DELIVERY_DIR: backend.root } });
  try {
    const base = await worker.ready;
    await client.connect(transport);
    const query = { ...input, dataset_ids: [a, b] };
    const http = () => fetch(new URL("/v1/query", base), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(query) });
    const result = await (await http()).json();
    expect(result).toMatchObject({ join: "inner", columns: ["entity_id", "year", a, b] });
    expect((await client.callTool({ name: "fetch_data", arguments: query })).structuredContent).toEqual(result);
    await activate(backend, release.series, allowed, [a]);
    // Attempted rollback still honors the persistent deny list.
    await activate(backend, release.series, allowed);
    expect((await http()).status).toBe(403);
    expect((await client.callTool({ name: "fetch_data", arguments: query })).isError).toBe(true);
    for (const path of ["/current.json", "/" + chunkKey(release.series[a].chunks[0].id), "/chunk/" + release.series[a].chunks[0].id]) {
      expect((await fetch(new URL(path, base))).status).toBe(404);
    }
  } finally { await Promise.all([client.close(), worker.dispose()]); }
}, 15000);

test("joined rows omit keys missing from either source and preserve order", async () => {
  const backend = await store();
  const original = await published(backend);
  const shorter = structuredClone(snapshots[b]);
  shorter.rows = shorter.rows.filter(([entity, year]) => entity !== "JPN" || year !== 2021);
  await activate(backend, { ...original.series, [b]: await prepareSeries(backend, shorter) }, allowed);
  const service = await releasedService(localDelivery(backend).delivery);
  const result = await service.queryMany({ ...input, dataset_ids: [a, b] });
  expect(result.rows.map(row => row.slice(0, 2))).toEqual([["JPN", 2020], ["JPN", 2022]]);
  expect(result).toMatchObject({ status: "partial", complete: false });
});

test("a validated revision switches all consumers to a new release and invalidates the old cursor", async () => {
  const backend = await store();
  const original = await published(backend);
  const before = await releasedService(localDelivery(backend).delivery);
  const query = { ...input, dataset_id: a, limit: 1 };
  const first = await before.query(query);
  const revised = structuredClone(snapshots[a]);
  revised.rows.find(row => row[0] === "JPN" && row[1] === 2020)![2] = 99;
  const next = await activate(backend, { ...original.series, [a]: await prepareSeries(backend, revised) }, allowed);
  expect(next.id).not.toBe(original.id);
  const after = await releasedService(localDelivery(backend).delivery);
  expect((await after.query(query)).rows).toEqual([["JPN", 2020, 99]]);
  await expect(after.query({ ...query, cursor: first.next_cursor })).rejects.toMatchObject({ code: "INVALID_PARAMETER" });
});

test("corrupt observation manifest is rejected without affecting catalogue search", async () => {
  const backend = await store();
  await published(backend);
  const reader = localDelivery(backend).delivery;
  const { release } = await reader.current();
  const manifest = release.series[a].manifest!;
  await backend.write(manifestKey(manifest), encode({ version: 1, chunks: [] }));
  const service = await releasedService(reader);
  expect(await service.search({ q: "electricity" })).toMatchObject({ status: "ok" });
  await expect(service.query({ ...input, dataset_id: a })).rejects.toThrow("Verified delivery");
});
