import type { Dataset } from "../core/types.ts";

export function normalize(text: string) {
  return text.normalize("NFKC").toLowerCase().trim();
}
export function searchIndex(datasets: Dataset[], query: string, intent: string, level: number, commercial: boolean) {
  const words = normalize(query).split(/\s+/).filter(Boolean);
  return datasets.filter(dataset => dataset.level >= level && (!intent || dataset.intent === intent) &&
      (!commercial || dataset.capabilities.licensed) &&
      words.every(word => normalize([dataset.code, dataset.title, dataset.title_ja, dataset.keywords, dataset.definition].join(" ")).includes(word)))
    .sort((a, b) => b.level - a.level || a.id.localeCompare(b.id, "en"));
}
