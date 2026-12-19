import { Limits } from "@boh/contracts";
import { decodeEntities } from "./jsonld.ts";

/**
 * The last step of the import order (docs/algoritmi/import.md §3.1, step 5): when the page has
 * no recipe we can read, only its title and image from the metadata, for a bookmark (§3.3).
 * Read from the page already fetched; nothing else is opened, and the image is only linked.
 */

export const PAGE_META_ADAPTER_VERSION = "page-meta-1";

export interface PageMeta {
  title: string;
  /** Absolute https address on the source's site or CDN, as the page declares it. */
  imageUrl: string | null;
  /** og:url and <link rel=canonical>, as written (the caller keeps the ones on the source). */
  canonicalCandidates: string[];
}

const ATTR = /([^\s"'<>/=]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g;

function attrsOf(tag: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of tag.matchAll(ATTR)) {
    const name = m[1]!.toLowerCase();
    if (!out.has(name)) out.set(name, decodeEntities(m[2] ?? m[3] ?? m[4] ?? "").trim());
  }
  return out;
}

const clean = (s: string) =>
  decodeEntities(s.replace(/<[^>]*>/g, ""))
    .replace(/\s+/g, " ")
    .trim();

function absoluteHttps(value: string | undefined, base: URL): string | null {
  if (!value) return null;
  try {
    const u = new URL(value, base);
    return u.protocol === "https:" && u.href.length <= 2048 ? u.href : null;
  } catch {
    return null;
  }
}

/** Title (og:title, twitter:title, then <title>), image (og:image, twitter:image), canonical candidates. */
export function readPageMeta(html: string, base: URL): PageMeta | null {
  // Metadata lives in <head>; a page without one is read up to the body.
  const headEnd = html.search(/<body[\s>]/i);
  const head = headEnd === -1 ? html.slice(0, 512 * 1024) : html.slice(0, headEnd);
  const meta = new Map<string, string>();
  for (const m of head.matchAll(/<meta\b[^>]*>/gi)) {
    const a = attrsOf(m[0]);
    const key = (a.get("property") ?? a.get("name") ?? "").toLowerCase();
    const content = a.get("content");
    if (key && content && !meta.has(key)) meta.set(key, content);
  }
  const titleTag = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(head)?.[1];
  // Attribute values are decoded by attrsOf; the <title> text here.
  const title = [meta.get("og:title"), meta.get("twitter:title")].map((t) => (t ?? "").replace(/\s+/g, " ").trim()).find(Boolean) ?? (titleTag ? clean(titleTag) : "");
  if (!title) return null;
  const imageUrl =
    [meta.get("og:image:secure_url"), meta.get("og:image"), meta.get("og:image:url"), meta.get("twitter:image"), meta.get("twitter:image:src")]
      .map((u) => absoluteHttps(u, base))
      .find((u): u is string => !!u) ?? null;
  const canonicalCandidates: string[] = [];
  for (const m of head.matchAll(/<link\b[^>]*>/gi)) {
    const a = attrsOf(m[0]);
    if ((a.get("rel") ?? "").toLowerCase().split(/\s+/).includes("canonical")) {
      const href = absoluteHttps(a.get("href"), base);
      if (href) canonicalCandidates.push(href);
    }
  }
  const ogUrl = absoluteHttps(meta.get("og:url"), base);
  if (ogUrl) canonicalCandidates.push(ogUrl);
  return { title: [...title].slice(0, Limits.title).join("").trim(), imageUrl, canonicalCandidates };
}
