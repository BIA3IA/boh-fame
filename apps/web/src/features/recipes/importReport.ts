import type { ImportItem } from "@boh/contracts";

/** The «Importa» page's report and paste helpers (docs/algoritmi/import.md §4), without React. */

export type Outcome =
  | "queued"
  | "running"
  | "ready"
  | "imported"
  | "yours"
  | "inCatalog"
  | "repeated"
  | "notLink"
  | "notImportable"
  | "titleOnly"
  | "failed"
  | "cancelled"
  | "discarded";

/** One outcome per report row (docs/algoritmi/import.md §4.2). */
export function outcomeOf(item: Pick<ImportItem, "status" | "errorCode" | "sourceName">): Outcome {
  switch (item.status) {
    case "duplicate":
      return item.errorCode === "DUPLICATE_IN_BATCH" ? "repeated" : item.errorCode === "DUPLICATE_RECIPE" ? "inCatalog" : "yours";
    case "failed":
      if (item.errorCode === "VALIDATION_FAILED") return "notLink";
      // Only title and image: no recipe to read, a bookmark to propose (import.md §3.1, §3.3).
      if (item.errorCode === "TITLE_ONLY") return "titleOnly";
      // The site, not the page: suspended, or not in the registry. A known site that refused a
      // page, or a TikTok link that is not a video, is a failure of that page.
      if (item.errorCode === "SOURCE_DISABLED" || (item.errorCode === "UNSUPPORTED_SOURCE" && !item.sourceName)) return "notImportable";
      return "failed";
    case "cancelled":
      // «Non la voglio» after reading it (import.md §4.3), not «Ferma quelle in coda».
      return item.errorCode === "DISCARDED" ? "discarded" : "cancelled";
    default:
      return item.status;
  }
}

/** Singular and plural of each count in the report's first line, in this order. */
const COUNT_WORDS: Array<[Outcome | "pending", string, string]> = [
  ["pending", "in coda", "in coda"],
  ["ready", "pronta", "pronte"],
  ["imported", "salvata", "salvate"],
  ["yours", "già tua", "già tue"],
  ["inCatalog", "già nel catalogo", "già nel catalogo"],
  ["repeated", "ripetuta", "ripetute"],
  ["notLink", "non è un link", "non sono link"],
  ["notImportable", "non importabile", "non importabili"],
  ["titleOnly", "solo titolo", "solo titolo"],
  ["failed", "non riuscita", "non riuscite"],
  ["cancelled", "fermata", "fermate"],
  ["discarded", "scartata", "scartate"],
];

/** «12 link: 8 pronte, 2 già nel catalogo, 1 non importabile, 1 non riuscita». */
export function reportCounts(items: Array<Pick<ImportItem, "status" | "errorCode" | "sourceName">>): { total: string; parts: Array<{ key: string; text: string }> } {
  const n = new Map<string, number>();
  for (const i of items) {
    const o = outcomeOf(i);
    const key = o === "queued" || o === "running" ? "pending" : o;
    n.set(key, (n.get(key) ?? 0) + 1);
  }
  return {
    total: `${items.length} link`,
    parts: COUNT_WORDS.filter(([k]) => n.get(k)).map(([k, one, many]) => ({ key: k, text: `${n.get(k)} ${n.get(k) === 1 ? one : many}` })),
  };
}

/** Every link in a paste: split on spaces and line breaks, and where the browser glued two together. */
export function splitLinks(text: string): string[] {
  return text
    .split(/\s+/)
    .flatMap((w) => w.split(/(?=https?:\/\/)/i))
    .map((w) => w.trim())
    .filter(Boolean);
}

/**
 * Lines of the box: one per pasted link, blank lines left out (the report has one row each).
 * A line holding several links (from a chat, or glued by the browser) counts as several.
 */
export function pastedLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .flatMap((l) => ((l.match(/https?:\/\//gi)?.length ?? 0) > 1 ? splitLinks(l) : [l]));
}
