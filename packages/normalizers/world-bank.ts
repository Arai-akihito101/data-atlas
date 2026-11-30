import { AtlasError } from "../core/errors.ts";
import type { Observation } from "../core/types.ts";

type RecordValue = Record<string, unknown>;
function record(value: unknown): RecordValue {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw changed();
  return value as RecordValue;
}
function changed() {
  return new AtlasError("UPSTREAM_SCHEMA_CHANGED", "Unexpected World Bank response structure");
}
export function normalizeWorldBank(values: unknown[], code: string, entities: readonly string[], start: number, end: number) {
  const rows: Observation[] = [];
  const labels: Record<string, string> = {};
  const seen = new Set<string>();
  for (const value of values) {
    const item = record(value);
    const id = item.countryiso3code;
    if (typeof id !== "string" || !entities.includes(id) || record(item.indicator).id !== code ||
        typeof item.date !== "string" || !/^\d{4}$/.test(item.date)) throw changed();
    const year = Number(item.date);
    const label = record(item.country).value;
    const observation = item.value;
    const key = id + item.date;
    if (year < start || year > end || seen.has(key) || typeof label !== "string" || !label ||
        (labels[id] !== undefined && labels[id] !== label) ||
        (observation !== null && (typeof observation !== "number" || !Number.isFinite(observation)))) throw changed();
    seen.add(key);
    labels[id] = label;
    rows.push([id, year, observation]);
  }
  rows.sort(([a, y], [b, z]) => a.localeCompare(b, "en") || y - z);
  return { rows, entities: labels };
}
