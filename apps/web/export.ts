import type { createService } from "../../packages/core/service.ts";

export type QueryResult = Awaited<ReturnType<ReturnType<typeof createService>["query"]>>;
export type JoinedResult = Awaited<ReturnType<ReturnType<typeof createService>["queryMany"]>>;
export type ExportResult = QueryResult | JoinedResult;
export function csvExport(result: ExportResult) {
  const escape = (value: string | number | null) => {
    if (value === null) return "";
    if (typeof value === "number") return String(value);
    const safe = /^[\s\uFEFF]*[=+\-@\t\r\n]/u.test(value) ? "'" + value : value;
    return '"' + safe.replaceAll('"', '""') + '"';
  };
  const series = "series" in result ? result.series : [result];
  type Field = string | number | null;
  const metadata: Field[][] = "series" in result ? [["release_id", result.release_id], ["join", result.join]] : [];
  for (const item of series) metadata.push(
    ["dataset_id", item.dataset_id],
    ["unit", item.unit],
    ["source_url", item.provenance.source_url],
    ["retrieved_at", item.provenance.retrieved_at],
    ["source_updated_at", item.provenance.source_updated_at],
    ["sha256", item.provenance.sha256],
    ["license_url", item.license.terms_url],
    ["license", JSON.stringify(item.license)],
    ["attribution", item.license.attribution]
  );
  const records: Field[][] = [
    ...metadata,
    ["source_terms_url", result.source_terms.terms_url],
    ["status", result.status, null],
    ["complete", String(result.complete), null],
    ["warnings", result.warnings.join(" "), null],
    [...result.columns],
    ...result.rows
  ];
  return "\uFEFF" + records.map(record => [...record, ...Array<Field>(result.columns.length - record.length).fill(null)].map(escape).join(",")).join("\r\n") + "\r\n";
}
