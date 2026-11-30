import { AtlasError } from "./errors.ts";
import type { Observation } from "./types.ts";

function integer(value: unknown, min: number, max: number) {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw new AtlasError("INVALID_PARAMETER", "Integer outside allowed range");
  }
  return value;
}
export function annualScope(input: { entities?: unknown; start_year?: unknown; end_year?: unknown; limit?: unknown }) {
  const { entities, start_year, end_year, limit = 1000 } = input;
  const start = integer(start_year, 1900, 2100);
  const end = integer(end_year, start, Math.min(start + 99, 2100));
  const count = integer(limit, 1, 1000);
  if (!Array.isArray(entities) || entities.length < 1 || entities.length > 30 ||
      entities.some(entity => typeof entity !== "string" || !/^[A-Z]{3}$/.test(entity)) || new Set(entities).size !== entities.length) {
    throw new AtlasError("INVALID_PARAMETER", "Supply 1–30 unique ISO3 entity IDs");
  }
  return { start, end, count, selected: (entities as string[]).slice().sort() };
}
export function innerAnnual(series: Observation[][]) {
  const maps = series.map(rows => new Map(rows.map(([entity, year, value]) => [entity + year, value])));
  const joined: [string, number, ...(number | null)[]][] = [];
  for (const [entity, year] of series[0]) {
    const key = entity + year;
    if (maps.every(map => map.has(key))) joined.push([entity, year, ...maps.map(map => map.get(key)!)]);
  }
  return joined;
}
export interface CoverageRange { entities: string[]; start: number; end: number }
export function annualCoverage(rows: Observation[], scope: ReturnType<typeof annualScope>, coverage: CoverageRange[]) {
  const keys = new Map(rows.map(([entity, year, value]) => [entity + year, value]));
  const result = { numeric: 0, explicit_null: 0, absent_at_source: 0, uncollected: 0 };
  for (const entity of scope.selected) for (let year = scope.start; year <= scope.end; year++) {
    const key = entity + year;
    if (keys.has(key)) result[keys.get(key) === null ? "explicit_null" : "numeric"]++;
    else if (coverage.some(range => range.start <= year && range.end >= year && range.entities.includes(entity))) result.absent_at_source++;
    else result.uncollected++;
  }
  return result;
}
