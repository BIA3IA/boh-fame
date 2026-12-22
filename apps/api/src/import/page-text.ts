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

/** What each element holds, worked out once: looking down again from every level would take seconds on a hostile page. */
interface Holding {
  main: Set<El>;
  article: Set<El>;
  h1: Set<El>;
}

function holding(root: El): Holding {
  const held: Holding = { main: new Set(), article: new Set(), h1: new Set() };
  const walk = (el: El) => {
    for (const c of elements(el)) {
      walk(c);
      if (isMain(c) || held.main.has(c)) held.main.add(el);
      if (c.tag === "article" || held.article.has(c)) held.article.add(el);
      if (c.tag === "h1" || held.h1.has(c)) held.h1.add(el);
    }
  };
  walk(root);
  return held;
}

function isLeftOut(el: El, inMain: boolean, held: Holding): boolean {
  if (NOT_TEXT.has(el.tag) || NOT_TEXT_ROLES.has(roleOf(el))) return true;
  if (el.attrs.has("hidden") || el.attrs.get("aria-hidden")?.trim().toLowerCase() === "true") return true;
  if (el.tag === "dialog" && !el.attrs.has("open")) return true;
  if (HIDDEN_STYLE.test(el.attrs.get("style") ?? "")) return true;
  // In an article the header has the title and times, and an «aside» often the ingredients; around it they are logo, menu and links.
  if (el.tag === "header" || el.tag === "aside" || roleOf(el) === "complementary") return !inMain;
  // Some old sites wrap the whole page in a form.
  if (el.tag === "form") return !held.main.has(el) && !held.article.has(el) && !held.h1.has(el);
  const names = `${el.attrs.get("class") ?? ""} ${el.attrs.get("id") ?? ""}`.split(/\s+/);
  // A theme may name the whole page after its layout («sidebar»): what holds the main part
  // or the page's title is not a sidebar. An «article» does not count: each reader's comment may be one.
  if (isMain(el) || el.tag === "html" || el.tag === "body" || held.main.has(el) || held.h1.has(el)) return false;
  return names.some((n) => NOT_TEXT_NAMES.test(n));
}

/** Without what is left out, which leaves an empty text in its place: the words around it were apart (`spaced`). */
function visible(el: El, inMain: boolean, held: Holding): El {
  const children = el.children.flatMap((c): (string | El)[] => {
    if (typeof c === "string") return c ? [c] : [];
    const inside = inMain || isMain(c) || c.tag === "article";
    return isLeftOut(c, inside, held) ? [""] : [visible(c, inside, held)];
  });
  return { ...el, children };
}

const plain = (text: string) => decodeEntities(text).replace(/[\u200b-\u200d\u2060\ufeff\u00ad]/g, "");

/**
 * Pieces the page keeps apart only with its style («<span>4</span><span>30 min</span>») get a space, or
 * «4» and «30» would read as a 430 the page never says. Next to a digit always, also after a comma or a
 * point («1.» «30 g»); between two letters only from one element to another, so that «<b>F</b>arina»
 * stays a word. The characters compared are those the reader sees: entities decoded, invisible ones gone.
 */
function spaced(root: El): El {
  let last = "";
  let closed = false;
  let opened = false;
  const walk = (el: El): El => {
    opened = true;
    const children = el.children.map((c) => {
      // «fa<wbr>rina» is one word.
      if (typeof c !== "string") return c.tag === "wbr" ? c : walk(c);
      if (!c) {
        closed = opened = true;
        return c;
      }
      const seen = plain(c);
      if (!seen) return c;
      const first = seen[0]!;
      const words = /[\p{L}\p{N}]/u.test(last) && /[\p{L}\p{N}]/u.test(first) && ((closed && opened) || /\d/.test(last + first));
      const apart = (closed || opened) && (words || (/[.,]/.test(last) && /\d/.test(first)));
      last = seen.at(-1)!;
      closed = opened = false;
      return apart ? ` ${c}` : c;
    });
    closed = true;
    return { ...el, children };
  };
  return walk(root);
}

const read = (el: El) =>
  plain(textOf(spaced(el)))
    .replace(/[^\S\n]+/g, " ")
    .replace(/ *\n[ \n]*/g, "\n")
    .trim();

/** null when the page has nothing worth reading. Pure; run in the page's own thread (./page-worker.ts). */
export function pageText(html: string): string | null {
  // What is hidden goes first, or a hidden «main» would be taken for the page's.
  const parsed = parseHtml(html);
  const page = visible(parsed, false, holding(parsed));
  const longest = (found: El[]) => found.map(read).reduce((a, b) => (b.length > a.length ? b : a), "");
  const main = longest(find(page, isMain));
  const article = main.length >= LEAST_MAIN ? "" : longest(find(page, (el) => el.tag === "article"));
  const text = main.length >= LEAST_MAIN ? main : article.length >= LEAST_MAIN ? article : read(page);
  // Cut by us, a character may be left in half.
  return text.length >= LEAST_TEXT ? storable(text.slice(0, MAX_PAGE_TEXT)).trim() : null;
}
