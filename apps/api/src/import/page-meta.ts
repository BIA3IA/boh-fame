import { Limits } from "@boh/contracts";
import { decodeEntities } from "./jsonld.ts";
import { type El, parseHtml, textOf } from "./microdata.ts";

/**
 * The last step of the import order (docs/algoritmi/import.md §3.1, step 5): when the page has
 * no recipe we can read, only its title and image from the metadata, for a bookmark (§3.3).
 * Read from the page already fetched, with the same HTML reader as microdata (quotes, comments
 * and scripts handled); nothing else is opened, and the image is only linked.
 */

export const PAGE_META_ADAPTER_VERSION = "page-meta-1";

export interface PageMeta {
  title: string;
  /** Absolute https address, as the page declares it (any host: it is only linked). */
  imageUrl: string | null;
  /** og:url and <link rel=canonical>, as written (the caller keeps the ones on the source). */
  canonicalCandidates: string[];
}

function absoluteHttps(value: string | undefined, base: URL): string | null {
  if (!value) return null;
  try {
    const u = new URL(value, base);
    return u.protocol === "https:" && u.href.length <= 2048 ? u.href : null;
  } catch {
    return null;
  }
}

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

/** Title (og:title, twitter:title, then <title>), image (og:image, twitter:image), canonical candidates. */
export function readPageMeta(html: string, base: URL): PageMeta | null {
  const meta = new Map<string, string>();
  const canonicals: string[] = [];
  let titleTag: string | null = null;
  // Document order; the first value of each key wins. <svg> has a <title> of its own.
  const pending: El[] = [parseHtml(html)];
  while (pending.length) {
    const el = pending.pop()!;
    const attr = (name: string) => {
      const v = el.attrs.get(name);
      return v === undefined ? undefined : oneLine(decodeEntities(v));
    };
    if (el.tag === "meta") {
      const key = (attr("property") ?? attr("name") ?? "").toLowerCase();
      const content = attr("content");
      if (key && content && !meta.has(key)) meta.set(key, content);
    } else if (el.tag === "link" && (attr("rel") ?? "").toLowerCase().split(" ").includes("canonical")) {
      const href = absoluteHttps(attr("href"), base);
      if (href) canonicals.push(href);
    } else if (el.tag === "title" && titleTag === null) {
      titleTag = oneLine(decodeEntities(textOf(el)));
    }
    if (el.tag === "svg") continue;
    for (let i = el.children.length - 1; i >= 0; i--) {
      const c = el.children[i]!;
      if (typeof c !== "string") pending.push(c);
    }
  }
  const title = [meta.get("og:title"), meta.get("twitter:title"), titleTag ?? undefined].find((t) => !!t);
  if (!title) return null;
  const imageUrl =
    [meta.get("og:image:secure_url"), meta.get("og:image"), meta.get("og:image:url"), meta.get("twitter:image"), meta.get("twitter:image:src")]
      .map((u) => absoluteHttps(u, base))
      .find((u): u is string => !!u) ?? null;
  const ogUrl = absoluteHttps(meta.get("og:url"), base);
  return { title: [...title].slice(0, Limits.title).join("").trim(), imageUrl, canonicalCandidates: ogUrl ? [...canonicals, ogUrl] : canonicals };
}
