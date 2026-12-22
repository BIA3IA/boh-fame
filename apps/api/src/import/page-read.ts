import { buildDraft, type DraftContent, MICRODATA_ORIGIN } from "./draft.ts";
import { type ExtractedRecipe, extractRecipeFromPage, isHtml, type StructuredFormat } from "./jsonld.ts";
import { type PageMeta, readPageMeta } from "./page-meta.ts";
import { pageText } from "./page-text.ts";

/** What a page has for us (docs/algoritmi/import.md §3.1): JSON-LD, then microdata, then only title and image. */
export type PageRead =
  | { kind: "recipe"; format: StructuredFormat; recipe: ExtractedRecipe; canonicalCandidates: string[]; draft: DraftContent }
  /** `text`: what a person reads in the page, for the AI (§3.2). null when there is too little, or for sites it is never for. */
  | { kind: "title"; meta: PageMeta; text: string | null }
  | { kind: "none" }
  | { kind: "multiple" }
  | { kind: "unreadable" }
  | { kind: "too_heavy" };

/** Well above what a draft keeps (RecipeLimits): what is over is not a recipe, and would be stored with the draft. */
const MOST = { items: 200, text: 8_000, whole: 300_000, addresses: 10 };

function trimmed<T>(value: T): T {
  if (typeof value === "string") return value.slice(0, MOST.text) as T;
  if (Array.isArray(value)) return value.slice(0, MOST.items).map(trimmed) as T;
  if (value !== null && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, trimmed(v)])) as T;
  return value;
}

/** Pure: no network, no database. `trim` for pages of sites nobody checked. */
export function readPage(body: string, contentType: string | null, url: URL, trim = false): PageRead {
  const extraction = extractRecipeFromPage(body, contentType, url);
  if (extraction.kind === "multiple") return { kind: "multiple" };
  if (extraction.kind === "none") {
    const meta = isHtml(contentType) ? readPageMeta(body, url) : null;
    if (meta && trim) meta.canonicalCandidates = meta.canonicalCandidates.slice(0, MOST.addresses);
    return meta ? { kind: "title", meta, text: trim ? pageText(body) : null } : { kind: "none" };
  }
  const recipe = trim ? trimmed(extraction.recipe) : extraction.recipe;
  try {
    const draft = buildDraft(recipe, extraction.format === "microdata" ? MICRODATA_ORIGIN : undefined);
    // Each piece is short, but many together are no recipe: nobody would read it, and we would store it.
    if (trim && JSON.stringify([recipe, draft]).length > MOST.whole) return { kind: "too_heavy" };
    const canonicalCandidates = trim ? extraction.canonicalCandidates.slice(0, MOST.addresses) : extraction.canonicalCandidates;
    return { kind: "recipe", format: extraction.format, recipe, canonicalCandidates, draft };
  } catch {
    return { kind: "unreadable" };
  }
}
