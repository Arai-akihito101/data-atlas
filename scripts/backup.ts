import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { LocalStore } from "../packages/storage/local.ts";
import { deliveryRoot, localDelivery } from "../packages/delivery/local.ts";
import { chunkKey, manifestKey } from "../packages/delivery/model.ts";
import { codes, readBounded } from "../packages/core/errors.ts";
import { catalog } from "../packages/core/catalog.ts";
import { withCollectionLock } from "./live-lock.ts";
import { validateBulkCandidate } from "./wdi-bulk-candidate.ts";
import type { Completed } from "./update.ts";

const encoder = new TextEncoder();
const digest = (s: Uint8Array | string) => createHash("sha256").update(s).digest("hex");
const sha = /^[a-f0-9]{64}$/;
const ledger = new URL("../.atlas-collection-last-run", import.meta.url);
const eurostatLedger = new URL("../.atlas-eurostat-last-run", import.meta.url);
const eurostatControl = "control/eurostat-last-run";
const bulkState = "control/wdi-bulk-state.json";
const validLedger = (value: string) => /^\d{1,16}$/.test(value) && Number.isSafeInteger(Number(value));
const base = new URL("../", import.meta.url);
const metadataKeys = [
  "registry/catalog-v04.json", "registry/connectors/world-bank-wdi.json", "registry/datasets/world-bank.json",
  "registry/licenses/world-bank.json", "registry/mappings/world-bank.json", "registry/policy/world-bank.json",
  "registry/sources/world-bank.json", "registry/sources/eurostat.json", "registry/datasets/eurostat.json", "registry/licenses/eurostat.json"
];
const archiveKey = /^runs\/[a-z0-9-]{1,64}\/(?:state\.json|changes\/[a-z0-9-]+\.json|[a-z0-9-]+\/(?:checkpoint\.json|normalized\.csv\.gz|raw\/[a-f0-9]{64}\.json))$/;
const safePath = (key: string) => metadataKeys.includes(key) || key === "control/collection-last-run" || key === eurostatControl ||
  key === "delivery/current.json" || /^delivery\/(?:manifests|chunks)\/[a-f0-9]{2}\/[a-f0-9]{64}\.json$/.test(key) ||
  key.startsWith("archive/") && (archiveKey.test(key.slice(8)) || key === "archive/" + bulkState || /^archive\/bulk\/wdi\/[a-f0-9]{64}\.json$/.test(key) || /^archive\/verification\/wdi-expansion-stage-[12]\.json$/.test(key));
interface Entry { key: string; bytes: number; sha256: string }
interface Manifest { version: 1; release_id: string; committed_runs: string[]; skipped_runs: number; objects: Entry[] }
const maxManifest = 8 * 1024 * 1024;
const limit = 1024 * 1024 * 1024;
const driveBudget = 100_000_000_000;
const allowedSeries = () => new Set(catalog.datasets.filter(d => d.capabilities.licensed).map(d => d.id));
async function json<T>(store: LocalStore, key: string, limitBytes: number): Promise<T> {
  const body = await store.read(key);
  if (!body) throw new Error("Required backup object is missing");
  return JSON.parse(await readBounded(body, limitBytes));
}
async function paths(store: LocalStore, prefix: string) {
  const result: string[] = [];
  let after: string | undefined;
  do {
    const page = await store.list(prefix, { after });
    result.push(...page.items.map(item => item.key));
    after = page.next ?? undefined;
  } while (after);
  return result;
}
async function copy(input: LocalStore, from: string, output: LocalStore, to: string, maximum: number) {
  const size = (await input.stat(from))?.bytes;
  if (size === undefined || size > maximum) throw new Error("Backup input missing or byte budget exceeded");
  const body = await input.read(from);
  if (!body) throw new Error("Required backup object is missing");
  let remaining = size;
  const written = await output.write(to, body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      remaining -= chunk.length;
      if (remaining < 0) throw new Error("Backup object changed while copying");
      controller.enqueue(chunk);
    }
  })));
  if (written.bytes !== size) throw new Error("Backup object changed while copying");
  return written;
}

