import { describe, expect, test } from "vitest";
import { createService } from "../../packages/core/service.ts";
import { csvExport } from "../../apps/web/export.ts";
import { fixtureCatalog, id, input } from "../fixtures/catalog.ts";

const service = createService(fixtureCatalog());
describe("Basic retrieval", () => {
  test("returns original numeric values with no rounding", async () => {
    expect((await service.query(input)).rows[2]).toEqual(["JPN", 2020, 126261000]);
  });
  test("retains numeric zero", async () => {
    expect((await service.query(input)).rows[1][2]).toBe(0);
  });
  test("retains explicit null", async () => {
    expect((await service.query(input)).rows[3][2]).toBeNull();
  });
  test("uses compact columns and integer years", async () => {
    const result = await service.query(input);
    expect(result.columns).toEqual(["entity_id", "year", "value"]);
    expect(result.rows.every(row => Number.isInteger(row[1]) && row.length === 3)).toBe(true);
  });
  test("describes provenance and coverage", () => {
    const details = service.describe({ dataset_id: id });
    expect(details.period).toEqual({ start_year: 2020, end_year: 2021 });
    expect(details.entities.JPN).toBe("Japan");
    expect(details.last_retrieved_at).toBe("2026-11-30T00:00:00.000Z");
  });
  test("includes source URL and hash once", async () => {
    const result = await service.query(input);
    expect(result.provenance.sha256).toHaveLength(64);
    expect(result.provenance.source_url).toContain("api.worldbank.org");
    expect(result.rows.flat()).not.toContain(result.provenance.source_url);
  });
  test("delivers unit and rights", async () => {
    const result = await service.query(input);
    expect(result.unit).toBe("people");
    expect(result.license.attribution).toContain("World Bank");
    expect(result.license.permissions.redistribution).toBe("conditional");
  });
  test("returns explicit complete status", async () => {
    expect(await service.query(input)).toMatchObject({ complete: true, warnings: [], status: "ok", next_cursor: null });
  });
  test("exports Excel-readable BOM, CRLF, null and metadata", async () => {
    const csv = csvExport(await service.query(input));
    expect(Array.from(new TextEncoder().encode(csv).slice(0, 3))).toEqual([239, 187, 191]);
    expect(csv).toContain('"unit","people",\r\n');
    expect(csv).toContain('"JPN",2021,\r\n');
    expect(csv).toContain('"attribution",');
  });
  test("makes spreadsheet formulas inert and preserves negative numeric values", async () => {
    const result = structuredClone(await service.query(input));
    result.license.attribution = '=WEBSERVICE("example.com")';
    result.rows[0][2] = -3.14;
    const csv = csvExport(result);
    expect(csv).toContain("'=WEBSERVICE");
    expect(csv).toContain('"DEU",2020,-3.14');
  });
});
describe("Multi-region and period", () => {
  test("always sorts entity then year", async () => {
    expect((await service.query(input)).rows.map(row => row.slice(0, 2))).toEqual([["DEU", 2020], ["DEU", 2021], ["JPN", 2020], ["JPN", 2021]]);
  });
  test("supports one region", async () => {
    expect((await service.query({ ...input, entities: ["DEU"] })).rows).toHaveLength(2);
  });
  test("includes both bounds", async () => {
    expect((await service.query({ ...input, start_year: 2021 })).rows.map(row => row[1])).toEqual([2021, 2021]);
  });
  test("marks partial coverage without fabricating rows", async () => {
    const result = await service.query({ ...input, entities: ["DEU", "CAN"], start_year: 2019 });
    expect(result).toMatchObject({ status: "partial", complete: false, rows: [["DEU", 2020, 83160871], ["DEU", 2021, 0]] });
    expect(result.warnings).toHaveLength(1);
  });
  test("paginates deterministically with canonicalized regions", async () => {
    const first = await service.query({ ...input, limit: 2 });
    const second = await service.query({ ...input, entities: ["DEU", "JPN"], limit: 2, cursor: first.next_cursor });
    expect(first.complete).toBe(false);
    expect(second.rows).toEqual([["JPN", 2020, 126261000], ["JPN", 2021, null]]);
    expect(second.complete).toBe(true);
  });
});
describe("Search and semantic discovery", () => {
  test("recognizes Japanese keywords", async () => {
    expect((await service.search({ q: "総人口" })).results[0].id).toBe(id);
  });
  test("recognizes English keywords case-insensitively", async () => {
    expect((await service.search({ q: "electricity ACCESS" })).results.map(item => item.code)).toContain("EG.ELC.ACCS.ZS");
  });
  test("normalizes full-width text and accepts intent", async () => {
    expect((await service.search({ q: "ＥＸＰＯＲＴＳ", intent: "economy" })).results[0].code).toBe("NE.EXP.GNFS.CD");
  });
  test("filters by level and redistribution eligibility", async () => {
    const result = await service.search({ min_level: 4, license: "commercial_redistributable" });
    expect(result.results.length).toBeGreaterThan(0);
    expect(result.results.every(item => item.level >= 4 && item.capabilities.licensed)).toBe(true);
  });
  test("paginates search without duplicate results", async () => {
    const first = await service.search({ limit: 1 });
    const second = await service.search({ limit: 1, cursor: first.next_cursor });
    expect(first.total).toBe(second.total);
    expect(first.results[0].id).not.toBe(second.results[0].id);
  });
});
