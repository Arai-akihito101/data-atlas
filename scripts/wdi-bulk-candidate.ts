import assert from "node:assert/strict";
import { catalog } from "../packages/core/catalog.ts";
import type { Observation } from "../packages/core/types.ts";
import countries from "../docs/collection-plans/wdi-region-candidates.json" with { type: "json" };

type Cell = [string, string, number, string];
type Numeric = [string, string, number, number];

export function validateBulkCandidate(input: unknown, allowed: Set<string>, revoked: readonly string[]) {
  const candidate = input as {
    source_zip_sha256: string;
    full_archive_retained: boolean;
    selected_scope: { codes: string[]; countries: string[]; start: number; end: number };
    source_cells: Cell[];
    numeric_rows: Numeric[];
    csv_blank_keys: [string, string, number][];
    missing_series_country_keys: [string, string][];
  };
  const scope = candidate?.selected_scope;
  assert.ok(scope && /^[a-f0-9]{64}$/.test(candidate.source_zip_sha256) && candidate.full_archive_retained === false);
  assert.ok(Array.isArray(scope.codes) && scope.codes.length > 0 && new Set(scope.codes).size === scope.codes.length);
  assert.ok(Array.isArray(scope.countries) && scope.countries.length > 0 && new Set(scope.countries).size === scope.countries.length &&
    scope.countries.every(code => countries.codes.includes(code)));
  assert.ok(Number.isInteger(scope.start) && Number.isInteger(scope.end) && scope.start >= 1960 && scope.end <= 2100 && scope.end >= scope.start);
  const byCode = new Map(catalog.datasets.filter(item => item.source_id === "world-bank" && allowed.has(item.id) &&
    !revoked.includes(item.id)).map(item => [item.code, item]));
  assert.ok(scope.codes.every(code => byCode.has(code)), "Unlicensed or withdrawn bulk candidate");
  assert.ok(Array.isArray(candidate.source_cells));
  const series = new Map(scope.codes.map(code => [code, { dataset: byCode.get(code)!, rows: [] as Observation[], cells: [] as Cell[] }]));
  const numeric: Numeric[] = [], blanks: [string, string, number][] = [];
  const coverage = new Map<string, number>();
  const codes = new Set(scope.codes), regions = new Set(scope.countries);
  let previous = "";
  for (const cell of candidate.source_cells) {
    assert.ok(Array.isArray(cell) && cell.length === 4);
    const [code, country, year, token] = cell;
    assert.ok(codes.has(code) && regions.has(country) && Number.isInteger(year) && year >= scope.start && year <= scope.end &&
      typeof token === "string");
    const pair = code + "/" + country;
    const key = pair + "/" + year;
    assert.ok(key > previous, "Duplicate or unsorted bulk observation");
    previous = key;
    coverage.set(pair, (coverage.get(pair) ?? 0) + 1);
    const entry = series.get(code)!;
    entry.cells.push(cell);
    if (token === "") {
      blanks.push([code, country, year]);
      continue;
    }
    assert.match(token, /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[Ee][+-]?\d+)?$/);
    const value = Number(token);
    assert.ok(Number.isFinite(value));
    const percent = entry.dataset.unit.startsWith("percent_of_");
    if (percent) assert.ok(value >= 0 && value <= 100, "Percentage outside definition");
    numeric.push([code, country, year, value]);
    entry.rows.push([country, year, value]);
  }
  const missing: [string, string][] = [];
  for (const code of [...codes].sort()) for (const country of [...regions].sort()) {
    const size = coverage.get(code + "/" + country);
    if (size === undefined) missing.push([code, country]);
    else assert.equal(size, scope.end - scope.start + 1, "Incomplete expanded source row");
  }
  assert.deepEqual(numeric, candidate.numeric_rows);
  assert.deepEqual(blanks, candidate.csv_blank_keys);
  assert.deepEqual(missing, candidate.missing_series_country_keys);
  return { candidate, series };
}