async function deliveryFiles(store: LocalStore, allowed: Set<string>, knownRevoked: string[] = []) {
  const reader = localDelivery(store).delivery;
  const current = await reader.current();
  const blocked = new Set([...current.revoked, ...knownRevoked]);
  if (knownRevoked.some(id => !current.revoked.includes(id))) throw new Error("Backup lacks current withdrawal records");
  const files = new Set(["current.json"]);
  for (const [id, entry] of Object.entries(current.release.series)) {
    if (!allowed.has(id) || blocked.has(id)) throw new Error("Delivery contains restricted series");
    if (entry.manifest) files.add(manifestKey(entry.manifest));
    let count = 0, nulls = 0;
    for (const chunk of await reader.chunks!(entry)) {
      if (chunk.dataset_id !== id) throw new Error("Cross-series delivery object");
      const rows = await reader.read(chunk);
      count += rows.length; nulls += rows.filter(row => row[2] === null).length;
      files.add(chunkKey(chunk.id));
    }
    if (count !== entry.rows || nulls !== entry.nulls) throw new Error("Delivery totals differ from the manifest");
  }
  return { current, files };
}
async function archiveFiles(store: LocalStore, allowed: Set<string>, revoked: string[]) {
  const all = await paths(store, "runs");
  const states = all.filter(path => /^runs\/[a-z0-9-]{1,64}\/state\.json$/.test(path));
  const files = new Set<string>();
  const committed: string[] = [];
  const datasets = new Set<string>();
  let skipped = 0;
  for (const state of states) {
    const runState = await json<{ status: string; plan?: string; reason?: string; updated_at?: string }>(store, state, 8192);
    if (runState.status !== "committed") {
      skipped++;
      // Retain resumable run metadata, without copying incomplete responses or arbitrary error text.
      if (runState.status === "review" && Object.keys(runState).length === 4 &&
          sha.test(runState.plan ?? "") && (runState.reason === "UNKNOWN" || Object.hasOwn(codes, runState.reason ?? "")) &&
          /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(runState.updated_at ?? "")) files.add(state);
      continue;
    }
    const root = state.slice(0, -"/state.json".length);
    const member = all.filter(path => path.startsWith(root + "/"));
    const checkpoints = member.filter(path => path.endsWith("/checkpoint.json") && archiveKey.test(path));
    if (!checkpoints.length) throw new Error("Committed run has no checkpoints");
    for (const file of checkpoints) {
      const prefix = file.slice(0, -"/checkpoint.json".length);
      const { snapshot, raw, normalized } = await json<Completed>(store, file, 1024 * 1024);
      if (!allowed.has(snapshot.dataset_id) || revoked.includes(snapshot.dataset_id) || !Array.isArray(raw) || !raw.length) {
        throw new Error("Archive contains restricted or incomplete committed data");
      }
      for (const item of [normalized, ...raw]) {
        if (!item.key.startsWith(prefix + "/") || !archiveKey.test(item.key) || !sha.test(item.sha256)
          || (item === normalized ? item.key !== prefix + "/normalized.csv.gz" : item.key !== prefix + "/raw/" + item.sha256 + ".json")
          || !await store.verify(item.key, item.sha256)) throw new Error("Archive checkpoint integrity check failed");
        files.add(item.key);
      }
      if (raw.length !== snapshot.provenance.pages.length || raw.some((page, i) =>
        page.sha256 !== snapshot.provenance.pages[i].sha256 || page.url !== snapshot.provenance.pages[i].url)) throw new Error("Archive provenance mismatch");
      files.add(file);
      datasets.add(snapshot.dataset_id);
      const change = root + "/changes/" + snapshot.dataset_id + ".json";
      if (member.includes(change)) files.add(change);
    }
    files.add(state);
    committed.push(root.slice(5));
  }
  for (const run of committed.filter(id => /^wdi-expansion-stage-[12]$/.test(id))) {
    const key = "verification/" + run + ".json";
    if (await store.stat(key)) {
      const report = await json<{ mode: string; scopes: unknown[] }>(store, key, 4 * 1024 * 1024);
      if (report.mode !== "all_rows" || !Array.isArray(report.scopes) || report.scopes.length !== 20) throw new Error("Invalid WDI verification report");
      files.add(key);
    }
  }
  if (await store.stat(bulkState)) {
    const state = await json<{ attempt_ms: number; status: string; candidate_sha256?: string }>(store, bulkState, 8192);
    if (!Number.isSafeInteger(state.attempt_ms) || state.attempt_ms <= 0 ||
        !["in_progress", "failed", "upstream_rejected", "staged", "unchanged"].includes(state.status)) {
      throw new Error("Invalid WDI bulk ledger");
    }
    files.add(bulkState);
    if (state.candidate_sha256 !== undefined) {
      if (!sha.test(state.candidate_sha256)) throw new Error("Invalid bulk candidate hash");
      const key = `bulk/wdi/${state.candidate_sha256}.json`;
      if (!await store.verify(key, state.candidate_sha256)) throw new Error("Bulk candidate missing or inconsistent");
      validateBulkCandidate(await json(store, key, 32 * 1024 * 1024), allowed, revoked);
      files.add(key);
    }
  }
  return { files, committed, skipped, datasets };
}

