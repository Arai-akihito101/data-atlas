import { readFile } from "node:fs/promises";
import { validateRegistry } from "./validate.ts";
import { validatePlan } from "./collection-plan.ts";
import type { Unit } from "./update.ts";

export function buildWdiPlan(dataset: string, keys: string[], start: number, end: number): Unit[] {
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1900 || end > 2100 || start > end ||
    !Array.isArray(keys) || !keys.length || keys.some(key => typeof key !== "string" || !/^[A-Z]{3}$/.test(key)) ||
    new Set(keys).size !== keys.length) throw new Error("Invalid WDI planning scope");
  const codes = keys.slice().sort(), plan: Unit[] = [];
  for (let year = start; year <= end;) {
    const last = Math.min(end, Math.floor(year / 10) * 10 + 9);
    for (let index = 0; index < codes.length; index += 30) {
      plan.push({ id: `${dataset}-${year}-${index / 30 + 1}`, dataset, region: codes.slice(index, index + 30), start: year, end: last });
    }
    year = last + 1;
  }
  return plan;
}
if (import.meta.main) {
  const [dataset, from, through, source = "docs/collection-plans/wdi-region-candidates.json"] = process.argv.slice(2);
  const { datasets } = validateRegistry();
  const allowed = (id: string) => datasets.some(item => item.id === id && item.capabilities.licensed);
  if (!dataset || !allowed(dataset)) throw new Error("Select one licensed WDI series");
  const { codes } = JSON.parse(await readFile(source, "utf8"));
  const plan = validatePlan(buildWdiPlan(dataset, codes, Number(from), Number(through)), allowed);
  console.log(JSON.stringify(plan, null, 2));
}
