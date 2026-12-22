import { ANY_SITE_SOURCE_KEY, type SourcePermissions } from "@boh/contracts";
import { schema as s } from "@boh/db";
import { type AnyColumn, sql } from "drizzle-orm";
import { normalizeHost } from "./safe-fetch.ts";

/**
 * «Altri siti»: any site with a public recipe page, without one entry per site (owner's decision of
 * 22/12/2026, docs/decisions.md; docs/sources.md#web). One row of the registry, whose hosts are a
 * rule instead of a list. Each site keeps its own name, its own pace and its own robots.txt.
 */

/** Sites whose pages have no recipe to read without an account or their own app: their link can only be kept. */
const NOT_PAGES = ["tiktok.com", "instagram.com", "facebook.com", "fb.com", "fb.watch", "threads.net", "threads.com", "youtube.com", "youtu.be"];

const isOrUnder = (host: string, domain: string) => host === domain || host.endsWith(`.${domain}`);

/** GialloZafferano forbids giving its pages to AI systems (spec §8.2): all its hosts, whatever the registry says. */
const NEVER_TO_AI = ["giallozafferano.it", "giallozafferano.com"];

export const mayGoToAI = (url: URL): boolean => !NEVER_TO_AI.some((d) => isOrUnder(normalizeHost(url.hostname), d));

/**
 * Whether a host is one of the «other sites»: a name with a dot, not a site with its own entry in the
 * registry (it keeps its own rules, also when it is off), not this app, not a social network.
 */
export function isWebHost(hostname: string, sources: ReadonlyArray<{ allowedHosts: string[] }>, appOrigin: string | undefined): boolean {
  const host = normalizeHost(hostname);
  if (!host.includes(".")) return false;
  if (sources.some((src) => src.allowedHosts.map(normalizeHost).includes(host))) return false;
  if (appOrigin && URL.canParse(appOrigin) && normalizeHost(new URL(appOrigin).hostname) === host) return false;
  return !NOT_PAGES.some((d) => isOrUnder(host, d));
}

/** For a site not enabled one by one, both what is read and what may be shown to everyone. */
export function webSourceOf<T extends { key: string; status: string; permissions: unknown }>(sources: T[]): T | undefined {
  return sources.find((src) => src.key === ANY_SITE_SOURCE_KEY && src.status === "enabled" && (src.permissions as SourcePermissions).fetchAllowed);
}

/** What people call a site: its host without «www.». */
export function siteName(url: string): string {
  return URL.canParse(url) ? normalizeHost(new URL(url).hostname).replace(/^www\./, "") : url;
}

/** The name to credit: the registry's, or the site's own for one of the «other sites». */
export const sourceLabel = (source: { key: string; name: string }, url: string) => (source.key === ANY_SITE_SOURCE_KEY ? siteName(url) : source.name);

/** The same in SQL, for a query that joins `recipe_sources`; `<string | null>` when the source may be missing. */
export const sourceLabelSql = <T extends string | null = string>(url: AnyColumn) => sql<T>`case when ${s.recipeSources.key} = ${sql.raw(`'${ANY_SITE_SOURCE_KEY}'`)}
  then regexp_replace(split_part(split_part(${url}, '/', 3), ':', 1), '^www[.]', '') else ${s.recipeSources.name} end`;

/** The same site under its usual names: «www.», the phone version, AMP. */
const bareHost = (host: string) => normalizeHost(host).replace(/^(?:www|m|mobile|amp)\.(?=.+\.)/, "");

/** Whom to be gentle with: all the names of a site together (`a.sito.it`, `b.sito.it`), also for `sito.co.uk`. */
export function paceKey(hostname: string): string {
  const labels = normalizeHost(hostname).split(".");
  const two = /^(?:co|com|org|net|gov|edu|ac)$/.test(labels.at(-2) ?? "") && labels.at(-1)!.length === 2;
  return labels.slice(two ? -3 : -2).join(".");
}

/**
 * Whether a page may say that its real address is `candidate`. Only on its own site: a recipe is one
 * per address for everyone, so a page must not take the place of another site's. Nor the home page,
 * which some sites declare everywhere: their recipes would all be the same one.
 */
export function isOwnCanonical(candidate: URL, page: URL): boolean {
  if (candidate.protocol !== "https:" || candidate.port !== "" || candidate.username || candidate.password) return false;
  if (bareHost(candidate.hostname) !== bareHost(page.hostname)) return false;
  return candidate.pathname !== "/" || candidate.search !== "" || page.pathname === "/";
}
