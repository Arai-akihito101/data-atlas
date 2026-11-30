import { expect, test } from "vitest";
import stage1 from "../../docs/collection-plans/wdi-expansion-stage-1.json" with { type: "json" };
import stage2 from "../../docs/collection-plans/wdi-expansion-stage-2.json" with { type: "json" };
import connector from "../../registry/connectors/world-bank-wdi.json" with { type: "json" };
import { validatePlan } from "../../scripts/collection-plan.ts";
import { compareScopes } from "../../scripts/compare-scopes.ts";
import type { Scope } from "../../scripts/compare-scopes.ts";
import { validateRegistry } from "../../scripts/validate.ts";

const { snapshots } = validateRegistry();
const allowed = (id: string) => Object.hasOwn(snapshots, id);
test("both plans cover every previously requested key within the comparison budget", () => {
  let previous = new Set<string>();
  for (const [id, snapshot] of Object.entries(snapshots)) {
    for (const [entity, year] of snapshot.rows) previous.add(`${id}:${entity}:${year}`);
  }
  for (const [plan, expected] of [[stage1, 1200], [stage2, 2100]] as const) {
    const keys = new Set<string>();
    let requests = 0;
    for (const unit of validatePlan(plan, allowed)) {
      requests += Math.ceil(unit.region.length * (unit.end - unit.start + 1) / 50);
      for (const region of unit.region) for (let year = unit.start; year <= unit.end; year++) keys.add(`${unit.dataset}:${region}:${year}`);
    }
    expect([...previous].every(key => keys.has(key))).toBe(true);
    expect(keys.size).toBe(expected);
    expect(requests).toBeLessThanOrEqual(connector.rate_limit.max_requests_per_run);
    previous = keys;
  }
});
test("rejects overlaps even when unit identifiers differ", () => {
  expect(() => validatePlan([stage1[0], { ...stage1[0], id: "different" }], allowed))
    .toThrow("Overlapping collection units");
});
test("independent comparison distinguishes a missing row from upstream null", async () => {
  const scope: Scope = { id: "fixture", code: "EG.ELC.ACCS.ZS", entities: ["JPN"], start: 2020, end: 2022,
    revision: "2026-11-11", rows: [["JPN", 2020, null], ["JPN", 2022, 0]] };
  const config = { ...connector, rate_limit: { ...connector.rate_limit, min_interval_ms: 0 } };
  const transport = async () => ({ status: 200, body: Buffer.from(JSON.stringify([
    { page: 1, pages: 1, total: 2, sourceid: "2", lastupdated: scope.revision },
    scope.rows.map(([countryiso3code, year, value]) => ({ indicator: { id: scope.code }, country: { value: "Japan" },
      countryiso3code, date: String(year), value }))
  ])) });
  const report = await compareScopes([scope], config, transport);
  expect(report.scopes[0]).toMatchObject({ rows: 2, explicit_nulls: 1, absent_keys: 1 });
  expect(report.scopes[0].pages[0].sha256).toHaveLength(64);
  await expect(compareScopes([{ ...scope, rows: [["JPN", 2021, null], ["JPN", 2022, 0]] }], config, transport))
    .rejects.toThrow("observation keys");
});
