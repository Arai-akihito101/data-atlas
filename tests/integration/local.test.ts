import { afterAll, beforeAll, expect, test } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { localWorker } from "../../scripts/worker-dev.ts";

const dataset = "wdi-eg-elc-accs-zs";
const input = { dataset_id: dataset, entities: ["USA", "JPN"], start_year: 2020, end_year: 2022 };
const worker = localWorker();
const client = new Client({ name: "atlas-acceptance", version: "1.0.0" });
const transport = new StdioClientTransport({ command: process.execPath, args: ["apps/mcp/server.ts"], stderr: "pipe" });
let base: URL;
beforeAll(async () => {
  base = await worker.ready;
  await client.connect(transport);
}, 15000);
afterAll(async () => {
  await Promise.all([client.close(), worker.dispose()]);
});
const http = (path: string, init?: RequestInit) => fetch(new URL(path, base), init);
test("Worker serves static assets, status and OpenAPI", async () => {
  for (const path of ["/", "/style.css", "/app.js", "/openapi.json", "/v1/status"]) expect((await http(path)).status).toBe(200);
  expect(await (await http("/v1/status")).json()).toEqual({ status: "ok", mode: "snapshot", datasets: 28, queryable: expect.any(Number) });
  expect(await (await http("/")).text()).toContain("公開データを探索する");
});
test("Worker API and MCP query return identical results", async () => {
  const reply = await http("/v1/query", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input) });
  expect(reply.status).toBe(200);
  const viaRest = await reply.json();
  const viaMcp = await client.callTool({ name: "fetch_data", arguments: input });
  expect(viaMcp.structuredContent).toEqual(viaRest);
  expect(viaRest.rows).toHaveLength(6);
  expect(viaRest.rows[0]).toEqual(["JPN", 2020, 100]);
});
test("MCP lists required tools and returns search, detail and coded error", async () => {
  const { tools } = await client.listTools();
  expect(tools.map(tool => tool.name)).toEqual(["search_datasets", "describe_dataset", "fetch_data"]);
  expect((await client.callTool({ name: "search_datasets", arguments: { q: "電力アクセス率" } })).structuredContent).toMatchObject({ total: 2 });
  expect((await client.callTool({ name: "describe_dataset", arguments: { dataset_id: dataset } })).structuredContent).toMatchObject({ level: 4 });
  expect(await client.callTool({ name: "fetch_data", arguments: { ...input, dataset_id: "wdi-sp-pop-totl" } })).toMatchObject({
    isError: true, structuredContent: { error: { code: "LICENSE_RESTRICTED" } }
  });
});
test("Worker denies API access without a budget binding", async () => {
  const closed = localWorker({ local: false });
  try {
    const response = await fetch(new URL("/v1/search", await closed.ready));
    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({ error: { code: "BUDGET_EXHAUSTED" } });
  } finally {
    await closed.dispose();
  }
});
