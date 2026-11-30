import { expect, test } from "vitest";
import { createHttp } from "../../apps/api/http.ts";
import { catalog } from "../fixtures/verified-catalog.ts";

test("100-row snapshot fits the static response envelope", async () => {
  const handler = createHttp(catalog);
  const input = { dataset_id: "wdi-ne-exp-gnfs-cd", entities: ["USA", "BRA", "DEU", "JPN"], start_year: 2000, end_year: 2024 };
  const start = performance.now();
  const reply = await handler(new Request("https://local.test/v1/query", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input)
  }), { consume: async () => true });
  const raw = await reply.text();
  console.info(`100 rows: ${new TextEncoder().encode(raw).length} bytes in ${(performance.now() - start).toFixed(1)} ms in the Node harness`);
  expect(JSON.parse(raw).rows).toHaveLength(100);
  expect(new TextEncoder().encode(raw).length).toBeLessThan(16384);
});
