import { createHash } from "node:crypto";
import type { Observation, Snapshot } from "../packages/core/types.ts";
import { readBounded } from "../packages/core/errors.ts";
import { LocalStore } from "../packages/storage/local.ts";
import type { ObjectStore } from "../packages/storage/index.ts";
import { catalogueBytes, chunkKey, chunkBytes } from "../packages/delivery/model.ts";
import type { Chunk, SeriesRelease, Release, Inventory } from "../packages/delivery/model.ts";
import { deliveryRoot, localDelivery } from "../packages/delivery/local.ts";
import { validateRegistry } from "./validate.ts";
import { withCollectionLock } from "./live-lock.ts";

const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
export interface Publication { release: Release; revoked: string[]; inventory?: Inventory }

export async function previousRelease(store: ObjectStore): Promise<Publication | null> {
  const body = await store.read("current.json");
  return body ? JSON.parse(await readBounded(body, catalogueBytes)) : null;
}

export async function prepareSeries(store: ObjectStore, snapshot: Snapshot): Promise<SeriesRelease> {
  const partitions = new Map<string, Observation[]>();
  let start = Infinity;
  let end = -Infinity;
  let nulls = 0;
  let prior = "";
  for (const row of snapshot.rows) {
    const [entity, year, value] = row;
    const key = entity + year;
    if (!/^[A-Z]{3}$/.test(entity) || !Object.hasOwn(snapshot.entities, entity) ||
        !Number.isInteger(year) || year < 1900 || year > 2100 ||
        (value !== null && !Number.isFinite(value)) || key <= prior) throw new Error("Invalid observation order or value");
    prior = key;
    start = Math.min(start, year);
    end = Math.max(end, year);
    nulls += Number(value === null);
    const partition = entity + Math.floor(year / 10);
    const rows = partitions.get(partition) ?? [];
    rows.push(row);
    partitions.set(partition, rows);
  }
  if (!partitions.size || nulls === snapshot.rows.length) throw new Error("No verified numeric observations");
  const chunks: Chunk[] = [];
  for (const rows of partitions.values()) {
    const bytes = encode({ dataset_id: snapshot.dataset_id, rows });
    const id = hash(bytes);
    if (bytes.length > chunkBytes) throw new Error("Chunk exceeds delivery limit");
    const key = chunkKey(id);
    if (!await store.verify(key, id)) await store.write(key, bytes);
    if (!await store.verify(key, id)) throw new Error("Chunk checksum mismatch");
    chunks.push({ id, sha256: id, dataset_id: snapshot.dataset_id, entity: rows[0][0], start: rows[0][1],
      end: rows.at(-1)![1], rows: rows.length, bytes: bytes.length, version: 1, format: "json" });
  }
  return { entities: snapshot.entities, start, end, rows: snapshot.rows.length, nulls, chunks, provenance: snapshot.provenance };
}

export function encodePublication(eligible: Record<string, SeriesRelease>, deny: string[], previousInventory?: Inventory) {
  const release: Release = { version: 1, id: hash(encode(eligible)), series: eligible };
  const inventory = { ...previousInventory, ...Object.fromEntries(Object.entries(eligible).map(([id, { start, end, entities, rows, nulls }]) =>
    [id, { start, end, entities, rows, nulls }])) };
  const publication = encode({ release, revoked: deny, inventory });
  return { release, publication };
}

export async function activate(store: ObjectStore, series: Record<string, SeriesRelease>, allowed: (id: string) => boolean, revoked?: string[]) {
  const previous = await previousRelease(store);
  const deny = [...new Set([...(previous?.revoked ?? []), ...(revoked ?? [])])].sort();
  const eligible = Object.fromEntries(Object.entries(series).sort().filter(([id]) => allowed(id) && !deny.includes(id)));
  for (const [id, entry] of Object.entries(eligible)) {
    for (const chunk of entry.chunks) {
      if (chunk.dataset_id !== id || chunk.id !== chunk.sha256 || !/^[a-f0-9]{64}$/.test(chunk.id) ||
          !await store.verify(chunkKey(chunk.id), chunk.sha256)) throw new Error("Release contains a missing or corrupt chunk");
    }
  }
  const { release, publication } = encodePublication(eligible, deny, previous?.inventory);
  if (publication.length > catalogueBytes) throw new Error("Release index exceeds configured size");
  if (!previous || previous.release.id !== release.id || JSON.stringify(previous.revoked) !== JSON.stringify(deny)) {
    await store.write("current.json", publication);
  }
  return release;
}

async function main() {
  const { datasets } = validateRegistry();
  const allowed = (id: string) => datasets.some(dataset => dataset.id === id && dataset.capabilities.licensed);
  const store = new LocalStore(deliveryRoot());
  const previous = await previousRelease(store);
  const [command = "bootstrap", id] = process.argv.slice(2);
  if (command === "revoke") {
    if (!id || !datasets.some(dataset => dataset.id === id)) throw new Error("Unknown dataset");
    const deny = [...new Set([...(previous?.revoked ?? []), id])].sort();
    const series = Object.fromEntries(Object.entries(previous?.release.series ?? {}).filter(([key]) => !deny.includes(key) && allowed(key)));
    const release: Release = { version: 1, id: hash(encode(series)), series };
    await store.write("current.json", encode({ release, revoked: deny, inventory: previous?.inventory }));
    console.log("Revoked", id);
    return;
  }
  if (command !== "bootstrap") throw new Error("Expected bootstrap or revoke");
  await bootstrap();
}

export async function bootstrap() {
  const { snapshots, datasets } = validateRegistry();
  const allowed = (id: string) => datasets.some(dataset => dataset.id === id && dataset.capabilities.licensed);
  const store = new LocalStore(deliveryRoot());
  if (await previousRelease(store)) return;
  const series: Record<string, SeriesRelease> = {};
  for (const [id, snapshot] of Object.entries(snapshots)) if (allowed(id)) series[id] = await prepareSeries(store, snapshot);
  const release = await activate(store, series, allowed);
  const verified = await localDelivery(store).delivery.current();
  if (verified.release.id !== release.id) throw new Error("Release verification failed");
  console.log("Delivery release", release.id, Object.keys(release.series).length);
}

if (import.meta.main) await withCollectionLock(main);
