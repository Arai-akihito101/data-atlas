import { AtlasError } from "../core/errors.ts";

function changed() {
  return new AtlasError("UPSTREAM_SCHEMA_CHANGED", "Unexpected World Bank pagination envelope");
}

function positiveInt(value: unknown) {
  if (typeof value !== "number" && !(typeof value === "string" && /^\d+$/.test(value))) throw changed();
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 0) throw changed();
  return number;
}
export function decodePage(input: unknown, page: number, maxPages: number) {
  if (!Array.isArray(input) || input.length !== 2 || !Array.isArray(input[1])) throw changed();
  const header: unknown = input[0];
  if (!header || typeof header !== "object" || Array.isArray(header)) throw changed();
  const { page: currentPage, pages: totalPages, total: totalRows, sourceid, lastupdated } = header as Record<string, unknown>;
  const pages = positiveInt(totalPages);
  const total = positiveInt(totalRows);
  if (pages > maxPages) throw new AtlasError("BUDGET_EXHAUSTED", "Page budget exceeded");
  if (positiveInt(currentPage) !== page || pages < page || sourceid !== "2" ||
      typeof lastupdated !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(lastupdated)) throw changed();
  return { pages, total, updated: lastupdated, records: input[1] as unknown[] };
}
