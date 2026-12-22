import type { Json, Obj } from "./jsonld.ts";

/**
 * schema.org Recipe from microdata (`itemscope`, `itemtype`, `itemprop`): step 2 of the import
 * order (docs/algoritmi/import.md §3.1, spec §8.4 «altri dati strutturati»). Tried only when the
 * page has no JSON-LD recipe. A small, forgiving HTML reader builds the element tree; each
 * Recipe item becomes the same object shape JSON-LD gives, so `readRecipe` reads both alike.
 * Nothing is executed and nothing else is fetched. Text stays as written in the page (entities
 * included): `readRecipe` decodes it once, as it does for JSON-LD.
 */

export const MICRODATA_ADAPTER_VERSION = "microdata-2";

export interface El {
  tag: string;
  attrs: Map<string, string>;
  children: Array<El | string>;
}

const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
/** Their content is never markup we read. */
const SKIPPED = new Set(["script", "style", "template"]);
/** A new one of these closes an open one of the same kind, up to the boundary tags. */
const AUTO_CLOSE: Record<string, { same: string[]; boundary: string[] }> = {
  li: { same: ["li"], boundary: ["ul", "ol", "menu"] },
  dt: { same: ["dt", "dd"], boundary: ["dl"] },
  dd: { same: ["dt", "dd"], boundary: ["dl"] },
  option: { same: ["option"], boundary: ["select", "datalist"] },
  tr: { same: ["tr"], boundary: ["table", "thead", "tbody", "tfoot"] },
  td: { same: ["td", "th"], boundary: ["tr", "table"] },
  th: { same: ["td", "th"], boundary: ["tr", "table"] },
};
/** Opening one of these closes an open <p>. */
const CLOSES_P = new Set([
  "address", "article", "aside", "blockquote", "details", "div", "dl", "fieldset", "figcaption", "figure", "footer", "form",
  "h1", "h2", "h3", "h4", "h5", "h6", "header", "hr", "li", "main", "nav", "ol", "p", "pre", "section", "table", "ul",
]);
/** Ending one of these ends a line of text. */
const BLOCK = new Set([...CLOSES_P, "dd", "dt", "tr", "td", "th", "caption", "summary"]);

/** Deeper elements are read as part of their ancestor: no recursion runs away on a hostile page. */
const MAX_DEPTH = 256;
const MAX_ITEM_DEPTH = 8;

const ATTR = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;

function parseAttrs(raw: string): Map<string, string> {
  const attrs = new Map<string, string>();
  for (const m of raw.matchAll(ATTR)) {
    const name = m[1]!.toLowerCase();
    if (!attrs.has(name)) attrs.set(name, m[2] ?? m[3] ?? m[4] ?? "");
  }
  return attrs;
}

/**
 * End of a start tag: the first `>` outside a quoted value. As in browsers, a quote opens a value
 * only right after `=`: an apostrophe in an unquoted value (`data-a=l'olio`) is just a character.
 */
function tagEnd(html: string, from: number): number {
  let quote: string | null = null;
  let afterEquals = false;
  for (let i = from; i < html.length; i++) {
    const ch = html[i]!;
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === ">") return i;
    if ((ch === '"' || ch === "'") && afterEquals) quote = ch;
    if (ch === "=") afterEquals = true;
    else if (!/\s/.test(ch)) afterEquals = false;
  }
  return -1;
}

/** The element tree of an HTML page, the way a browser would roughly see it. */
export function parseHtml(html: string): El {
  const root: El = { tag: "#root", attrs: new Map(), children: [] };
  const stack: El[] = [root];
  const top = () => stack[stack.length - 1]!;
  const popTo = (i: number) => {
    stack.length = i;
  };
  const indexOf = (names: string[], boundary: string[]) => {
    for (let i = stack.length - 1; i > 0; i--) {
      if (names.includes(stack[i]!.tag)) return i;
      if (boundary.includes(stack[i]!.tag)) return -1;
    }
    return -1;
  };
  let pos = 0;
  while (pos < html.length) {
    const lt = html.indexOf("<", pos);
    if (lt === -1) {
      top().children.push(html.slice(pos));
      break;
    }
    if (lt > pos) top().children.push(html.slice(pos, lt));
    if (html.startsWith("<!--", lt)) {
      const end = html.indexOf("-->", lt + 4);
      pos = end === -1 ? html.length : end + 3;
      continue;
    }
    if (html[lt + 1] === "!" || html[lt + 1] === "?") {
      const end = html.indexOf(">", lt);
      pos = end === -1 ? html.length : end + 1;
      continue;
    }
    const end = /^<\/([a-zA-Z][\w:-]*)[^>]*>/.exec(html.slice(lt, lt + 200));
    if (end) {
      const name = end[1]!.toLowerCase();
      const i = indexOf([name], []);
      if (i > 0) popTo(i);
      pos = lt + end[0].length;
      continue;
    }
    const start = /^<([a-zA-Z][\w:-]*)/.exec(html.slice(lt, lt + 100));
    if (!start) {
      top().children.push("<");
      pos = lt + 1;
      continue;
    }
    const close = tagEnd(html, lt + start[0].length);
    // A tag (or a quoted value) still open at the end of the file is dropped, as browsers do.
    // Since a quote only opens after `=`, an apostrophe in text or in an unquoted value no
    // longer gets here; reading on from every `<` instead would be quadratic.
    if (close === -1) break;
    const tag = start[1]!.toLowerCase();
    const rawAttrs = html.slice(lt + start[0].length, close);
    pos = close + 1;
    if (SKIPPED.has(tag)) {
      const closing = new RegExp(`</${tag}`, "gi");
      closing.lastIndex = pos;
      const endTag = closing.exec(html)?.index ?? -1;
      const after = endTag === -1 ? -1 : html.indexOf(">", endTag);
      pos = after === -1 ? html.length : after + 1;
      continue;
    }
    const rule = AUTO_CLOSE[tag];
    if (rule) {
      const i = indexOf(rule.same, rule.boundary);
      if (i > 0) popTo(i);
    }
    if (CLOSES_P.has(tag) && top().tag === "p") stack.pop();
    const el: El = { tag, attrs: parseAttrs(rawAttrs), children: [] };
    if (stack.length > MAX_DEPTH) continue;
    top().children.push(el);
    if (!VOID.has(tag) && !rawAttrs.trimEnd().endsWith("/")) stack.push(el);
  }
  return root;
}

