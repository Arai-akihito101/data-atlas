import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import policy from "../registry/policy/collection-v05.json" with { type: "json" };
import { connectDrive } from "./drive-oauth-preflight.ts";

const maxBackup = 32 * 1024 * 1024;
const budget = 100_000_000_000;
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const { ATLAS_DRIVE_BACKUP_ID: prior, ATLAS_DRIVE_ZIP_SHA256: expectedZip, ATLAS_DRIVE_MANIFEST_SHA256: manifest,
  ATLAS_REVOKED_JSON: revoked, ATLAS_ACTIONS_SINGLE_WRITER: singleWriter } = process.env;
if (!prior || !/^[A-Za-z0-9_-]{10,128}$/.test(prior) || !expectedZip || !/^[a-f0-9]{64}$/.test(expectedZip) ||
    !manifest || !/^[a-f0-9]{64}$/.test(manifest) || !revoked || singleWriter !== "confirmed") {
  throw new Error("Configure trusted predecessor, withdrawals, and single-writer confirmation in the protected environment");
}
const { headers, folderId } = await connectDrive();
const request = async (pathname: string, query: Record<string, string> = {}, init: RequestInit = {}) => {
  const url = new URL("https://www.googleapis.com/" + pathname);
  url.search = new URLSearchParams(query).toString();
  const response = await fetch(url, { ...init, headers: { ...headers, ...init.headers }, signal: AbortSignal.timeout(120000), redirect: "error" });
  if (!response.ok) throw new Error("Drive handoff request failed with status " + response.status);
  return response;
};
const read = async (id: string) => {
  const metadata = await (await request("drive/v3/files/" + id, { fields: "parents,size,shared,trashed" })).json();
  const length = Number(metadata.size);
  if (!metadata.parents?.includes(folderId) || metadata.shared || metadata.trashed || !Number.isSafeInteger(length) || length < 1 || length > maxBackup) {
    throw new Error("Backup must be a private, bounded file in the dedicated folder");
  }
  const response = await request("drive/v3/files/" + id, { alt: "media" });
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body!) {
    size += chunk.byteLength;
    if (size > length) throw new Error("Drive payload exceeds declared length");
    chunks.push(chunk);
  }
  if (size !== length) throw new Error("Incomplete Drive backup");
  return Buffer.concat(chunks);
};
const upload = async (name: string, mime: string, bytes: Uint8Array, appProperties: Record<string, string>) => {
  const boundary = "atlas-" + hash(bytes);
  const start = Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({
    name, parents: [folderId], appProperties
  })}\r\n--${boundary}\r\nContent-Type: ${mime}\r\n\r\n`);
  const upload = await request("upload/drive/v3/files", { uploadType: "multipart", fields: "id" }, {
    method: "POST", headers: { "content-type": "multipart/related; boundary=" + boundary },
    body: Buffer.concat([start, bytes, Buffer.from(`\r\n--${boundary}--\r\n`)])
  });
  return (await upload.json()).id as string;
};
const work = await mkdtemp(join(tmpdir(), "atlas-drive-actions-"));
const run = (args: string[], env = process.env) => {
  const result = spawnSync(process.execPath, args, { env, stdio: "inherit" });
  if (result.status !== 0) throw new Error("DATA ATLAS subprocess stopped");
};
try {
  let used = 0;
  const verified = new Map<string, string>();
  let pageToken = "";
  do {
    const page = await (await request("drive/v3/files", {
      q: `'${folderId}' in parents and trashed = false`, fields: "nextPageToken,files(id,size,mimeType,appProperties)", pageSize: "100", pageToken
    })).json();
    for (const file of page.files ?? []) {
      if (file.mimeType === "application/vnd.google-apps.folder") throw new Error("Use an app-owned flat backup folder for Actions");
      if (file.appProperties?.atlas_verified_candidate === "verified") verified.set(file.id, file.appProperties.atlas_backup_parent);
      if (file.appProperties?.atlas_predecessor === manifest) throw new Error("This predecessor already has a collection attempt");
      const size = Number(file.size ?? 0);
      if (!Number.isSafeInteger(size) || size < 0) throw new Error("Unknown Drive usage");
      used += size;
    }
    pageToken = page.nextPageToken ?? "";
  } while (pageToken && used < budget);
  if (used + maxBackup + 1024 > budget) throw new Error("Drive backup budget exhausted");
  if (verified.size && (!verified.has(prior) || [...verified.values()].includes(prior))) throw new Error("Use the current verified Actions backup");
  const bytes = await read(prior);
  if (hash(bytes) !== expectedZip) throw new Error("Predecessor ZIP hash mismatch");
  const input = join(work, "input.zip");
  await writeFile(input, bytes, { mode: 0o600 });
  const revocations = join(work, "revocations.json");
  await writeFile(revocations, revoked, { mode: 0o600 });
  const unpack = spawnSync("python3", ["scripts/unpack-drive-bundle.py", input, work], { stdio: "inherit" });
  if (unpack.status !== 0) throw new Error("Untrusted backup ZIP structure");
  const restored = join(work, "restored");
  const env: NodeJS.ProcessEnv = { ...process.env, ATLAS_RESTORE_REVOCATIONS: revocations,
    ATLAS_DELIVERY_DIR: join(restored, "delivery"), ATLAS_ARCHIVE_DIR: join(restored, "archive") };
  for (const key of Object.keys(env)) if (key.startsWith("ATLAS_DRIVE_") || key === "ATLAS_REVOKED_JSON") delete env[key];
  run(["scripts/backup.ts", "restore", join(work, "bundle"), restored, manifest], env);
  run(["scripts/backup.ts", "adopt-ledger", restored], env);
  const previousApi = Number(await readFile(join(restored, "control/collection-last-run"), "utf8"));
  const previousBulk = await readFile(join(restored, "archive/control/wdi-bulk-state.json"), "utf8").then(JSON.parse).catch(error => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  const config = policy.wdi_csv;
  const interval = previousBulk?.status === "staged" || previousBulk?.status === "unchanged" ? config.min_interval_ms : config.fallback_backoff_ms;
  if (Date.now() < Math.max(previousApi + config.inherited_min_interval_ms,
    previousBulk ? previousBulk.attempt_ms + interval : 0, previousBulk?.retry_not_before_ms ?? 0)) {
    throw new Error("WDI waiting interval has not elapsed");
  }
  const receipt = Buffer.from(JSON.stringify({ started_at: new Date().toISOString(), predecessor: manifest }));
  const marker = await upload("collection-attempt-" + manifest.slice(0, 16) + ".json", "application/json", receipt, { atlas_predecessor: manifest });
  if (hash(await read(marker)) !== hash(receipt)) throw new Error("Could not verify predecessor lease readback");
  const candidate = join(work, "candidate.json");
  const attempt = spawnSync(process.execPath, ["scripts/collect-wdi-bulk.ts", candidate, ...process.argv.slice(2)], { env, stdio: "inherit" });
  const out = join(work, "out");
  await mkdir(out, { mode: 0o700 });
  run(["scripts/backup.ts", "export", join(out, "bundle")], env);
  const output = join(work, "backup.zip");
  const zip = spawnSync("zip", ["-q", "-r", output, "bundle"], { cwd: out, stdio: "inherit" });
  if (zip.status !== 0) throw new Error("Failed to package backup");
  const packaged = await readFile(output);
  if (packaged.byteLength > maxBackup) throw new Error("Backup exceeds Actions transfer allowance");
  const target = await upload("data-atlas-" + hash(packaged).slice(0, 20) + ".zip", "application/zip", packaged, { atlas_verified_candidate: "pending", atlas_backup_parent: prior });
  if (hash(await read(target)) !== hash(packaged)) throw new Error("Drive backup readback mismatch");
  await request("drive/v3/files/" + target, {}, { method: "PATCH", headers: { "content-type": "application/json" },
    body: JSON.stringify({ appProperties: { atlas_verified_candidate: "verified" } }) });
  console.log("Private Drive backup saved and readback verified");
  process.exitCode = attempt.status === 0 ? 0 : 1;
} finally {
  await rm(work, { recursive: true, force: true });
}
