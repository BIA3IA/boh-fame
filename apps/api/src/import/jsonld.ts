/**
 * schema.org Recipe extraction from JSON-LD (spec §8.4, step 1). JSON-LD is read
 * as data with JSON.parse and never executed. Handles single objects, arrays,
 * `@graph`, multiple `@type` values, HowToSection / HowToStep / ItemList / plain
 * strings, and HTML inside text fields (tags stripped, entities decoded).
 * A page without a JSON-LD recipe is read again for microdata (./microdata.ts),
 * which gives the same object shape (docs/algoritmi/import.md §3.1).
 */

import { extractMicrodataRecipes } from "./microdata.ts";

/** jsonld-3 (22/12/2026): every photo number taken out of the steps (packages/domain/src/step-markers.ts); jsonld-2 left many. */
export const JSONLD_ADAPTER_VERSION = "jsonld-3";

export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
export type Obj = { [k: string]: Json };

export interface ExtractedStep {
  section: string | null;
  text: string;
}

/** Fields as found in the page, cleaned to plain text but not yet interpreted. */
export interface ExtractedRecipe {
  id: string | null;
  title: string | null;
  description: string | null;
  author: string | null;
  imageUrl: string | null;
  url: string | null;
  yieldCandidates: string[];
  prepTime: string | null;
  cookTime: string | null;
  totalTime: string | null;
  ingredients: string[];
  steps: ExtractedStep[];
  categories: string[];
  cuisines: string[];
  keywords: string[];
  diets: string[];
}

// ---------------------------------------------------------------------------
// Text cleanup
// ---------------------------------------------------------------------------

const NAMED: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", hellip: "…", rsquo: "’", lsquo: "‘",
  rdquo: "”", ldquo: "“", laquo: "«", raquo: "»", deg: "°", frac12: "½", frac14: "¼", frac34: "¾", times: "×", middot: "·",
  agrave: "à", aacute: "á", egrave: "è", eacute: "é", igrave: "ì", iacute: "í", ograve: "ò", oacute: "ó", ugrave: "ù", uacute: "ú",
  Agrave: "À", Egrave: "È", Eacute: "É", Igrave: "Ì", Ograve: "Ò", Ugrave: "Ù", ccedil: "ç", ntilde: "ñ", euro: "€", copy: "©", reg: "®", trade: "™",
};

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z][a-z0-9]{1,8});/gi, (m, body: string) => {
    if (body[0] === "#") {
      const code = body[1] === "x" || body[1] === "X" ? Number.parseInt(body.slice(2), 16) : Number.parseInt(body.slice(1), 10);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return "�";
      return String.fromCodePoint(code);
    }
    return NAMED[body] ?? m;
  });
}

/** HTML fragment → plain text lines. Block tags become line breaks; every other tag is dropped. */
export function htmlToText(input: string): string {
  return decodeEntities(
    input
      .replace(/<\s*(script|style)\b[\s\S]*?<\s*\/\s*\1\s*>/gi, " ")
      .replace(/<\s*br\s*\/?\s*>/gi, "\n")
      .replace(/<\s*\/\s*(p|li|div|h[1-6]|tr)\s*>/gi, "\n")
      .replace(/<[^>]*>/g, ""),
  )
    .replace(/[ \t \f\v]+/g, " ")
    .replace(/ *\n */g, "\n")
    .trim();
}

const oneLine = (s: string) => htmlToText(s).replace(/\s+/g, " ").trim();

function str(v: Json | undefined): string | null {
  if (typeof v === "string") return oneLine(v) || null;
  if (typeof v === "number") return String(v);
  return null;
}

function list(v: Json | undefined): Json[] {
  if (v === undefined || v === null) return [];
  return Array.isArray(v) ? v : [v];
}