async function newDirectory<T>(root: string, work: () => Promise<T>) {
  await mkdir(root, { mode: 0o700 });
  try { return await work(); }
  catch (error) { await rm(root, { recursive: true, force: true }); throw error; }
}

export async function exportBackup(target: string, delivery: LocalStore, archive: LocalStore, lastRun: string, eurostatLastRun?: string, storageAllowance = limit + maxManifest) {
  const allowed = allowedSeries();
  if (!validLedger(lastRun) || eurostatLastRun !== undefined && !validLedger(eurostatLastRun)) throw new Error("Invalid collection ledger");
  const { current, files } = await deliveryFiles(delivery, allowed);
  const archives = await archiveFiles(archive, allowed, current.revoked);
  if (([...archives.datasets, ...Object.keys(current.release.series)].some(id => catalog.datasets.some(dataset => dataset.id === id && dataset.source_id === "eurostat"))) && !eurostatLastRun) {
    throw new Error("Eurostat collection ledger is required for this backup");
  }
  return newDirectory(target, async () => {
    const store = new LocalStore(target), entries: Entry[] = [];
    let total = 0;
    const record = (key: string, value: Omit<Entry, "key">) => { total += value.bytes; entries.push({ key, ...value }); };
    for (const [prefix, source, keys] of [["delivery", delivery, files], ["archive", archive, archives.files]] as const) {
      for (const key of keys) record(prefix + "/" + key, await copy(source, key, store, prefix + "/" + key, Math.min(limit, storageAllowance) - total));
    }
    async function writeMetadata(key: string, body: Uint8Array) {
      if (total + body.byteLength > Math.min(limit, storageAllowance)) throw new Error("Backup byte budget exceeded");
      record(key, await store.write(key, body));
    }
    for (const key of metadataKeys) await writeMetadata(key, await readFile(new URL(key, base)));
    await writeMetadata("control/collection-last-run", encoder.encode(lastRun));
    if (eurostatLastRun !== undefined) await writeMetadata(eurostatControl, encoder.encode(eurostatLastRun));
    const manifest: Manifest = { version: 1, release_id: current.release.id, committed_runs: archives.committed, skipped_runs: archives.skipped,
      objects: entries.sort((a, b) => a.key.localeCompare(b.key)) };
    const bytes = encoder.encode(JSON.stringify(manifest));
    if (bytes.length > maxManifest || total > limit || total + bytes.length > storageAllowance) throw new Error("Backup exceeds configured local size");
    return { ...await store.write("manifest.json", bytes), objects: entries.length, payload_bytes: total,
      archive_runs: archives.committed.length, skipped_runs: archives.skipped };
  });
}

async function usedDriveBytes(root: string): Promise<number> {
  const info = await lstat(root);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("Drive backup root must be an existing directory");
  let bytes = 0;
  for (const name of await readdir(root)) {
    const path = resolve(root, name);
    const child = await lstat(path);
    if (child.isSymbolicLink()) throw new Error("Unexpected link in Drive backup root");
    if (child.isDirectory()) bytes += await usedDriveBytes(path);
    else if (child.isFile()) bytes += child.size;
    else throw new Error("Unexpected object in Drive backup root");
    if (bytes >= driveBudget) throw new Error("Drive backup budget exhausted");
  }
  return bytes;
}

