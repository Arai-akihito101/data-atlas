import { mkdtemp, rm, writeFile, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { afterEach, expect, test } from "vitest";
import { LocalStore } from "../../packages/storage/local.ts";
import { localDelivery } from "../../packages/delivery/local.ts";
import { releasedService } from "../../packages/delivery/service.ts";
import { validateRegistry } from "../../scripts/validate.ts";
import { exportBackup, restoreBackup } from "../../scripts/backup.ts";
import { update } from "../../scripts/update.ts";

const roots: string[] = [];
const id = "wdi-eg-elc-accs-zs";
afterEach(async () => Promise.all(roots.splice(0).map(root => rm(root, { force: true, recursive: true }))));

async function createFixture() {
  const root = await mkdtemp(join(tmpdir(), "atlas-backup-test-"));
  roots.push(root);
  const deliver = new LocalStore(join(root, "initial-delivery"));
  const archive = new LocalStore(join(root, "initial-archive"));
  const snapshot = structuredClone(validateRegistry().snapshots[id]);
  const raw = new TextEncoder().encode('{"fixture":"isolated raw response"}');
  const sha256 = createHash("sha256").update(raw).digest("hex");
  snapshot.provenance.pages = [{ url: snapshot.provenance.source_url, sha256 }];
  const regions = Object.keys(snapshot.entities);
  const allowed = (dataset: string) => dataset === id;
  await update(archive, deliver, "backup-fixture", [
    { id: "test-unit", dataset: id, region: regions, start: 2000, end: 2024 }
  ], async (_unit, save) => {
    await save(snapshot.provenance.source_url, sha256, raw);
    return snapshot;
  }, allowed, async () => []);
  await archive.write("runs/incomplete/state.json", new TextEncoder().encode('{"status":"in_progress"}'));
  await archive.write("runs/incomplete/other.txt", raw);
  return { root, deliver, archive, sha256 };
}

test("restores delivery, raw, normalized and run history without accessing source stores", async () => {
  const { root, deliver, archive, sha256 } = await createFixture();
  const backup = join(root, "portable"), target = join(root, "restored");
  const manifest = await exportBackup(backup, deliver, archive, "1796002669219");
  expect(manifest).toMatchObject({ archive_runs: 1, skipped_runs: 1 });
  await rm(deliver.root, { recursive: true });
  await rm(archive.root, { recursive: true });
  expect(await restoreBackup(backup, target, manifest.sha256)).toMatchObject({ archive_runs: 1 });
  const recovered = new LocalStore(join(target, "archive"));
  expect(await recovered.verify("runs/backup-fixture/test-unit/raw/" + sha256 + ".json", sha256)).toBe(true);
  expect(await recovered.stat("runs/backup-fixture/test-unit/normalized.csv.gz")).not.toBeNull();
  expect(await recovered.stat("runs/backup-fixture/state.json")).not.toBeNull();
  expect(await recovered.stat("runs/incomplete/state.json")).toBeNull();
  const service = await releasedService(localDelivery(new LocalStore(join(target, "delivery"))).delivery);
  const result = await service.query({ dataset_id: id, entities: ["JPN"], start_year: 2020, end_year: 2020 });
  expect(result.rows).toEqual([["JPN", 2020, 100]]);
});

test("rejects tampering, old withdrawal state and existing restore destination", async () => {
  const { root, deliver, archive, sha256 } = await createFixture();
  const backup = join(root, "portable"), target = join(root, "restored");
  const manifest = await exportBackup(backup, deliver, archive, "1796002669219");
  await expect(restoreBackup(backup, target, "0".repeat(64))).rejects.toThrow("manifest SHA-256 mismatch");
  await expect(restoreBackup(backup, target, manifest.sha256, [id])).rejects.toThrow("withdrawal");
  await expect(access(target)).rejects.toMatchObject({ code: "ENOENT" });
  await expect(restoreBackup(backup, root, manifest.sha256)).rejects.toMatchObject({ code: "EEXIST" });
  await writeFile(join(backup, "archive/runs/backup-fixture/test-unit/raw", sha256 + ".json"), "tampered");
  await expect(restoreBackup(backup, target, manifest.sha256)).rejects.toThrow();
  await expect(access(target)).rejects.toMatchObject({ code: "ENOENT" });
});
