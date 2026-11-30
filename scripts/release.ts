import { assertEurostatTarget, eurostatRegions } from "../packages/connector-runtime/eurostat.ts";
import { catalog } from "../packages/core/catalog.ts";
import type { CoverageRange } from "../packages/core/annual.ts";
import { compactRows } from "../packages/delivery/codec.ts";
import { createHash } from "node:crypto";
import type { Observation, Snapshot } from "../packages/core/types.ts";
import { LocalStore } from "../packages/storage/local.ts";
import type { ObjectStore } from "../packages/storage/index.ts";
import { catalogueBytes, chunkKey, chunkBytes, manifestKey } from "../packages/delivery/model.ts";
import type { Chunk, SeriesRelease, Release, Inventory } from "../packages/delivery/model.ts";
import { deliveryRoot, localDelivery } from "../packages/delivery/local.ts";
import { validateRegistry } from "./validate.ts";
import { withCollectionLock } from "./live-lock.ts";

const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
export interface Publication { release: Release; revoked: string[]; inventory?: Inventory }

async function previousRoot(store: ObjectStore): Promise<Publication | null> {
  if (!await store.stat("current.json")) return null;
  return localDelivery(store).delivery.current();
}

export async function previousRelease(store: ObjectStore): Promise<Publication | null> {
  const previous = await previousRoot(store);
  if (!previous) return null;
  const reader = localDelivery(store).delivery;
  const series = Object.fromEntries(await Promise.all(Object.entries(previous.release.series).map(async ([id, entry]) => {
    const { manifest: _manifest, ...metadata } = entry;
    return [id, { ...metadata, chunks: await reader.chunks!(entry) }];
  })));
  return { ...previous, release: { ...previous.release, series } };
}

export async function prepareSeries(store: ObjectStore, snapshot: Snapshot): Promise<SeriesRelease> {
  let start = Infinity;
  let end = -Infinity;
  let nulls = 0;
  let prior = "";
  for (const [entity, year, value] of snapshot.rows) {
    const key = entity + year;
    if (!/^[A-Z]{3}$/.test(entity) || !Object.hasOwn(snapshot.entities, entity) ||
        !Number.isInteger(year) || year < 1900 || year > 2100 ||
        (value !== null && !Number.isFinite(value)) || key <= prior) throw new Error("Invalid observation order or value");
    prior = key;
    start = Math.min(start, year);
    end = Math.max(end, year);
    nulls += Number(value === null);
  }
  if (nulls === snapshot.rows.length) throw new Error("No verified numeric observations");
  const chunks: Chunk[] = [];
  async function write(rows: Observation[]) {
    const bytes = encode({ dataset_id: snapshot.dataset_id, blocks: compactRows(rows) });
    if (bytes.length > chunkBytes && rows.length > 1) {
      const middle = Math.floor(rows.length / 2);
      await write(rows.slice(0, middle));
      await write(rows.slice(middle));
      return;
    }
    if (bytes.length > chunkBytes) throw new Error("Chunk exceeds delivery limit");
    const id = hash(bytes);
    const key = chunkKey(id);
    if (!await store.verify(key, id)) await store.write(key, bytes);
    if (!await store.verify(key, id)) throw new Error("Chunk checksum mismatch");
    const years = rows.map(row => row[1]);
    chunks.push({ id, sha256: id, dataset_id: snapshot.dataset_id, entity: rows[0][0], last_entity: rows.at(-1)![0],
      start: Math.min(...years), end: Math.max(...years), rows: rows.length, bytes: bytes.length, version: 1, format: "compact-json" });
  }
  for (let offset = 0; offset < snapshot.rows.length; offset += 1600) {
    await write(snapshot.rows.slice(offset, offset + 1600));
  }
  const coverage: CoverageRange[] = [];
  const scopes = new Set<string>();
  for (const page of snapshot.provenance.pages) {
    const url = new URL(page.url);
    if (snapshot.dataset_id === "eurostat-renewable-share") {
      assertEurostatTarget(url);
      const years = url.searchParams.getAll("time").map(Number);
      const entities = url.searchParams.getAll("geo").map(code => eurostatRegions[code as keyof typeof eurostatRegions]);
      for (const year of years) coverage.push({ entities, start: year, end: year });
      continue;
    }
    const path = /^\/v2\/country\/([A-Z]{3}(?:;[A-Z]{3})*)\/indicator\//.exec(url.pathname);
    const date = /^(\d{4}):(\d{4})$/.exec(url.searchParams.get("date") ?? "");
    if (url.origin !== "https://api.worldbank.org" || !path || !date) continue;
    const key = path[1] + ":" + date[0];
    if (scopes.has(key)) continue;
    scopes.add(key);
    coverage.push({ entities: path[1].split(";"), start: Number(date[1]), end: Number(date[2]) });
  }
  return { entities: snapshot.entities, start, end, rows: snapshot.rows.length, nulls, chunks, provenance: snapshot.provenance,
    ...(coverage.length ? { coverage } : {}) };
}

