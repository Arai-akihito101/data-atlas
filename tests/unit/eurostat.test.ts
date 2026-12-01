import { expect, test } from "vitest";
import { assertEurostatTarget, normalizeEurostat, eurostatUrl } from "../../packages/connector-runtime/eurostat.ts";
import { buildWdiPlan } from "../../scripts/plan-wdi.ts";
import { validatePlan } from "../../scripts/collection-plan.ts";
import candidates from "../../docs/collection-plans/wdi-region-candidates.json" with { type: "json" };

test("normalizes JSON-stat coordinates, keeps explicit null and omits unreported sparse cells", () => {
  const id = ["time", "geo", "unit", "nrg_bal", "freq"];
  const dimension = Object.fromEntries([
    ["time", { "2021": 0, "2022": 1 }], ["geo", { FR: 0, DE: 1 }], ["unit", { PC: 0 }], ["nrg_bal", { REN: 0 }], ["freq", { A: 0 }]
  ].map(([name, index]) => [name, { category: { index } }]));
  const payload = { class: "dataset", version: "2.0", id, size: [2, 2, 1, 1, 1], dimension,
    updated: "2026-11-30T00:00:00Z", value: { 0: 0, 1: null, 3: 17.25 } };
  expect(normalizeEurostat(payload, ["DE", "FR"], ["2021", "2022"]).rows).toEqual([
    ["DEU", 2021, null], ["DEU", 2022, 17.25], ["FRA", 2021, 0]
  ]);
  expect(() => normalizeEurostat({ ...payload, value: { 4: 1 } }, ["DE", "FR"], ["2021", "2022"])).toThrow("JSON-stat");
});
test("rejects Eurostat requests outside the documented country, year and dimension scope", () => {
  const url = eurostatUrl(["DE"], ["2021"]);
  expect(() => assertEurostatTarget(url)).not.toThrow();
  expect(() => eurostatUrl(["US"], ["2021"])).toThrow("reviewed scope");
  expect(() => eurostatUrl(["FR"], ["1960"])).toThrow("reviewed scope");
  url.searchParams.append("unit", "PC");
  expect(() => assertEurostatTarget(url)).toThrow("reviewed scope");
});
test("validates population and GDP dimensions and permits renewable share through 2024", () => {
  const population = "eurostat-population-jan1";
  const url = eurostatUrl(["DE"], ["2024"], population);
  expect(url.pathname).toMatch(/demo_pjan$/);
  expect(url.searchParams.get("age")).toBe("TOTAL");
  expect(url.searchParams.get("sex")).toBe("T");
  expect(eurostatUrl(["DE"], ["2024"], "eurostat-gdp-current-eur").searchParams.get("unit")).toBe("CP_MEUR");
  expect(eurostatUrl(["DE"], ["2024"]).searchParams.get("nrg_bal")).toBe("REN");
  expect(() => eurostatUrl(["DE"], ["2025"])).toThrow("reviewed scope");
  const fixed = { freq: "A", unit: "NR", age: "TOTAL", sex: "T", geo: "DE", time: "2024" };
  const payload = { class: "dataset", version: "2.0", id: Object.keys(fixed), size: Object.keys(fixed).map(() => 1),
    updated: "2026-12-01T00:00:00Z", value: { 0: 123 },
    dimension: Object.fromEntries(Object.entries(fixed).map(([id, key]) => [id, { category: { index: { [key]: 0 } } }])) };
  expect(normalizeEurostat(payload, ["DE"], ["2024"], population).rows).toEqual([["DEU", 2024, 123]]);
  expect(() => normalizeEurostat(payload, ["DE"], ["2024"], "eurostat-gdp-current-eur")).toThrow("JSON-stat");
});

test("generates a validated long-history plan over all 217 candidate economies", () => {
  const id = "wdi-eg-elc-accs-zs";
  const units = validatePlan(buildWdiPlan(id, candidates.codes, 1960, 2024), item => item === id);
  expect(new Set(units.flatMap(unit => unit.region)).size).toBe(217);
  expect(units).toHaveLength(56);
  expect(units.at(-1)?.end).toBe(2024);
});
