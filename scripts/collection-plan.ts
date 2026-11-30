import { AtlasError } from "../packages/core/errors.ts";
import type { Unit } from "./update.ts";

export function validatePlan(input: unknown, allowed: (id: string) => boolean): Unit[] {
  if (!Array.isArray(input) || !input.length || input.length > 300) throw new AtlasError("INVALID_PARAMETER", "Invalid collection plan size");
  const ids = new Set<string>();
  const keys = new Set<string>();
  for (const unit of input) {
    if (!unit || typeof unit.id !== "string" || !/^[a-z0-9-]{1,80}$/.test(unit.id) || ids.has(unit.id) ||
        typeof unit.dataset !== "string" || !allowed(unit.dataset) || !Array.isArray(unit.region) ||
        unit.region.length < 1 || unit.region.length > 30 || new Set(unit.region).size !== unit.region.length ||
        unit.region.some((entity: unknown) => typeof entity !== "string" || !/^[A-Z]{3}$/.test(entity)) ||
        !Number.isInteger(unit.start) || !Number.isInteger(unit.end) || unit.start < 1900 || unit.end > 2100 ||
        unit.end < unit.start || unit.end - unit.start >= 10) throw new AtlasError("INVALID_PARAMETER", "Invalid collection unit");
    ids.add(unit.id);
    for (const region of unit.region) for (let year = unit.start; year <= unit.end; year++) {
      const key = `${unit.dataset}:${region}:${year}`;
      if (keys.has(key)) throw new AtlasError("INVALID_PARAMETER", "Overlapping collection units");
      keys.add(key);
    }
  }
  return input;
}
