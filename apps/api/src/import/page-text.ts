import { decodeEntities } from "./jsonld.ts";
import { type El, parseHtml, textOf } from "./microdata.ts";
import { storable } from "./text.ts";

/**
 * What a person reads in the main part of a page, as plain text: the only thing of a page an AI may
 * get (docs/algoritmi/import.md §3.2). No markup, scripts, images, menus, comments of the readers, nor
 * anything the page hides: text nobody sees is where instructions for an AI would be.
 */

export const MAX_PAGE_TEXT = 12_000;
/** Less than this is not a recipe: not worth asking, since the person pays. */
const LEAST_TEXT = 80;
/** A main part with less than this is a shell: the page keeps its text elsewhere. */
const LEAST_MAIN = 200;

const NOT_TEXT = new Set([
  "head", "title", "nav", "footer", "button", "select", "datalist", "textarea", "noscript", "iframe", "object", "svg", "math",
  "canvas", "audio", "video", "picture", "map",
]);
const NOT_TEXT_ROLES = new Set(["navigation", "banner", "contentinfo", "search", "menu", "menubar", "dialog", "alertdialog"]);
/** Whole names of a class or an id, never pieces of them: a recipe's own «menu» or «reviewed» stays. */
const NOT_TEXT_NAMES =
  /^(?:(?:wp-block-|post-|article-|blog-|user-|reader-)?(?:comments?|reviews)(?:-(?:area|section|list|wrapper|container|form|respond|template|thread))?|commentlist|commenti|respond|disqus_thread|fb-comments|sidebar|breadcrumbs?|navbar|navigation|cookie-(?:banner|notice|consent|bar)|sr-only|visually-hidden|screen-reader-text)$/i;
const HIDDEN_STYLE = /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)/i;

const elements = (el: El) => el.children.filter((c): c is El => typeof c !== "string");
const roleOf = (el: El) => (el.attrs.get("role") ?? "").trim().toLowerCase();

function find(el: El, wanted: (el: El) => boolean, found: El[] = []): El[] {
  for (const child of elements(el)) {
    if (wanted(child)) found.push(child);
    else find(child, wanted, found);
  }
  return found;
}

const isMain = (el: El) => el.tag === "main" || roleOf(el) === "main";

function isLeftOut(el: El, inMain: boolean): boolean {
  if (NOT_TEXT.has(el.tag) || NOT_TEXT_ROLES.has(roleOf(el))) return true;
  if (el.attrs.has("hidden") || el.attrs.get("aria-hidden")?.trim().toLowerCase() === "true") return true;
  if (el.tag === "dialog" && !el.attrs.has("open")) return true;
  if (HIDDEN_STYLE.test(el.attrs.get("style") ?? "")) return true;
  // In an article the header has the title and times, and an «aside» often the ingredients; around it they are logo, menu and links.
  if (el.tag === "header" || el.tag === "aside" || roleOf(el) === "complementary") return !inMain;
  // Some old sites wrap the whole page in a form.
  if (el.tag === "form") return find(el, (x) => isMain(x) || x.tag === "article" || x.tag === "h1").length === 0;
  const names = `${el.attrs.get("class") ?? ""} ${el.attrs.get("id") ?? ""}`.split(/\s+/);
  return names.some((n) => NOT_TEXT_NAMES.test(n));
}

function visible(el: El, inMain: boolean): El {
  const children = el.children.flatMap((c): (string | El)[] => {
    if (typeof c === "string") return [c];
    const inside = inMain || isMain(c) || c.tag === "article";
    return isLeftOut(c, inside) ? [] : [visible(c, inside)];
  });
  return { ...el, children };
}

const read = (el: El) =>
  decodeEntities(textOf(el))
    .replace(/[\u200b-\u200d\u2060\ufeff\u00ad]/g, "")
    .replace(/[^\S\n]+/g, " ")
    .replace(/ *\n[ \n]*/g, "\n")
    .trim();

/** null when the page has nothing worth reading. Pure; run in the page's own thread (./page-worker.ts). */
export function pageText(html: string): string | null {
  // What is hidden goes first, or a hidden «main» would be taken for the page's.
  const page = visible(parseHtml(html), false);
  const longest = (found: El[]) => found.map(read).reduce((a, b) => (b.length > a.length ? b : a), "");
  const main = longest(find(page, isMain));
  const article = main.length >= LEAST_MAIN ? "" : longest(find(page, (el) => el.tag === "article"));
  const text = main.length >= LEAST_MAIN ? main : article.length >= LEAST_MAIN ? article : read(page);
  // Cut by us, a character may be left in half.
  return text.length >= LEAST_TEXT ? storable(text.slice(0, MAX_PAGE_TEXT)).trim() : null;
}
