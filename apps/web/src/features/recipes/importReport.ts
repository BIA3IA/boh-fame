import type { ImportItem, ImportToCheck } from "@boh/contracts";
import { cap } from "../../lib/text.ts";
import { authorBeside } from "./attribution.ts";

/** The «Importa» page's rows, report and paste helpers (docs/algoritmi/import.md §4), without React. */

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
  | "discarded"
  | "dismissed";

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
      // «Non la voglio» after reading it (import.md §4.3), «Toglila» on a failure; else «Ferma».
      return item.errorCode === "DISCARDED" ? "discarded" : item.errorCode === "DISMISSED" ? "dismissed" : "cancelled";
    default:
      return item.status;
  }
}

/** Links whose page is already a recipe: the same words in the list and in the report. */
export const ALREADY = {
  imported: "Salvata",
  yours: "È già tra le tue ricette, uguale",
  inCatalog: "Già nel catalogo · qualcuno l'ha importata prima di te",
} as const;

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
  ["dismissed", "tolta", "tolte"],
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

const urlOf = (item: Pick<ImportItem, "url">): URL | null => {
  try {
    return new URL(item.url);
  } catch {
    return null;
  }
};

/** «https://vm.tiktok.com/ZN…» without what every link has. */
const shortUrl = (u: URL) => `${u.hostname.replace(/^www\./, "")}${u.pathname === "/" ? "" : u.pathname}`;

/** «@cuoca.di.prova», from the address of a video. */
const handleOf = (u: URL | null) => u?.pathname.match(/^\/(@[\w.-]+)/)?.[1] ?? null;

/**
 * What a row is called: its title, else what its address says («…/Parmigiana-di-melanzane.html»),
 * else the address. A bookmark's title wins: for a site we do not read it is the only one.
 */
export function rowTitle(item: Pick<ImportItem, "url" | "title" | "bookmarkTitle">): string {
  const named = item.bookmarkTitle ?? item.title;
  if (named) return named;
  const u = urlOf(item);
  if (!u) return item.url;
  const handle = handleOf(u);
  if (handle) return `Video di ${handle}`;
  try {
    const last = decodeURIComponent(u.pathname.split("/").filter(Boolean).at(-1) ?? "");
    // A page's own number at the end («…-12345.html») is not part of its name.
    const words = last.replace(/\.html?$/i, "").replace(/[-_\s]+/g, " ").replace(/ \d{4,}$/, "").trim();
    // Only words somebody wrote: a code («ZN8xk2») or a number alone says less than the address.
    if (/^[\p{L}\d' ]+$/u.test(words) && /(^| )\p{L}{3,}( |$)/u.test(words) && (words.includes(" ") || /\.html?$/i.test(last))) return cap(words);
  } catch {
    // A malformed escape: the address as it is.
  }
  return shortUrl(u);
}

/** Where a row comes from: «GialloZafferano», «TikTok · @cuoca.di.prova», «blog.example». Nothing for a line that is no link. */
export function rowSource(item: Pick<ImportItem, "url" | "sourceName"> & Partial<Pick<ImportToCheck, "author">>): string[] {
  const u = urlOf(item);
  if (!u) return [];
  const by = handleOf(u) ?? (/(^|\.)tiktok\.com$/.test(u.hostname) ? item.author : null);
  const source = item.sourceName ?? u.hostname.replace(/^www\./, "");
  const author = authorBeside(source, by);
  return author ? [source, author] : [source];
}

/**
 * Why a page was not read, without the ways out at the end of the sentence («…Puoi inserirla a
 * mano.»): for a row whose buttons are those ways out.
 */
export const withoutWaysOut = (message: string): string => message.replace(/(?:[.:]|, e) puoi [^.]*\.$/i, ".");

/** «2 ingredienti da confermare»: what a draft still needs, or that nothing is missing. */
export function draftState(row: Pick<ImportToCheck, "ingredientLines" | "ingredientsToConfirm" | "updatesExisting">): { text: string; open: boolean } {
  const n = row.ingredientsToConfirm;
  const open = row.ingredientLines === 0 || !!n;
  const text = row.ingredientLines === 0 ? "Mancano gli ingredienti" : n ? `${n} ${n === 1 ? "ingrediente" : "ingredienti"} da confermare` : n === 0 ? "Ingredienti tutti riconosciuti" : "Pronta da controllare";
  return { text: row.updatesExisting ? `${text} · aggiorna una ricetta che hai già` : text, open };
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

/**
 * What the field takes from a paste: one link per line. Around a link, the words of the message it
 * came with («Guarda il video di…») are left out; a line without links stays as it is.
 */
export function linesToPaste(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .flatMap((l) => {
      const links = splitLinks(l).filter((w) => /^https?:\/\//i.test(w));
      return links.length ? links : [l];
    });
}