/**
 * Text of an element: spaces collapsed as a browser shows them, a line break after each block.
 * Entities stay as written (the reader decodes them once); a stray `<` or `>` in the text is
 * escaped, so it is not taken for a tag later («Forno a < 180 gradi»).
 */
export function textOf(el: El): string {
  const out: string[] = [];
  const walk = (node: El | string) => {
    if (typeof node === "string") {
      out.push(node.replace(/\s+/g, " ").replace(/</g, "&lt;").replace(/>/g, "&gt;"));
      return;
    }
    if (node.tag === "br") {
      out.push("\n");
      return;
    }
    for (const c of node.children) walk(c);
    if (BLOCK.has(node.tag)) out.push("\n");
  };
  walk(el);
  return out
    .join("")
    .replace(/ *\n */g, "\n")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

const words = (v: string | undefined) => (v ?? "").split(/\s+/).filter(Boolean);
const schemaType = (t: string) => t.replace(/^(?:https?:\/\/schema\.org\/|schema:)/i, "");
const isItem = (el: El) => el.attrs.has("itemscope");
const isRecipe = (el: El) => isItem(el) && words(el.attrs.get("itemtype")).some((t) => schemaType(t) === "Recipe");

const URL_PROPERTY: Record<string, string> = {
  a: "href", area: "href", link: "href",
  audio: "src", embed: "src", iframe: "src", img: "src", source: "src", track: "src", video: "src",
  object: "data",
};

/** The value of a property element (HTML microdata, «values»). */
function valueOf(el: El, depth: number): Json {
  if (isItem(el)) return depth < MAX_ITEM_DEPTH ? readItem(el, depth + 1) : null;
  if (el.tag === "meta") return el.attrs.get("content") ?? "";
  const attr = URL_PROPERTY[el.tag];
  if (attr) return el.attrs.get(attr) ?? "";
  if (el.tag === "data" || el.tag === "meter") return el.attrs.get("value") ?? "";
  if (el.tag === "time" && el.attrs.has("datetime")) return el.attrs.get("datetime")!;
  return textOf(el);
}

/** One item, as the object JSON-LD would give: `@type`, `@id` and one key per property. */
function readItem(item: El, depth: number): Obj {
  const props = new Map<string, Json[]>();
  const types = words(item.attrs.get("itemtype"));
  const visit = (el: El) => {
    for (const child of el.children) {
      if (typeof child === "string") continue;
      const names = words(child.attrs.get("itemprop"));
      if (names.length) {
        const value = valueOf(child, depth);
        for (const name of names) {
          const values = props.get(name);
          if (values) values.push(value);
          else props.set(name, [value]);
        }
      }
      // A nested item's properties are its own.
      if (!isItem(child)) visit(child);
    }
  };
  visit(item);
  const obj: Obj = {};
  if (types.length) obj["@type"] = types.length === 1 ? types[0]! : types;
  const itemId = item.attrs.get("itemid");
  if (itemId) obj["@id"] = itemId;
  for (const [name, values] of props) obj[name] = values.length === 1 ? values[0]! : values;
  return obj;
}

/** Every Recipe item of the page, in document order. A recipe inside a recipe is part of it. */
export function extractMicrodataRecipes(html: string): Obj[] {
  if (!/\bitemscope\b/i.test(html)) return [];
  const out: Obj[] = [];
  const pending: El[] = [parseHtml(html)];
  while (pending.length) {
    const el = pending.pop()!;
    if (isRecipe(el)) {
      out.push(readItem(el, 0));
      continue;
    }
    for (let i = el.children.length - 1; i >= 0; i--) {
      const c = el.children[i]!;
      if (typeof c !== "string") pending.push(c);
    }
  }
  return out;
}
