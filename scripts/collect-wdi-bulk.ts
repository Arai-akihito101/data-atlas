import { createHash } from "node:crypto";
import { request } from "node:https";
import { lookup } from "node:dns";
import { readFile, mkdtemp, mkdir, rm, open, writeFile, rename, lstat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { isPublicAddress } from "../packages/connector-runtime/transport.ts";
import { withCollectionLock } from "./live-lock.ts";
import { LocalStore } from "../packages/storage/local.ts";
import { localDelivery } from "../packages/delivery/local.ts";
import { validateBulkCandidate } from "./wdi-bulk-candidate.ts";
import { catalog } from "../packages/core/catalog.ts";
import policy from "../registry/policy/collection-v05.json" with { type: "json" };

const config = policy.wdi_csv;
type Validators = { etag?: string; last_modified?: string; scope?: string };
type RecordState = Validators & { attempt_ms: number; retry_not_before_ms?: number; status: string; sha256?: string; bytes?: number; retrieved_at?: string; origin?: string; candidate_sha256?: string; api_retry_not_before_ms?: number; failure_code?: string };
const validTime = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value > 0;
const ledger = new URL("../.atlas-collection-last-run", import.meta.url);

async function fetchZip(destination: string, validators: Validators, timeout: number) {
  const headers: Record<string, string> = { accept: "application/zip", "accept-encoding": "identity" };
  if (validators.etag) headers["if-none-match"] = validators.etag;
  if (validators.last_modified) headers["if-modified-since"] = validators.last_modified;
  const response = await new Promise<import("node:http").IncomingMessage>((resolve, reject) => {
    const outgoing = request(config.url, {
      headers, family: 4, agent: false, rejectUnauthorized: true,
      signal: AbortSignal.timeout(timeout),
      lookup(host, _options, callback) {
        lookup(host, { family: 4 }, (error, address, family) => {
          if (error) return callback(error, address, family);
          if (!isPublicAddress(address)) return callback(new Error("Forbidden bulk DNS resolution"), address, family);
          callback(null, address, family);
        });
      }
    }, resolve);
    outgoing.on("error", reject);
    outgoing.end();
  });
  const status = response.statusCode;
  const retryAfter = response.headers["retry-after"];
  if (status !== 200) {
    response.destroy();
    return { status, retryAfter };
  }
  const encoding = response.headers["content-encoding"];
  const length = response.headers["content-length"];
  if ((encoding && encoding !== "identity") || (length && (!/^\d+$/.test(length) || Number(length) > config.max_zip_bytes))) {
    response.destroy();
    throw new Error("Unexpected bulk response representation");
  }
  const file = await open(destination, "wx", 0o600);
  const hash = createHash("sha256");
  let bytes = 0;
  try {
    for await (const chunk of response as AsyncIterable<Buffer>) {
      bytes += chunk.length;
      if (bytes > config.max_zip_bytes) throw new Error("Bulk download exceeds byte budget");
      hash.update(chunk);
      for (let offset = 0; offset < chunk.length;) offset += (await file.write(chunk, offset)).bytesWritten;
    }
    if (!response.complete || bytes === 0 || (length && bytes !== Number(length))) throw new Error("Incomplete bulk response");
    return { status, retryAfter, bytes, sha256: hash.digest("hex"), etag: response.headers.etag, last_modified: response.headers["last-modified"] };
  } finally {
    response.destroy();
    await file.close();
  }
}

await withCollectionLock(async () => {
  const [outputArg, ...scope] = process.argv.slice(2);
  if (!outputArg || !process.env.ATLAS_DELIVERY_DIR || !process.env.ATLAS_ARCHIVE_DIR || scope.length === 0 ||
      scope.some(arg => /^--(?:output|withdrawals|scope-only)/.test(arg))) {
    throw new Error("Use collect-wdi-bulk OUTPUT --code CODE --country ISO3 --start YEAR --end YEAR with the active delivery configured");
  }
  if (process.env.ATLAS_TRUST_HTTPS_PROXY === "1") {
    throw new Error("Bulk streaming is only configured for direct, policy-permitted egress");
  }
  const statePath = resolve(process.env.ATLAS_ARCHIVE_DIR, "control/wdi-bulk-state.json");
  const apiLast = Number(await readFile(ledger, "utf8"));
  const old: RecordState | null = await readFile(statePath, "utf8").then(JSON.parse).catch(error => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (!validTime(apiLast) || (old && (!validTime(old.attempt_ms) ||
      (old.retry_not_before_ms !== undefined && !validTime(old.retry_not_before_ms))))) throw new Error("Invalid inherited collection ledger");
  const now = Date.now();
  const lastInterval = old?.status === "staged" || old?.status === "unchanged" ? config.min_interval_ms : config.fallback_backoff_ms;
  if (now < Math.max(apiLast + config.inherited_min_interval_ms, old ? old.attempt_ms + lastInterval : 0,
    old?.retry_not_before_ms ?? 0)) throw new Error("WDI collection interval has not elapsed");
  const deadline = now + config.timeout_ms;
  const remaining = () => {
    const ms = deadline - Date.now();
    if (ms <= 0) throw new Error("WDI bulk execution deadline exceeded");
    return ms;
  };
  const out = resolve(outputArg);
  if (out === statePath) throw new Error("Output and state must differ");
  const { revoked } = await localDelivery().delivery.current();
  const scopeHash = createHash("sha256").update(JSON.stringify([scope, revoked]));
  for (const name of ["datasets/world-bank.json", "licenses/world-bank.json", "sources/world-bank.json"]) {
    scopeHash.update(await readFile(new URL("../registry/" + name, import.meta.url)));
  }
  const scopeId = scopeHash.digest("hex");
  const allowed = new Set(catalog.datasets.filter(item => item.capabilities.licensed).map(item => item.id));
  const save = async (state: RecordState) => {
    const tempState = statePath + ".tmp";
    await writeFile(tempState, JSON.stringify({ api_retry_not_before_ms: old?.api_retry_not_before_ms, ...state }) + "\n", { flag: "wx", mode: 0o600 });
    await rename(tempState, statePath);
  };
  const archive = new LocalStore(process.env.ATLAS_ARCHIVE_DIR);
  const available = old?.candidate_sha256 && /^[a-f0-9]{64}$/.test(old.candidate_sha256) &&
    await archive.verify(`bulk/wdi/${old.candidate_sha256}.json`, old.candidate_sha256);
  const retained = available ? old : undefined;
  const prior = retained?.scope === scopeId ? retained : undefined;
  const existingOutput = await lstat(out).catch(error => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  if (existingOutput) throw new Error("Use a new private candidate output path");
  const temp = await mkdtemp(join(tmpdir(), "atlas-wdi-bulk-"));
  try {
    const withdrawals = join(temp, "withdrawals.json");
    const zip = join(temp, "source.zip");
    await writeFile(withdrawals, JSON.stringify(revoked), { mode: 0o600 });
    const parser = new URL("./import-wdi-zip.py", import.meta.url);
    const execute = (path: string, digest: string, output: string, extra: string[] = []) =>
      spawnSync("python3", [fileURLToPath(parser), path, digest, ...scope, "--withdrawals", withdrawals, "--output", output, ...extra], {
        stdio: "inherit", timeout: remaining()
      });
    // Validate scope before spending a source request or recording a live attempt.
    const preflight = execute(zip, "0".repeat(64), out, ["--scope-only"]);
    if (preflight.status !== 0) throw new Error("Invalid WDI bulk scope");
    await mkdir(dirname(statePath), { recursive: true, mode: 0o700 });
    await save({ ...retained, attempt_ms: now, status: "in_progress" });
    try {
      const result = await fetchZip(zip, prior ?? {}, remaining());
      if (result.status === 304) {
        if (!prior?.sha256 || !prior.candidate_sha256 ||
            !await archive.verify(`bulk/wdi/${prior.candidate_sha256}.json`, prior.candidate_sha256)) {
          throw new Error("304 has no recoverable matching candidate");
        }
        await save({ ...prior, attempt_ms: now, status: "unchanged" });
        console.log("WDI ZIP unchanged; no new candidate written");
        return;
      }
      if (result.status !== 200 || !result.sha256) {
        const header = result.retryAfter;
        const delay = header && /^\d{1,9}$/.test(header) ? now + Number(header) * 1000 : Date.parse(header ?? "");
        await save({ ...retained, attempt_ms: now, status: "upstream_rejected", retry_not_before_ms: Math.max(now + config.fallback_backoff_ms, Number.isFinite(delay) ? delay : 0) });
        process.exitCode = 1;
        console.error("Bulk source stopped with HTTP status", result.status);
        return;
      }
      const parsed = execute(zip, result.sha256, out);
      if (parsed.status !== 0) throw new Error("WDI ZIP parsing failed");
      const candidate = await readFile(out);
      if (candidate.byteLength > 32 * 1024 * 1024) throw new Error("Bulk candidate exceeds archive limit");
      validateBulkCandidate(JSON.parse(candidate.toString("utf8")), allowed, revoked);
      const candidateHash = createHash("sha256").update(candidate).digest("hex");
      await archive.write(`bulk/wdi/${candidateHash}.json`, candidate);
      const received = { attempt_ms: now, status: "staged", scope: scopeId, sha256: result.sha256,
        bytes: result.bytes, etag: result.etag, last_modified: result.last_modified,
        origin: config.url, retrieved_at: new Date().toISOString(),
        candidate_sha256: candidateHash };
      await save(received);
      console.log(JSON.stringify({ ...received, full_archive_retained: false }));
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code;
      const failure_code = code && ["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ETIMEDOUT", "ECONNRESET"].includes(code) ? code : "UNCLASSIFIED";
      await save({ ...retained, attempt_ms: now, status: "failed", failure_code });
      throw error;
    }
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
