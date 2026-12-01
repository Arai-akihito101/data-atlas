import { AtlasError } from "../core/errors.ts";
import type { Observation } from "../core/types.ts";

export const eurostatDataset = "eurostat-renewable-share";
const endpoint = "https://ec.europa.eu/eurostat/api/dissemination/statistics/1.0/data/";
export const eurostatRegions = { DE: "DEU", FR: "FRA", IT: "ITA" } as const;
export const eurostatYears = ["2021", "2022", "2023", "2024"];
export const eurostatProfiles = {
  "eurostat-renewable-share": { code: "nrg_ind_ren", dimensions: { unit: "PC", nrg_bal: "REN" } },
  "eurostat-population-jan1": { code: "demo_pjan", dimensions: { unit: "NR", age: "TOTAL", sex: "T" } },
  "eurostat-gdp-current-eur": { code: "nama_10_gdp", dimensions: { unit: "CP_MEUR", na_item: "B1GQ" } }
} as const;
type Profile = keyof typeof eurostatProfiles;
const dimensionsFor = (profile: Profile): Record<string, string> => ({ freq: "A", ...eurostatProfiles[profile].dimensions });
const allowedGeo = Object.keys(eurostatRegions);
const invalid = () => new AtlasError("INVALID_PARAMETER", "Eurostat request outside the reviewed scope");
const malformed = () => new AtlasError("UPSTREAM_SCHEMA_CHANGED", "Unexpected Eurostat JSON-stat response");

export function eurostatUrl(geo: string[], years: string[], profile: Profile = eurostatDataset) {
  const url = new URL(endpoint + eurostatProfiles[profile].code);
  url.search = new URLSearchParams([["lang", "en"], ...Object.entries(dimensionsFor(profile)),
    ...geo.map(x => ["geo", x]), ...years.map(x => ["time", x])]).toString();
  assertEurostatTarget(url, profile);
  return url;
}
export function assertEurostatTarget(url: URL, profile: Profile = eurostatDataset) {
  if (url.origin + url.pathname !== endpoint + eurostatProfiles[profile].code || url.username || url.password || url.hash) throw invalid();
  const fixed = { lang: "en", ...dimensionsFor(profile) };
  const p = url.searchParams;
  if ([...p.keys()].some(key => !Object.hasOwn(fixed, key) && key !== "geo" && key !== "time")) throw invalid();
  for (const [key, value] of Object.entries(fixed)) if (p.getAll(key).length !== 1 || p.get(key) !== value) throw invalid();
  for (const [key, allowed] of [["geo", allowedGeo], ["time", eurostatYears]] as const) {
    const selected = p.getAll(key);
    if (!selected.length || new Set(selected).size !== selected.length || selected.some(x => !allowed.includes(x))) throw invalid();
  }
}
type Json = Record<string, unknown>;
const obj = (value: unknown): Json => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw malformed();
  return value as Json;
};

export function normalizeEurostat(input: unknown, geo: string[], years: string[], profile: Profile = eurostatDataset) {
  const payload = obj(input);
  const fixed = dimensionsFor(profile);
  const dimensionCount = Object.keys(fixed).length + 2;
  if (payload.class !== "dataset" || payload.version !== "2.0" || !Array.isArray(payload.id) || !Array.isArray(payload.size) ||
      payload.id.length !== dimensionCount || payload.size.length !== dimensionCount || new Set(payload.id).size !== dimensionCount ||
      typeof payload.updated !== "string" || !/^\d{4}-\d{2}-\d{2}T/.test(payload.updated) || !Number.isFinite(Date.parse(payload.updated))) throw malformed();
  const sizes = payload.size;
  if (payload.status !== undefined && Object.keys(obj(payload.status)).length) throw malformed();
  const dimensions = obj(payload.dimension);
  const expected: Record<string, string[]> = { ...Object.fromEntries(Object.entries(fixed).map(([key, value]) => [key, [value]])), geo, time: years };
  const positions = payload.id.map((name, i) => {
    if (typeof name !== "string" || !Object.hasOwn(expected, name)) throw malformed();
    const category = obj(obj(dimensions[name]).category);
    const index: Json = Array.isArray(category.index) ? Object.fromEntries(category.index.map((value, position) => [value, position])) : obj(category.index);
    if (Object.keys(index).length !== expected[name].length || sizes[i] !== expected[name].length) throw malformed();
    const ordered = expected[name].slice().sort((a, b) => Number(index[a]) - Number(index[b]));
    if (ordered.some((key, j) => index[key] !== j)) throw malformed();
    return ordered;
  });
  const values = Array.isArray(payload.value) ? Object.fromEntries(payload.value.entries()) : obj(payload.value);
  const total = geo.length * years.length;
  const rows: Observation[] = [];
  for (const [key, value] of Object.entries(values)) {
    if (!/^(?:0|[1-9]\d*)$/.test(key) || Number(key) >= total ||
        (value !== null && (typeof value !== "number" || !Number.isFinite(value)))) throw malformed();
    let offset = Number(key);
    const coords: Record<string, string> = {};
    for (let d = positions.length - 1; d >= 0; d--) {
      coords[payload.id[d]] = positions[d][offset % positions[d].length];
      offset = Math.floor(offset / positions[d].length);
    }
    rows.push([eurostatRegions[coords.geo as keyof typeof eurostatRegions], Number(coords.time), value]);
  }
  rows.sort(([a, y], [b, z]) => a.localeCompare(b, "en") || y - z);
  return { rows, updated: payload.updated };
}