export async function exportDriveBackup(root: string, delivery: LocalStore, archive: LocalStore, lastRun: string, eurostatLastRun?: string) {
  const folder = resolve(root);
  for (const local of [delivery.root, archive.root]) {
    const distance = relative(folder, local);
    const reverse = relative(local, folder);
    const outside = (path: string) => path === ".." || path.startsWith(".." + sep) || isAbsolute(path);
    if (!outside(distance) || !outside(reverse)) {
      throw new Error("Drive backup folder must be outside the active stores");
    }
  }
  if (!validLedger(lastRun) || Number(lastRun) <= 0 || (eurostatLastRun !== undefined &&
      (!validLedger(eurostatLastRun) || Number(eurostatLastRun) <= 0))) throw new Error("Restore the original collection ledgers first");
  const remaining = driveBudget - await usedDriveBytes(folder);
  const name = `backup-${new Date().toISOString().replace(/[:.]/g, "-").toLowerCase()}-${randomUUID()}`;
  return { backup: name, ...await exportBackup(resolve(folder, name), delivery, archive, lastRun, eurostatLastRun, remaining) };
}

export async function findDriveBackup(root: string, expected: string) {
  if (!sha.test(expected)) throw new Error("A trusted backup manifest SHA-256 is required");
  const store = new LocalStore(root);
  const candidates: string[] = [];
  for (const entry of await readdir(store.root, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^backup-[a-z0-9-]+$/.test(entry.name)) continue;
    const manifest = entry.name + "/manifest.json";
    const info = await store.stat(manifest);
    if (!info || info.bytes > maxManifest) continue;
    if (await store.verify(manifest, expected)) candidates.push(entry.name);
  }
  if (candidates.length !== 1) throw new Error("Expected exactly one Drive generation matching the trusted manifest");
  return resolve(store.root, candidates[0]);
}

export async function restoreBackup(source: string, target: string, expected: string, knownRevoked: string[] = []) {
  if (!sha.test(expected)) throw new Error("A trusted backup manifest SHA-256 is required");
  const input = new LocalStore(source);
  const manifestBytes = (await input.stat("manifest.json"))?.bytes;
  const stream = await input.read("manifest.json");
  if (!stream) throw new Error("Backup manifest missing");
  const text = await readBounded(stream, maxManifest);
  if (encoder.encode(text).length !== manifestBytes || digest(text) !== expected) throw new Error("Backup manifest SHA-256 mismatch");
  const manifest = JSON.parse(text) as Manifest;
  if (manifest.version !== 1 || !sha.test(manifest.release_id) || !Array.isArray(manifest.objects)
      || !Array.isArray(manifest.committed_runs) || !Number.isSafeInteger(manifest.skipped_runs) || manifest.skipped_runs < 0) throw new Error("Unsupported backup manifest");
  const objects = new Map<string, Entry>();
  let total = 0;
  for (const entry of manifest.objects) {
    if (!safePath(entry.key) || !sha.test(entry.sha256) || !Number.isSafeInteger(entry.bytes)
      || entry.bytes < 0 || objects.has(entry.key) || (total += entry.bytes) > limit) throw new Error("Invalid backup object index");
    objects.set(entry.key, entry);
  }
  for (const key of metadataKeys) {
    if (digest(await readFile(new URL(key, base))) !== objects.get(key)?.sha256) throw new Error("Checkout registry differs from the backup");
  }
  if (!objects.has("control/collection-last-run")) throw new Error("Backup lacks the collection ledger");
  return newDirectory(target, async () => {
    const output = new LocalStore(target);
    for (const entry of objects.values()) {
      const result = await copy(input, entry.key, output, entry.key, entry.bytes);
      if (result.sha256 !== entry.sha256 || result.bytes !== entry.bytes) throw new Error("Backup object checksum mismatch");
    }
    const allowed = allowedSeries();
    const delivery = await deliveryFiles(new LocalStore(resolve(target, "delivery")), allowed, knownRevoked);
    const archive = await archiveFiles(new LocalStore(resolve(target, "archive")), allowed, delivery.current.revoked);
    const restoredLedger = await output.read("control/collection-last-run");
    const lastRun = await readBounded(restoredLedger, 32);
    if (!validLedger(lastRun)) throw new Error("Invalid restored collection ledger");
    const expectedKeys = new Set([...metadataKeys, "control/collection-last-run", ...[...delivery.files].map(path => "delivery/" + path),
      ...[...archive.files].map(path => "archive/" + path)]);
    if (objects.has(eurostatControl)) {
      if (!validLedger(await readBounded(await output.read(eurostatControl), 32))) throw new Error("Invalid restored Eurostat ledger");
      expectedKeys.add(eurostatControl);
    } else if ([...archive.datasets, ...Object.keys(delivery.current.release.series)].some(id => catalog.datasets.some(dataset => dataset.id === id && dataset.source_id === "eurostat"))) {
      throw new Error("Backup lacks the Eurostat ledger");
    }
    if (expectedKeys.size !== objects.size || [...expectedKeys].some(key => !objects.has(key))
      || delivery.current.release.id !== manifest.release_id || archive.committed.sort().join() !== manifest.committed_runs.slice().sort().join()) {
      throw new Error("Backup object inventory differs from verified contents");
    }
    await output.write("restored.json", encoder.encode(JSON.stringify({ release_id: manifest.release_id, manifest_sha256: expected })));
    return { release_id: manifest.release_id, objects: objects.size, payload_bytes: total, archive_runs: archive.committed.length };
  });
}

