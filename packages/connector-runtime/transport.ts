import { lookup } from "node:dns";
import { Resolver } from "node:dns/promises";
import { request } from "node:https";
import { BlockList } from "node:net";
import { fetch as proxyFetch, ProxyAgent } from "undici";
import { AtlasError } from "../core/errors.ts";

const origin = "https://api.worldbank.org";
const blocked = new BlockList();
for (const [address, prefix] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 3]] as const) {
  blocked.addSubnet(address, prefix);
}
export function assertTarget(url: URL) {
  if (url.origin !== origin || url.username || url.password || url.hash ||
      !/^\/v2\/country\/[A-Z]{3}(;[A-Z]{3})*\/indicator\/[A-Z0-9]+(\.[A-Z0-9]+)+$/.test(url.pathname)) {
    throw new AtlasError("INVALID_PARAMETER", "Upstream target is outside the allowlist");
  }
}
export function isPublicAddress(address: string) {
  return /^\d+\.\d+\.\d+\.\d+$/.test(address) && !blocked.check(address);
}
export interface TransportOptions { timeout_ms: number; max_response_bytes: number }
export interface UpstreamResponse { status: number; body: Buffer; retryAfter?: string }
export type Transport = (url: URL, options: TransportOptions) => Promise<UpstreamResponse>;

function direct(assertAllowed: (url: URL) => void): Transport { return (url, options) => {
  assertAllowed(url);
  return new Promise((resolve, reject) => {
    const outgoing = request(url, {
      family: 4, agent: false, method: "GET",
      signal: AbortSignal.timeout(options.timeout_ms),
      headers: { accept: "application/json", "accept-encoding": "identity" },
      lookup(hostname, _options, callback) {
        lookup(hostname, { family: 4 }, (error, address, family) => {
          if (error) return callback(error, address, family);
          if (!isPublicAddress(address)) return callback(new Error("Forbidden DNS resolution"), address, family);
          callback(null, address, family);
        });
      }
    }, response => {
      response.on("error", reject);
      const status = response.statusCode ?? 502;
      const retryAfter = response.headers["retry-after"];
      if (status !== 200) {
        response.destroy();
        resolve({ status, body: Buffer.alloc(0), retryAfter });
        return;
      }
      let size = 0;
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > options.max_response_bytes) {
          reject(new AtlasError("RESPONSE_TOO_LARGE", "Upstream response exceeds the byte limit"));
          response.destroy();
          return;
        }
        chunks.push(chunk);
      });
      response.on("end", () => resolve({ status, body: Buffer.concat(chunks), retryAfter }));
    });
    outgoing.on("error", reject);
    outgoing.end();
  });
}; }

export const requestWorldBank = direct(assertTarget);

// For environments whose approved outbound proxy performs DNS and TLS enforcement.
// Direct mode pins the checked address to the socket instead.
async function requestViaTrustedProxy(url: URL, options: TransportOptions, dispatcher: ProxyAgent, assertAllowed: (url: URL) => void): Promise<UpstreamResponse> {
  assertAllowed(url);
  const timeout = AbortSignal.timeout(options.timeout_ms);
  const resolver = new Resolver({ timeout: options.timeout_ms, tries: 1 });
  const addresses = await resolver.resolve4(url.hostname);
  timeout.throwIfAborted();
  if (!addresses.length || addresses.some(address => !isPublicAddress(address))) throw new Error("Forbidden DNS resolution");
  const response = await proxyFetch(url, { dispatcher, redirect: "manual", signal: timeout, headers: { accept: "application/json" } });
  if (response.status !== 200 || !response.body) {
    await response.body?.cancel();
    return { status: response.status, body: Buffer.alloc(0), retryAfter: response.headers.get("retry-after") ?? undefined };
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > options.max_response_bytes) {
        await reader.cancel();
        throw new AtlasError("RESPONSE_TOO_LARGE", "Upstream response exceeds the byte limit");
      }
      chunks.push(chunk.value);
    }
  } finally {
    reader.releaseLock();
  }
  return { status: response.status, body: Buffer.concat(chunks) };
}

export function configuredTransport(assertAllowed = assertTarget): Transport {
  if (process.env.ATLAS_TRUST_HTTPS_PROXY !== "1") return direct(assertAllowed);
  const proxy = process.env.HTTPS_PROXY;
  if (!proxy) throw new Error("Trusted proxy mode requires HTTPS_PROXY");
  const dispatcher = new ProxyAgent(proxy);
  return (url, options) => requestViaTrustedProxy(url, options, dispatcher, assertAllowed);
}