function isObj(v: Json | undefined): v is Obj {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function typesOf(node: Obj): string[] {
  return list(node["@type"])
    .filter((t): t is string => typeof t === "string")
    .map((t) => t.replace(/^(?:https?:\/\/schema\.org\/|schema:)/i, ""));
}

// ---------------------------------------------------------------------------
// Finding blocks and recipes
// ---------------------------------------------------------------------------

const LD_SCRIPT = /<script\b[^>]*\btype\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script\s*>/gi;

function parseJson(raw: string): Json | undefined {
  const text = raw.replace(/^\s*(?:<!--|<!\[CDATA\[)/, "").replace(/(?:-->|\]\]>)\s*$/, "");
  try {
    return JSON.parse(text) as Json;
  } catch {
    try {
      // Raw control characters inside strings are a common publishing mistake.
      return JSON.parse(text.replace(/[\u0000-\u001f]+/g, " ")) as Json;
    } catch {
      return undefined;
    }
  }
}

/** Every parseable JSON-LD block of a page, or the document itself when it is JSON. */
export function extractJsonLdBlocks(body: string, contentType: string | null): Json[] {
  const mime = (contentType ?? "").split(";")[0]!.trim().toLowerCase();
  if (mime === "application/ld+json" || mime === "application/json") {
    const doc = parseJson(body);
    return doc === undefined ? [] : [doc];
  }
  const out: Json[] = [];
  for (const m of body.matchAll(LD_SCRIPT)) {
    const parsed = parseJson(m[1]!);
    if (parsed !== undefined) out.push(parsed);
  }
  return out;
}

const CONTAINER_KEYS = ["@graph", "mainEntity", "mainEntityOfPage", "itemListElement", "item", "hasPart", "about"];

/** Recipe nodes in document order, deduplicated by @id. Never descends into a recipe. */
export function findRecipeNodes(blocks: Json[]): Obj[] {
  const out: Obj[] = [];
  const seen = new Set<string>();
  const walk = (node: Json | undefined, depth: number) => {
    if (depth > 8 || node === undefined || node === null) return;
    if (Array.isArray(node)) {
      for (const n of node) walk(n, depth + 1);
      return;
    }
    if (!isObj(node)) return;
    if (typesOf(node).includes("Recipe")) {
      const id = typeof node["@id"] === "string" ? node["@id"] : JSON.stringify(node).slice(0, 2000);
      if (!seen.has(id)) {
        seen.add(id);
        out.push(node);
      }
      return;
    }
    for (const k of CONTAINER_KEYS) walk(node[k], depth + 1);
  };
  for (const b of blocks) walk(b, 0);
  return out;
}

export function canonicalLinkHref(html: string): string | null {
  for (const m of html.matchAll(/<link\b[^>]*>/gi)) {
    const tag = m[0];
    if (!/\brel\s*=\s*["']?canonical["'\s>]/i.test(tag)) continue;
    const href = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag);
    const value = href?.[1] ?? href?.[2] ?? href?.[3];
    if (value) return decodeEntities(value.trim());
  }
  return null;
}

// ---------------------------------------------------------------------------
// Reading one recipe
// ---------------------------------------------------------------------------

function names(v: Json | undefined): string[] {
  return list(v)
    .map((x) => (isObj(x) ? str(x.name) : str(x)))
    .filter((x): x is string => !!x);
}

function absoluteHttps(value: string | null, base: URL): string | null {
  if (!value) return null;
  try {
    // Microdata attributes come as written in the page (`?w=1&amp;h=2`).
    const u = new URL(decodeEntities(value).trim(), base);
    return u.protocol === "https:" && u.href.length <= 2048 ? u.href : null;
  } catch {
    return null;
  }
}

function firstImage(v: Json | undefined, base: URL): string | null {
  for (const x of list(v)) {
    const raw = isObj(x) ? (typeof x.url === "string" ? x.url : typeof x.contentUrl === "string" ? x.contentUrl : null) : typeof x === "string" ? x : null;
    const u = absoluteHttps(raw, base);
    if (u) return u;
  }
  return null;
}

function positionOf(v: Json): number | null {
  if (!isObj(v)) return null;
  const p = v.position;
  const n = typeof p === "number" ? p : typeof p === "string" ? Number(p) : Number.NaN;
  return Number.isFinite(n) ? n : null;
}

/** Keeps the published order; uses `position` only when every element has one. */
function ordered(items: Json[]): Json[] {
  const positions = items.map(positionOf);
  if (items.length < 2 || positions.some((p) => p === null)) return items;
  return items
    .map((item, i) => ({ item, i, p: positions[i]! }))
    .sort((a, b) => a.p - b.p || a.i - b.i)
    .map((x) => x.item);
}

function splitSteps(text: string): string[] {
  return htmlToText(text)
    .split(/\n+/)
    .map((t) => t.replace(/^\s*(?:\d{1,2}[.)]|[-•*])\s+/, "").trim())
    .filter(Boolean);
}

function readInstructions(v: Json | undefined, section: string | null, out: ExtractedStep[], depth = 0): void {
  if (v === undefined || v === null || depth > 6) return;
  if (typeof v === "string") {
    for (const text of splitSteps(v)) out.push({ section, text });
    return;
  }
  if (Array.isArray(v)) {
    for (const x of ordered(v)) readInstructions(x, section, out, depth + 1);
    return;
  }
  if (!isObj(v)) return;
  const types = typesOf(v);
  if (types.includes("HowToSection")) {
    readInstructions(v.itemListElement ?? v.steps, str(v.name) ?? section, out, depth + 1);
    return;
  }
  if (types.includes("ItemList")) {
    readInstructions(v.itemListElement, section, out, depth + 1);
    return;
  }
  if (typeof v.text === "string") {
    for (const text of splitSteps(v.text)) out.push({ section, text });
    return;
  }
  if (v.itemListElement !== undefined) {
    readInstructions(v.itemListElement, section, out, depth + 1);
    return;
  }
  if (v.item !== undefined) {
    readInstructions(v.item, section, out, depth + 1);
    return;
  }
  const fallback = str(v.name) ?? str(v.description);
  if (fallback) out.push({ section, text: fallback });
}

function words(v: Json | undefined): string[] {
  return list(v)
    .flatMap((x) => (typeof x === "string" ? x.split(",") : isObj(x) ? [str(x.name) ?? ""] : []))
    .map((x) => oneLine(x))
    .filter(Boolean);
}

export function readRecipe(node: Obj, base: URL): ExtractedRecipe {
  const ingredientsRaw = list(node.recipeIngredient ?? node.ingredients);
  const ingredients = ingredientsRaw
    .flatMap((x) => (typeof x === "string" ? htmlToText(x).split(/\n+/) : isObj(x) ? [str(x.name) ?? str(x.text) ?? ""] : []))
    .map((x) => x.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  const steps: ExtractedStep[] = [];
  readInstructions(node.recipeInstructions, null, steps);
  const mainEntity = node.mainEntityOfPage;
  const said = isObj(mainEntity) ? str(mainEntity["@id"]) : str(mainEntity);
  // Some sites write «True» here: as an address it would be the same one for all their recipes.
  const pageId = said && !/^(?:true|false)$/i.test(said) ? said : null;
  return {
    id: typeof node["@id"] === "string" ? decodeEntities(node["@id"]) : null,
    title: str(node.name) ?? str(node.headline),
    description: str(node.description),
    author: names(node.author).join(", ") || null,
    imageUrl: firstImage(node.image ?? node.thumbnailUrl, base),
    url: absoluteHttps(str(node.url) ?? pageId, base),
    yieldCandidates: list(node.recipeYield ?? node.yield)
      .map((x) => (typeof x === "number" ? String(x) : str(x)))
      .filter((x): x is string => !!x),
    prepTime: str(node.prepTime),
    cookTime: str(node.cookTime) ?? str(node.performTime),
    totalTime: str(node.totalTime),
    ingredients,
    steps,
    categories: words(node.recipeCategory),
    cuisines: words(node.recipeCuisine),
    keywords: words(node.keywords),
    diets: list(node.suitableForDiet)
      .map((x) => (typeof x === "string" ? x : isObj(x) ? (str(x["@id"]) ?? str(x.name) ?? "") : ""))
      .map((x) => x.replace(/^(?:https?:\/\/schema\.org\/|schema:)/i, ""))
      .filter(Boolean),
  };
}

// ---------------------------------------------------------------------------
// Page → one recipe, or a classified reason why not
// ---------------------------------------------------------------------------

/** Where the recipe was read: JSON-LD first, microdata only when JSON-LD has none (import.md §3.1). */
export type StructuredFormat = "jsonld" | "microdata";

export type PageExtraction =
  | { kind: "ok"; recipe: ExtractedRecipe; canonicalCandidates: string[]; format: StructuredFormat }
  | { kind: "none" }
  | { kind: "multiple"; count: number };

const TRACKING = /^(?:utm_[a-z]+|fbclid|gclid|dclid|msclkid|yclid|mc_cid|mc_eid|igshid|_ga|_gl|ref_src)$/i;

/** Lowercase host, no fragment, no default port, no known tracking parameters (spec §8.6). */
export function normalizePageUrl(input: string | URL): string {
  const u = new URL(typeof input === "string" ? input : input.href);
  u.hash = "";
  u.hostname = u.hostname.toLowerCase().replace(/\.$/, "");
  if ((u.protocol === "https:" && u.port === "443") || (u.protocol === "http:" && u.port === "80")) u.port = "";
  for (const k of [...u.searchParams.keys()]) if (TRACKING.test(k)) u.searchParams.delete(k);
  return u.href;
}

const sameRecipePage = (candidate: string | null, page: string) => {
  if (!candidate) return false;
  try {
    return normalizePageUrl(candidate) === page;
  } catch {
    return false;
  }
};

/**
 * Picks the page's own recipe. Several recipes (e.g. a sidebar of suggestions)
 * are only resolved when exactly one of them declares this page as its URL;
 * otherwise the caller reports MULTIPLE_RECIPES instead of taking the first.
 */
export function extractRecipeFromPage(body: string, contentType: string | null, finalUrl: URL): PageExtraction {
  let format: StructuredFormat = "jsonld";
  let nodes = findRecipeNodes(extractJsonLdBlocks(body, contentType));
  // The first that finds a recipe wins: microdata is read only when JSON-LD has none.
  if (nodes.length === 0 && isHtml(contentType)) {
    nodes = extractMicrodataRecipes(body);
    format = "microdata";
  }
  if (nodes.length === 0) return { kind: "none" };
  const recipes = nodes.map((n) => readRecipe(n, finalUrl));
  const link = canonicalLinkHref(body);
  const pageUrls = [link, finalUrl.href].filter((x): x is string => !!x).map((x) => {
    try {
      return normalizePageUrl(new URL(x, finalUrl));
    } catch {
      return null;
    }
  });
  let chosen: ExtractedRecipe | undefined;
  if (recipes.length === 1) chosen = recipes[0];
  else {
    const matching = recipes.filter((r) => pageUrls.some((p) => p && (sameRecipePage(r.url, p) || sameRecipePage(r.id, p))));
    if (matching.length !== 1) return { kind: "multiple", count: recipes.length };
    chosen = matching[0];
  }
  let linkUrl: string | null = null;
  try {
    linkUrl = link ? new URL(link, finalUrl).href : null;
  } catch {
    linkUrl = null;
  }
  const canonicalCandidates = [linkUrl, chosen!.url, finalUrl.href].filter((x): x is string => !!x);
  return { kind: "ok", recipe: chosen!, canonicalCandidates, format };
}

/** An HTML page (not a JSON document): the only kind with microdata or a <title>. */
export function isHtml(contentType: string | null): boolean {
  const mime = (contentType ?? "").split(";")[0]!.trim().toLowerCase();
  return mime !== "application/ld+json" && mime !== "application/json";
}