function publicationMetadata(eligible: Record<string, SeriesRelease>, previousInventory?: Inventory) {
  const release: Release = { version: 1, id: hash(encode(eligible)), series: eligible };
  const inventory = { ...previousInventory, ...Object.fromEntries(Object.entries(eligible).map(([id, { start, end, entities, rows, nulls }]) =>
    [id, { start, end, entities, rows, nulls }])) };
  return { release, inventory };
}
export function encodePublication(eligible: Record<string, SeriesRelease>, deny: string[], previousInventory?: Inventory) {
  const { release, inventory } = publicationMetadata(eligible, previousInventory);
  return { release, publication: encode({ release, revoked: deny, inventory }) };
}

export async function activate(store: ObjectStore, series: Record<string, SeriesRelease>, allowed: (id: string) => boolean, revoked?: string[]) {
  const previous = await previousRoot(store);
  const deny = [...new Set([...(previous?.revoked ?? []), ...(revoked ?? [])])].sort();
  const eligible = Object.fromEntries(Object.entries(series).sort().filter(([id]) => allowed(id) && !deny.includes(id)));
  for (const [id, entry] of Object.entries(eligible)) {
    for (const chunk of entry.chunks) {
      if (chunk.dataset_id !== id || chunk.id !== chunk.sha256 || !/^[a-f0-9]{64}$/.test(chunk.id) ||
          !await store.verify(chunkKey(chunk.id), chunk.sha256)) throw new Error("Release contains a missing or corrupt chunk");
    }
  }
  const { release, inventory } = publicationMetadata(eligible, previous?.inventory);
  const versioned: Release = { ...release, version: 2, series: {} };
  for (const [id, entry] of Object.entries(eligible)) {
    const index = encode({ version: 1, chunks: entry.chunks });
    if (index.length > catalogueBytes) throw new Error("Series index exceeds configured size");
    const digest = hash(index);
    const key = manifestKey(digest);
    if (!await store.verify(key, digest)) await store.write(key, index);
    if (!await store.verify(key, digest)) throw new Error("Series index checksum mismatch");
    versioned.series[id] = { ...entry, chunks: [], manifest: digest };
  }
  const root = encode({ release: versioned, revoked: deny, inventory });
  if (root.length > catalogueBytes) throw new Error("Release root exceeds configured size");
  if (previous?.release.version !== 2 || previous.release.id !== release.id || JSON.stringify(previous.revoked) !== JSON.stringify(deny)) {
    await store.write("current.json", root);
  }
  return { ...release, version: 2 };
}

async function main() {
  validateRegistry();
  const { datasets } = catalog;
  const allowed = (id: string) => datasets.some(dataset => dataset.id === id && dataset.capabilities.licensed);
  const store = new LocalStore(deliveryRoot());
  const previous = await previousRoot(store);
  const [command = "bootstrap", id] = process.argv.slice(2);
  if (command === "revoke") {
    if (!id || !datasets.some(dataset => dataset.id === id) && !catalog.metadata?.has(id)) throw new Error("Unknown dataset");
    const deny = [...new Set([...(previous?.revoked ?? []), id])].sort();
    const series = Object.fromEntries(Object.entries(previous?.release.series ?? {}).filter(([key]) => !deny.includes(key) && allowed(key)));
    const release: Release = { version: previous?.release.version ?? 2, id: hash(encode(series)), series };
    await store.write("current.json", encode({ release, revoked: deny, inventory: previous?.inventory }));
    console.log("Revoked", id);
    return;
  }
  if (command === "migrate") {
    const existing = await previousRelease(store);
    if (!existing) throw new Error("Bootstrap the store first");
    const reader = localDelivery(store).delivery;
    const series: Record<string, SeriesRelease> = {};
    for (const [dataset_id, entry] of Object.entries(existing.release.series)) {
      if (!allowed(dataset_id) || existing.revoked.includes(dataset_id)) continue;
      const rows = [];
      for (const chunk of entry.chunks) rows.push(...await reader.read(chunk));
      series[dataset_id] = await prepareSeries(store, { kind: "time_series", dataset_id, rows, entities: entry.entities, provenance: entry.provenance });
    }
    const release = await activate(store, series, allowed);
    console.log("Migrated release", release.id);
    return;
  }
  if (command !== "bootstrap") throw new Error("Expected bootstrap, migrate or revoke");
  await bootstrap();
}

export async function bootstrap() {
  const { snapshots, datasets } = validateRegistry();
  const allowed = (id: string) => datasets.some(dataset => dataset.id === id && dataset.capabilities.licensed);
  const store = new LocalStore(deliveryRoot());
  if (await previousRoot(store)) return;
  const series: Record<string, SeriesRelease> = {};
  for (const [id, snapshot] of Object.entries(snapshots)) if (allowed(id)) series[id] = await prepareSeries(store, snapshot);
  const release = await activate(store, series, allowed);
  const verified = await localDelivery(store).delivery.current();
  if (verified.release.id !== release.id) throw new Error("Release verification failed");
  console.log("Delivery release", release.id, Object.keys(release.series).length);
}

if (import.meta.main) await withCollectionLock(main);
