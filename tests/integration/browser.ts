import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { chromium } from "playwright-core";
import { localWorker } from "../../scripts/worker-dev.ts";

import { join } from "node:path";
import { tmpdir } from "node:os";
import { LocalStore } from "../../packages/storage/local.ts";
import { validateRegistry } from "../../scripts/validate.ts";
import { activate, prepareSeries } from "../../scripts/release.ts";

const root = await mkdtemp(join(tmpdir(), "atlas-browser-"));
const store = new LocalStore(root);
const { snapshots } = validateRegistry();
const allowed = (id: string) => Object.hasOwn(snapshots, id);
const series = Object.fromEntries(await Promise.all(Object.entries(snapshots).map(async ([id, snapshot]) =>
  [id, await prepareSeries(store, snapshot)] as const)));
await activate(store, series, allowed);
const worker = localWorker({ deliveryDir: root });
try {
  const base = await worker.ready;
  const browser = await chromium.launch({ executablePath: process.env.ATLAS_CHROMIUM ?? "/usr/bin/chromium", headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(base.href);
    await page.getByRole("status").filter({ hasText: "API 稼働中" }).waitFor();
    await page.getByLabel("キーワード").fill("電力アクセス率");
    await page.getByRole("button", { name: "検索", exact: true }).click();
    await page.getByRole("button").filter({ hasText: "EG.ELC.ACCS.ZS" }).click();
    await page.getByRole("heading", { name: "電力アクセス率", exact: true }).waitFor();
    await page.getByLabel("Germany (DEU)").check();
    await page.getByLabel("開始年").fill("2020");
    await page.getByLabel("終了年").fill("2022");
    await page.getByRole("button", { name: "データを取得" }).click();
    await page.getByText(/6 行 · 単位/).waitFor();
    assert.equal(await page.locator("#rows tr").count(), 6);
    assert.match((await page.locator("#rows tr").first().textContent()) ?? "", /Germany.*2020.*100/);
    for (const format of ["CSV", "JSON"]) {
      const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: format, exact: true }).click()]);
      assert.equal(download.suggestedFilename(), `wdi-eg-elc-accs-zs.${format.toLowerCase()}`);
      const path = await download.path();
      assert.ok(path);
      const bytes = await readFile(path);
      if (format === "CSV") {
        assert.deepEqual([...bytes.subarray(0, 3)], [239, 187, 191]);
        for (const field of ["unit", "source_url", "retrieved_at", "license", "attribution"]) assert.ok(bytes.toString().includes(`"${field}"`));
        assert.ok(bytes.toString().includes('"JPN",2020,100\r\n'));
      } else {
        const result = JSON.parse(bytes.toString());
        assert.equal(result.rows.length, 6);
        assert.equal(result.unit, "percent_of_population");
        assert.ok(result.provenance.retrieved_at);
        assert.ok(result.license.attribution);
      }
    }
    const comparison = page.getByLabel("比較する指標（任意）");
    await comparison.locator('option[value="wdi-ne-exp-gnfs-cd"]').waitFor({ state: "attached" });
    await comparison.selectOption("wdi-ne-exp-gnfs-cd");
    const [joinedResponse] = await Promise.all([
      page.waitForResponse(reply => reply.url().endsWith("/v1/query") && reply.request().method() === "POST"),
      page.getByRole("button", { name: "データを取得" }).click()
    ]);
    const joined = await joinedResponse.json();
    assert.equal(joined.join, "inner");
    assert.equal(joined.rows.length, 6);
    assert.notEqual(joined.series[0].unit, joined.series[1].unit);
    await page.getByText(/6 行 · 列別の単位/).waitFor();
    const rendered = await page.locator("#rows tr").first().locator("td").allTextContents();
    assert.deepEqual(rendered.slice(1), joined.rows[0].slice(1).map(String));
    for (const format of ["CSV", "JSON"]) {
      const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: format, exact: true }).click()]);
      const bytes = await readFile((await download.path())!);
      if (format === "JSON") assert.deepEqual(JSON.parse(bytes.toString()), joined);
      else for (const item of joined.series) {
        assert.ok(bytes.toString().includes(item.unit));
        assert.ok(bytes.toString().includes(item.provenance.source_url));
      }
    }
    await page.setViewportSize({ width: 390, height: 850 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    await page.getByLabel("キーワード").fill("population total");
    await page.getByRole("button", { name: "検索", exact: true }).click();
    await page.getByRole("button").filter({ hasText: "SP.POP.TOTL" }).click();
    await page.getByText("この指標は利用条件の確認中のため、観測値を提供していません。").waitFor();
    assert.equal(await page.getByRole("button", { name: "データを取得" }).isVisible(), false);
    await activate(store, series, allowed, ["wdi-eg-elc-accs-zs"]);
    await page.getByLabel("キーワード").fill("電力アクセス率");
    await page.getByRole("button", { name: "検索", exact: true }).click();
    await page.getByRole("button").filter({ hasText: "EG.ELC.ACCS.ZS" }).click();
    await page.getByText("この指標は利用条件の確認中のため、観測値を提供していません。").waitFor();
    assert.equal(await page.getByRole("button", { name: "データを取得" }).isVisible(), false);
    assert.deepEqual(errors, []);
    console.log("Chromium: search, region/year selection, table, single and joined file downloads, narrowed viewport and license denial passed");
  } finally {
    await browser.close();
  }
} finally {
  await worker.dispose();
  await rm(root, { recursive: true, force: true });
}
