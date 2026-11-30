import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright-core";
import { localWorker } from "../../scripts/worker-dev.ts";

const worker = localWorker();
try {
  const base = await worker.ready;
  const browser = await chromium.launch({ executablePath: process.env.ATLAS_CHROMIUM ?? "/usr/bin/chromium", headless: true });
  try {
    const page = await browser.newPage({ acceptDownloads: true });
    await page.goto(base.href);
    await page.getByLabel("キーワード").fill("Eurostat");
    await page.getByRole("button", { name: "検索", exact: true }).click();
    await page.getByRole("button").filter({ hasText: "NRG_IND_REN" }).click();
    for (const label of ["Germany (DEU)", "France (FRA)", "Italy (ITA)"]) await page.getByLabel(label).check();
    await page.getByLabel("開始年").fill("2021");
    await page.getByLabel("終了年").fill("2023");
    const [reply] = await Promise.all([page.waitForResponse(response => response.url().endsWith("/v1/query") && response.request().method() === "POST"),
      page.getByRole("button", { name: "データを取得" }).click()]);
    assert.equal(reply.status(), 200);
    const result = await reply.json();
    assert.equal(result.source_terms.id, "eurostat-reuse");
    assert.deepEqual(result.rows[0], ["DEU", 2021, 19.302]);
    assert.equal(result.rows.length, 9);
    await page.getByText(/9 行 · 単位/).waitFor();
    for (const format of ["CSV", "JSON"]) {
      const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: format, exact: true }).click()]);
      const bytes = await readFile((await download.path())!);
      if (format === "JSON") assert.deepEqual(JSON.parse(bytes.toString()), result);
      else {
        assert.deepEqual([...bytes.subarray(0, 3)], [239, 187, 191]);
        assert.ok(bytes.toString().includes('"DEU",2021,19.302'));
        assert.ok(bytes.toString().includes("Eurostat"));
      }
    }
    console.log("Eurostat: 9 independently compared rows through search, REST and CSV/JSON in Chromium");
  } finally { await browser.close(); }
} finally { await worker.dispose(); }
