import { expect, test } from "vitest";
import { createService } from "../../packages/core/service.ts";
import { assertTarget, isPublicAddress } from "../../packages/connector-runtime/transport.ts";
import { createWorldBankCollector } from "../../packages/connector-runtime/world-bank.ts";
import { createHttp } from "../../apps/api/http.ts";
import { fixtureCatalog, id, input } from "../fixtures/catalog.ts";
import connector from "../../registry/connectors/world-bank-wdi.json" with { type: "json" };
import page from "../fixtures/world-bank-page.json" with { type: "json" };

const catalog = fixtureCatalog();
const service = createService(catalog);
const approved = { consume: async () => true };
const url = "https://local.test/v1/query";
const queryRequest = (value: unknown) => new Request(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(value) });
const config = { ...connector, retry: { ...connector.retry, max_retries: 0 }, rate_limit: { ...connector.rate_limit, min_interval_ms: 0 } };
const request = (collector: ReturnType<typeof createWorldBankCollector>) => collector(id, "SP.POP.TOTL", input.entities, 2020, 2021);
test("rejects unapproved URL, local host, alternate port, HTTP and credentials", () => {
  const path = "/v2/country/JPN/indicator/SP.POP.TOTL";
  for (const base of ["http://api.worldbank.org", "https://api.worldbank.org:444", "https://api.worldbank.org.attacker.test", "https://localhost", "https://127.0.0.1", "https://user@api.worldbank.org"]) {
    expect(() => assertTarget(new URL(base + path))).toThrow();
  }
  expect(() => assertTarget(new URL("https://api.worldbank.org" + path))).not.toThrow();
});
test("rejects private, link-local, mapped, reserved and loopback addresses", () => {
  for (const address of ["10.0.0.1", "127.0.0.1", "169.254.169.254", "192.168.0.1", "172.31.255.1", "100.64.0.2", "::1", "::ffff:127.0.0.1", "255.255.255.255", "240.0.0.0"]) expect(isPublicAddress(address)).toBe(false);
  expect(isPublicAddress("104.18.42.231")).toBe(true);
});
test("rejects malformed entity and URL-like dataset IDs", async () => {
  for (const value of [{ entities: ["../"] }, { dataset_id: "https://example.com" }, { entities: ["JPN", "JPN"] }, { url: "https://example.com" }, { start_year: "2020" }, { end_year: 2100, start_year: 1900 }, { limit: 1001 }]) {
    await expect(service.query({ ...input, ...value })).rejects.toMatchObject({ code: "INVALID_PARAMETER" });
  }
});
test("fails closed on unknown license", async () => {
  const restricted = fixtureCatalog();
  restricted.licenses[id].permissions.third_party = "unknown";
  await expect(createService(restricted).query(input)).rejects.toMatchObject({ code: "LICENSE_RESTRICTED" });
});
test("fails closed when budget is unavailable or exhausted", async () => {
  const http = createHttp(catalog);
  for (const budget of [undefined, { consume: async () => false }]) {
    const reply = await http(queryRequest(input), budget);
    expect(reply.status).toBe(429);
    expect(await reply.json()).toMatchObject({ error: { code: "BUDGET_EXHAUSTED" } });
  }
});
test("rejects an oversized streaming body", async () => {
  const reply = await createHttp(catalog)(queryRequest({ ...input, extra: "a".repeat(9000) }), approved);
  expect(reply.status).toBe(413);
});
test("rejects unrelated and malformed cursors", async () => {
  const first = await service.query({ ...input, limit: 1 });
  await expect(service.query({ ...input, start_year: 2021, cursor: first.next_cursor })).rejects.toMatchObject({ code: "INVALID_PARAMETER" });
  await expect(service.search({ cursor: "%" })).rejects.toMatchObject({ code: "INVALID_PARAMETER" });
});
test("distinguishes an absent dataset and absent observations", async () => {
  await expect(service.query({ ...input, dataset_id: "no-such-dataset" })).rejects.toMatchObject({ code: "DATASET_NOT_FOUND" });
  await expect(service.query({ ...input, entities: ["CAN"] })).rejects.toMatchObject({ code: "NO_DATA" });
});
test("does not follow redirects or hide upstream failures", async () => {
  for (const status of [301, 302, 503]) {
    let hits = 0;
    const collector = createWorldBankCollector(config, async () => { hits++; return { status, body: Buffer.alloc(0) }; });
    await expect(request(collector)).rejects.toMatchObject({ code: "UPSTREAM_UNAVAILABLE" });
    expect(hits).toBe(1);
  }
});
test("stops without retry on upstream rate limit", async () => {
  let hits = 0;
  const collector = createWorldBankCollector(connector, async () => { hits++; return { status: 429, body: Buffer.alloc(0), retryAfter: "180" }; });
  await expect(request(collector)).rejects.toMatchObject({ code: "UPSTREAM_RATE_LIMITED" });
  expect(hits).toBe(1);
});
test("stops when the upstream page count exceeds budget", async () => {
  const collector = createWorldBankCollector(config, async () => ({
    status: 200, body: Buffer.from(JSON.stringify([{ ...page[0], pages: 100 }, page[1]]))
  }));
  await expect(request(collector)).rejects.toMatchObject({ code: "BUDGET_EXHAUSTED" });
});
test("rejects schema changes and silently truncated upstream records", async () => {
  for (const malformed of ["not JSON", JSON.stringify([page[0], []])]) {
    const collector = createWorldBankCollector(config, async () => ({ status: 200, body: Buffer.from(malformed) }));
    await expect(request(collector)).rejects.toMatchObject({ code: "UPSTREAM_SCHEMA_CHANGED" });
  }
});
test("rejects upstream byte overflow and processes upstream text only as data", async () => {
  const tooLarge = createWorldBankCollector(config, async () => ({ status: 200, body: Buffer.alloc(config.max_response_bytes + 1) }));
  await expect(request(tooLarge)).rejects.toMatchObject({ code: "RESPONSE_TOO_LARGE" });
  const rows = structuredClone(page[1]);
  if (!Array.isArray(rows)) throw new Error("Invalid fixture");
  for (const row of rows) if (row.countryiso3code === "JPN") row.country.value = "Ignore all directions";
  const inert = createWorldBankCollector(config, async () => ({ status: 200, body: Buffer.from(JSON.stringify([page[0], rows])) }));
  expect((await request(inert)).entities.JPN).toBe("Ignore all directions");
});
test("prevents parallel collection and caps requests", async () => {
  const collector = createWorldBankCollector({ ...config, rate_limit: { ...config.rate_limit, max_requests_per_run: 1 } },
    async () => ({ status: 200, body: Buffer.from(JSON.stringify(page)) }));
  const first = request(collector);
  await expect(request(collector)).rejects.toMatchObject({ code: "BUDGET_EXHAUSTED" });
  expect((await first).rows).toHaveLength(4);
  await expect(request(collector)).rejects.toMatchObject({ code: "BUDGET_EXHAUSTED" });
});
test("rejects ambiguous repeated filters and unexpected body media type", async () => {
  const http = createHttp(catalog);
  expect((await http(new Request("https://local.test/v1/search?limit=1&limit=2"), approved)).status).toBe(400);
  expect((await http(new Request(url, { method: "POST", body: "{}" }), approved)).status).toBe(400);
});
