import { expect, test } from "vitest";
import { validateBulkCandidate } from "../../scripts/wdi-bulk-candidate.ts";

const code = "EG.ELC.ACCS.ZS";
const id = "wdi-eg-elc-accs-zs";
const candidate = {
  selected_scope: { codes: [code], countries: ["JPN", "DEU"], start: 2021, end: 2022 },
  source_zip_sha256: "a".repeat(64),
  full_archive_retained: false,
  source_cells: [[code, "JPN", 2021, "0.00"], [code, "JPN", 2022, ""]],
  numeric_rows: [[code, "JPN", 2021, 0]],
  csv_blank_keys: [[code, "JPN", 2022]],
  missing_series_country_keys: [[code, "DEU"]]
};

test("independently checks every extracted token, key, absence and withdrawal", () => {
  const allowed = new Set([id]);
  expect(validateBulkCandidate(candidate, allowed, []).series.get(code)?.rows).toEqual([["JPN", 2021, 0]]);
  expect(() => validateBulkCandidate({ ...candidate, numeric_rows: [[code, "JPN", 2021, 1]] }, allowed, [])).toThrow();
  expect(() => validateBulkCandidate({ ...candidate, source_cells: [candidate.source_cells[0]] }, allowed, [])).toThrow(/Incomplete/);
  expect(() => validateBulkCandidate(candidate, allowed, [id])).toThrow(/withdrawn/);
});
