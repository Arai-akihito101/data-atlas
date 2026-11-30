import type { Observation } from "../core/types.ts";

export const payloadEncoder = new TextEncoder();
export function compactRows(rows: Observation[]) {
  const blocks: [string, [number, number | null][]][] = [];
  for (const [entity, year, value] of rows) {
    if (blocks.at(-1)?.[0] !== entity) blocks.push([entity, []]);
    blocks.at(-1)![1].push([year, value]);
  }
  return blocks;
}

export function decodeCompact(value: unknown): Observation[] {
  if (!Array.isArray(value)) throw new Error("Invalid compact payload");
  const rows: Observation[] = [];
  for (const block of value) {
    if (!Array.isArray(block) || block.length !== 2 || typeof block[0] !== "string" ||
        !Array.isArray(block[1]) || block[1].length === 0) throw new Error("Invalid compact block");
    for (const pair of block[1]) {
      if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== "number" ||
          (pair[1] !== null && typeof pair[1] !== "number")) throw new Error("Invalid compact observation");
      rows.push([block[0], pair[0], pair[1]]);
    }
  }
  return rows;
}