if (import.meta.main) await withCollectionLock(async () => {
  const [command, source, target, expected] = process.argv.slice(2);
  const delivery = new LocalStore(deliveryRoot());
  if ((command === "export" || command === "export-drive") && source && !target) {
    if (command === "export-drive" && (!process.env.ATLAS_DELIVERY_DIR || !process.env.ATLAS_ARCHIVE_DIR)) {
      throw new Error("Set both active local store directories before backing up to Drive");
    }
    const last = await readFile(ledger, "utf8");
    const eurostatLast = await readFile(eurostatLedger, "utf8").catch(error => { if (error.code === "ENOENT") return undefined; throw error; });
    const exportTo = command === "export-drive" ? exportDriveBackup : exportBackup;
    console.log(JSON.stringify(await exportTo(resolve(source), delivery,
      new LocalStore(process.env.ATLAS_ARCHIVE_DIR ?? ".atlas-archive"), last.trim(), eurostatLast?.trim())));
  } else if ((command === "restore" || command === "restore-drive") && source && target && expected) {
    const currentWithdrawals = process.env.ATLAS_RESTORE_REVOCATIONS;
    const localRevoked = await delivery.stat("current.json") ? (await localDelivery(delivery).delivery.current()).revoked : undefined;
    if (localRevoked === undefined && !currentWithdrawals) throw new Error("Supply the current trusted withdrawal list when restoring to a new environment");
    const supplied: unknown = currentWithdrawals ? JSON.parse(await readFile(currentWithdrawals, "utf8")) : [];
    if (!Array.isArray(supplied) || supplied.some(id => typeof id !== "string" || !/^[a-z][a-z0-9_-]{1,79}$/.test(id))) {
      throw new Error("Invalid current withdrawal list");
    }
    const revoked = [...new Set([...(localRevoked ?? []), ...supplied])];
    const generation = command === "restore-drive" ? await findDriveBackup(source, expected) : resolve(source);
    console.log(JSON.stringify(await restoreBackup(generation, resolve(target), expected, revoked)));
  } else if (command === "adopt-ledger" && source && expected === undefined && !target) {
    const restored = new LocalStore(resolve(source));
    await json(restored, "restored.json", 8192);
    for (const [key, destination] of [["control/collection-last-run", ledger], [eurostatControl, eurostatLedger]] as const) {
      const body = await restored.read(key);
      if (!body && key === eurostatControl) continue;
      const last = await readBounded(body, 32);
      const old = await readFile(destination, "utf8").catch(error => { if (error.code === "ENOENT") return "0"; throw error; });
      if (!validLedger(last) || Number(last) <= 0 || !validLedger(old)) throw new Error("Invalid collection ledger");
      const next = new URL(destination.href + ".tmp");
      await writeFile(next, String(Math.max(Number(last), Number(old))), { mode: 0o600, flag: "wx" });
      await rename(next, destination);
    }
  } else throw new Error("Use export TARGET, export-drive DRIVE_FOLDER, restore SOURCE TARGET MANIFEST_SHA256, restore-drive DRIVE_FOLDER TARGET MANIFEST_SHA256, or adopt-ledger RESTORED_DIR");
});
