import { csvExport } from "./export.ts";
import type { ExportResult } from "./export.ts";
import type { createService } from "../../packages/core/service.ts";
import type { Dataset } from "../../packages/core/types.ts";

type Service = ReturnType<typeof createService>;
type SearchResult = Awaited<ReturnType<Service["search"]>>;
type Description = ReturnType<Service["describe"]>;
const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const searchForm = byId<HTMLFormElement>("search-form");
const dataForm = byId<HTMLFormElement>("data-form");
const list = byId("results");
const more = byId<HTMLButtonElement>("more");
const searchStatus = byId("results-count");
const queryStatus = byId("query-status");
const output = byId("data-output");
const panel = byId("dataset-panel");
const note = byId("selection-note");
const startInput = byId<HTMLInputElement>("start");
const endInput = byId<HTMLInputElement>("end");
const regions = byId("regions");
const queryButton = dataForm.querySelector<HTMLButtonElement>("[type=submit]")!;
let description: Description | undefined;
let result: ExportResult | undefined;
let cursor: string | null = null;
let searchParams = new URLSearchParams();
let searchRequest: AbortController | undefined;
let detailRequest: AbortController | undefined;
let dataRequest: AbortController | undefined;

const errorText: Record<string, string> = {
  INCOMPATIBLE_DATASETS: "観測の粒度・地域区分・定義の互換性を確認できません。",
  NO_DATA: "指定した地域・期間に収録データがありません。",
  LICENSE_RESTRICTED: "この指標は利用条件の確認中のため、観測値を提供していません。",
  INVALID_PARAMETER: "入力した地域・期間や検索条件を確認してください。",
  BUDGET_EXHAUSTED: "リクエスト上限に達したか、サービスを一時停止しています。"
};
async function api<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(path, options);
  const payload = await response.json();
  if (!response.ok) throw new Error(errorText[payload.error?.code] ?? "データを取得できませんでした。");
  return payload as T;
}
function message(error: unknown) {
  return error instanceof Error ? error.message : "処理に失敗しました。";
}
function selectButton() {
  for (const button of list.querySelectorAll("button")) {
    button.setAttribute("aria-pressed", String(button.dataset.id === description?.id));
  }
}
function clearOutput() {
  dataRequest?.abort();
  queryButton.disabled = false;
  result = undefined;
  output.hidden = true;
  queryStatus.textContent = "";
  delete queryStatus.dataset.error;
}
function renderSearchItem(dataset: Dataset) {
  const item = document.createElement("li");
  const button = document.createElement("button");
  button.type = "button";
  button.dataset.id = dataset.id;
  button.setAttribute("aria-pressed", String(dataset.id === description?.id));
  const title = document.createElement("span");
  title.className = "result-title";
  title.textContent = dataset.title_ja;
  const code = document.createElement("span");
  code.className = "result-code";
  code.textContent = dataset.code + (dataset.capabilities.normalized ? " · 取得可能" : " · メタデータのみ");
  button.append(title, code);
  button.addEventListener("click", () => void describe(dataset.id, true));
  item.append(button);
  list.append(item);
}
async function search(append = false) {
  searchRequest?.abort();
  const request = new AbortController();
  searchRequest = request;
  more.disabled = true;
  if (!append) {
    detailRequest?.abort();
    clearOutput();
    description = undefined;
    panel.hidden = true;
    note.hidden = false;
    note.textContent = "検索結果からデータセットを選択してください。";
    cursor = null;
    more.hidden = true;
    list.replaceChildren();
    searchParams = new URLSearchParams();
    for (const [key, value] of new FormData(searchForm)) if (typeof value === "string" && value.trim()) searchParams.set(key, value.trim());
    searchParams.set("limit", "8");
    searchStatus.textContent = "検索中…";
  }
  const parameters = new URLSearchParams(searchParams);
  if (append && cursor) parameters.set("cursor", cursor);
  try {
    const payload = await api<SearchResult>(`/v1/search?${parameters}`, { signal: request.signal });
    if (request.signal.aborted) return;
    for (const dataset of payload.results) renderSearchItem(dataset);
    cursor = payload.next_cursor;
    more.hidden = !cursor;
    searchStatus.textContent = payload.total ? `全 ${payload.total} 件 · ${list.children.length} 件表示` : "一致するデータセットがありません。";
    if (!append && payload.results.length) void describe(payload.results[0].id);
  } catch (error) {
    if (!request.signal.aborted) searchStatus.textContent = message(error);
  } finally {
    if (!request.signal.aborted) more.disabled = false;
  }
}
async function describe(id: string, focus = false) {
  detailRequest?.abort();
  const request = new AbortController();
  detailRequest = request;
  description = undefined;
  selectButton();
  clearOutput();
  panel.hidden = true;
  note.hidden = false;
  note.textContent = "詳細を取得中…";
  try {
    const dataset = await api<Description>(`/v1/datasets/${encodeURIComponent(id)}`, { signal: request.signal });
    if (request.signal.aborted) return;
    description = dataset;
    selectButton();
    const text = {
      "dataset-code": dataset.code, "dataset-level": `Level ${dataset.level}`, "dataset-title": dataset.title_ja,
      "english-title": dataset.title, definition: dataset.definition, rights: dataset.license.evidence,
      attribution: dataset.license.attribution, unit: dataset.unit,
      period: dataset.period ? `${dataset.period.start_year}–${dataset.period.end_year}` : "—",
      retrieved: dataset.last_retrieved_at?.replace("T", " ").replace(/\.\d{3}Z$/, "") ?? "—"
    };
    for (const [key, value] of Object.entries(text)) byId(key).textContent = value;
    byId<HTMLAnchorElement>("source-link").href = dataset.reference_url;
    regions.replaceChildren();
    for (const [code, label] of Object.entries(dataset.entities).sort(([a], [b]) => a.localeCompare(b))) {
      const control = document.createElement("label");
      const check = document.createElement("input");
      check.type = "checkbox";
      check.name = "entity";
      check.value = code;
      check.checked = code === "JPN";
      control.append(check, `${label} (${code})`);
      regions.append(control);
    }
    if (!regions.querySelector(":checked")) {
      const first = regions.querySelector("input");
      if (first) first.checked = true;
    }
    dataForm.hidden = !dataset.operations.includes("query");
    const comparison = byId<HTMLSelectElement>("comparison");
    comparison.replaceChildren();
    comparison.disabled = true;
    if (!dataForm.hidden) {
      void api<SearchResult>("/v1/search?min_level=4&limit=100", { signal: request.signal }).then(({ results }) => {
        if (request.signal.aborted) return;
        for (const candidate of results.filter(item => item.id !== dataset.id)) {
          comparison.append(new Option(candidate.title_ja, candidate.id));
        }
        comparison.disabled = false;
      }).catch(() => {});
    }
    if (dataset.period) {
      startInput.value = String(Math.max(dataset.period.start_year, dataset.period.end_year - 4));
      endInput.value = String(dataset.period.end_year);
    }
    if (dataForm.hidden) {
      if (dataset.metadata) {
        queryStatus.textContent = "このデータ型は年次観測値の取得に未対応です。";
        for (const reference of dataset.metadata.assets.flatMap(asset => asset.access)) {
          const link = document.createElement("a");
          link.textContent = " 配布元を開く";
          link.href = reference.url;
          link.rel = "noreferrer";
          queryStatus.append(link);
        }
      } else {
        queryStatus.textContent = dataset.capabilities.licensed ? "収録データの準備中です。" : errorText.LICENSE_RESTRICTED;
      }
    }
    note.hidden = true;
    panel.hidden = false;
    if (focus) byId("dataset-title").focus({ preventScroll: true });
  } catch (error) {
    if (!request.signal.aborted) note.textContent = message(error);
  }
}
async function query() {
  if (!description) return;
  clearOutput();
  const request = new AbortController();
  dataRequest = request;
  queryButton.disabled = true;
  queryStatus.textContent = "観測値を取得中…";
  const dataset = description;
  const form = new FormData(dataForm);
  const comparisons = form.getAll("comparison");
  const input = {
    ...(comparisons.length ? { dataset_ids: [dataset.id, ...comparisons] } : { dataset_id: dataset.id }),
    entities: form.getAll("entity"),
    start_year: startInput.valueAsNumber, end_year: endInput.valueAsNumber
  };
  try {
    if (!input.entities.length) throw new Error("対象地域を一つ以上選択してください。");
    let combined: ExportResult | undefined;
    let next: string | null = null;
    const seen = new Set<string>();
    do {
      const page: ExportResult = await api("/v1/query", {
        method: "POST", headers: { "content-type": "application/json" }, signal: request.signal,
        body: JSON.stringify({ ...input, ...(next ? { cursor: next } : {}) })
      });
      if (request.signal.aborted) return;
      if ("series" in page) {
        if (combined && (!("series" in combined) || combined.release_id !== page.release_id)) throw new Error("公開版が更新されました。再取得してください。");
        combined = { ...page, rows: [...(combined && "series" in combined ? combined.rows : []), ...page.rows] };
      } else {
        if (combined && ("series" in combined || combined.provenance.sha256 !== page.provenance.sha256)) throw new Error("公開版が更新されました。再取得してください。");
        combined = { ...page, rows: [...(combined && !("series" in combined) ? combined.rows : []), ...page.rows] };
      }
      next = page.next_cursor;
      if (next && (seen.has(next) || combined.rows.length >= 3000)) throw new Error("継続取得の結果が上限を超えました。");
      if (next) seen.add(next);
    } while (next);
    result = combined;
    if (!result) throw new Error("結果がありません。");
    const columns = "series" in result ? result.series.map(item => `${item.dataset_id} (${item.unit})`) : ["観測値"];
    const header = byId("rows").closest("table")!.tHead!.rows[0];
    header.replaceChildren(...["地域", "年", ...columns].map((label, index) => {
      const th = document.createElement("th");
      th.scope = "col";
      th.textContent = label;
      if (index >= 2) th.className = "numeric";
      return th;
    }));
    const rows = byId("rows");
    rows.replaceChildren();
    for (const [entity, year, ...observations] of result.rows) {
      const row = document.createElement("tr");
      const values = [`${dataset.entities[entity] ?? entity} (${entity})`, String(year), ...observations.map(value => value === null ? "—" : String(value))];
      for (const [index, text] of values.entries()) {
        const cell = document.createElement("td");
        if (index >= 2) cell.className = "numeric";
        cell.textContent = text;
        row.append(cell);
      }
      rows.append(row);
    }
    queryStatus.textContent = `${result.rows.length} 行 · ${"unit" in result ? `単位 ${result.unit}` : "列別の単位は表を参照"}` + (result.warnings.length ? " · 指定範囲の一部に観測行がありません。" : "");
    output.hidden = false;
  } catch (error) {
    if (request.signal.aborted) return;
    queryStatus.textContent = message(error);
    queryStatus.dataset.error = "true";
  } finally {
    if (!request.signal.aborted) queryButton.disabled = false;
  }
}
function download(format: "csv" | "json") {
  if (!result) return;
  const content = format === "csv" ? csvExport(result) : JSON.stringify(result, null, 2) + "\n";
  const url = URL.createObjectURL(new Blob([content], { type: format === "csv" ? "text/csv;charset=utf-8" : "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `${"dataset_id" in result ? result.dataset_id : "data-atlas-join"}.${format}`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
searchForm.addEventListener("submit", event => { event.preventDefault(); void search(); });
more.addEventListener("click", () => void search(true));
dataForm.addEventListener("submit", event => { event.preventDefault(); void query(); });
dataForm.addEventListener("input", clearOutput);
byId("csv").addEventListener("click", () => download("csv"));
byId("json").addEventListener("click", () => download("json"));
void api<{ datasets: number; queryable: number }>("/v1/status").then(status => {
  byId("catalog-count").textContent = String(status.datasets);
  byId("available-count").textContent = String(status.queryable);
  byId("service-status").textContent = "API 稼働中";
  byId("service-status").dataset.ready = "true";
}).catch(() => { byId("service-status").textContent = "API 接続不可"; });
void search();
