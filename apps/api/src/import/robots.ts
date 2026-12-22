import { type SafeFetcher, SafeFetchError } from "./safe-fetch.ts";

/**
 * robots.txt for the sites not in the registry (docs/algoritmi/import.md §3.4): nobody read their
 * rules beforehand, so the import does, each time. We only open the page a person asks for, but a
 * site that keeps programs out of it is left alone. RFC 9309: the group for our name, else «*»; the
 * longest rule wins, «Allow» on a tie; no file forbids nothing. In one thing we are less strict than the
 * RFC: a file we cannot get (a server error, a refusal, no answer) forbids nothing either, because the person asked
 * for that one page, and its own answer says whether the site is there.
 */

const OUR_NAME = "bohfame";
/**
 * The names AI companies read sites with. A site that keeps one of them out of a page does not want
 * that page given to an AI: we never do, not even with the key of the person importing (§3.4).
 */
const AI_NAMES = [
  "claudebot", "claude-user", "claude-searchbot", "claude-web", "anthropic-ai",
  "gptbot", "chatgpt-user", "oai-searchbot", "google-extended", "ccbot",
  "perplexitybot", "perplexity-user", "applebot-extended", "bytespider", "meta-externalagent", "meta-externalfetcher",
  "amazonbot", "cohere-ai", "mistralai-user", "duckassistbot",
];
const MAX_BYTES = 512 * 1024;
const MAX_MS = 5_000;
const MAX_RULES = 2_000;
const KEEP_MS = 24 * 3_600_000;
/** A file we could not get is asked for again soon. */
const RETRY_MS = 10 * 60_000;
const MAX_SITES = 200;

export interface RobotsRule {
  allow: boolean;
  path: string;
}

/** `ours`: the rules that apply to us. `ai`: those of each AI name the file has a group for. */
export interface RobotsFile {
  ours: RobotsRule[];
  ai: RobotsRule[][];
}

/** Rules may be written with accents or encoded, in either case: all compared as a URL writes them. */
const encoded = (path: string) =>
  path.replace(/[^\x21-\x7e]+/g, encodeURIComponent).replace(/%[0-9a-f]{2}/gi, (x) => {
    const char = String.fromCharCode(Number.parseInt(x.slice(1), 16));
    return /[\w.~-]/.test(char) ? char : x.toUpperCase();
  });

/** The rules we follow, in the order of the file. */
export function robotsRules(text: string): RobotsFile {
  const ai = new Map<string, RobotsRule[]>();
  const ours: RobotsRule[] = [];
  const everyone: RobotsRule[] = [];
  let named = false;
  let agents: string[] = [];
  let inRules = false;
  for (const raw of text.split(/\r\n|\r|\n/)) {
    const line = raw.split("#", 1)[0]!;
    const colon = line.indexOf(":");
    if (colon === -1) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (key === "user-agent") {
      // Several names in a row share the rules that follow; a name after a rule starts another group.
      if (inRules) agents = [];
      inRules = false;
      const agent = value.toLowerCase().split("/", 1)[0]!.trim();
      agents.push(agent);
      if (agent === OUR_NAME) named = true;
    } else if (key === "allow" || key === "disallow") {
      inRules = true;
      // An empty «Disallow:» forbids nothing.
      if (!value) continue;
      const rule = { allow: key === "allow", path: encoded(value) };
      if (agents.includes(OUR_NAME) && ours.length < MAX_RULES) ours.push(rule);
      if (agents.includes("*") && everyone.length < MAX_RULES) everyone.push(rule);
      for (const name of AI_NAMES) {
        if (!agents.includes(name)) continue;
        const rules = ai.get(name) ?? [];
        if (rules.length < MAX_RULES) rules.push(rule);
        ai.set(name, rules);
      }
    }
  }
  return { ours: named ? ours : everyone, ai: [...ai.values()] };
}

/** `*` is any text and a final `$` the end. Piece by piece, never as a regular expression: the file is a stranger's. */
function matches(rule: string, path: string): boolean {
  const toEnd = rule.endsWith("$");
  const pieces = (toEnd ? rule.slice(0, -1) : rule).split("*");
  const first = pieces.shift()!;
  if (!path.startsWith(first)) return false;
  if (!pieces.length) return !toEnd || path.length === first.length;
  let at = first.length;
  const last = toEnd ? pieces.pop()! : null;
  for (const piece of pieces) {
    const found = path.indexOf(piece, at);
    if (found === -1) return false;
    at = found + piece.length;
  }
  return last === null || (path.length - last.length >= at && path.endsWith(last));
}

export function robotsAllow(rules: RobotsRule[], url: URL): boolean {
  const path = encoded(`${url.pathname}${url.search}`);
  let best: RobotsRule | null = null;
  for (const rule of rules) {
    if (best && (rule.path.length < best.path.length || (rule.path.length === best.path.length && !rule.allow))) continue;
    if (matches(rule.path, path)) best = rule;
  }
  return best?.allow ?? true;
}

/** Whether the file leaves the page to every AI it names. The rules for «*» are not looked at here: they already are for us. */
export const robotsAllowAI = (file: RobotsFile, url: URL): boolean => file.ai.every((rules) => robotsAllow(rules, url));

const NO_RULES: RobotsFile = { ours: [], ai: [] };

/** Reads each site's file once a day at most. In memory: there is a single worker process. */
export class RobotsCache {
  private readonly sites = new Map<string, { file: RobotsFile | null; until: number }>();

  async allows(fetcher: SafeFetcher, url: URL, isAllowedHost: (host: string) => boolean, nowMs: number, timeoutMs = MAX_MS): Promise<boolean> {
    const site = url.host;
    let known = this.sites.get(site);
    if (!known || known.until <= nowMs) {
      const file = await this.read(fetcher, url, isAllowedHost, Math.min(timeoutMs, MAX_MS));
      known = { file, until: nowMs + (file ? KEEP_MS : RETRY_MS) };
      this.sites.delete(site);
      if (this.sites.size >= MAX_SITES) this.sites.delete(this.sites.keys().next().value!);
      this.sites.set(site, known);
    }
    return robotsAllow((known.file ?? NO_RULES).ours, url);
  }

  /**
   * Whether the text of a page just opened may go to an AI: asked after `allows`, on the same file, so
   * nothing is fetched. Unlike there, a file we could not get is a no: we don't know what the site asks.
   */
  allowsAI(url: URL): boolean {
    const file = this.sites.get(url.host)?.file;
    return !!file && robotsAllowAI(file, url);
  }

  private async read(fetcher: SafeFetcher, url: URL, isAllowedHost: (host: string) => boolean, timeoutMs: number): Promise<RobotsFile | null> {
    try {
      const res = await fetcher.fetch(new URL("/robots.txt", url), {
        allowedHosts: isAllowedHost,
        maxBytes: MAX_BYTES,
        cut: true,
        timeoutMs,
        accept: "text/plain",
        contentTypes: ["text/plain"],
      });
      // Of a file too long only the beginning is read: its last line may be half a rule.
      const text = Buffer.byteLength(res.body) < MAX_BYTES ? res.body : res.body.slice(0, res.body.lastIndexOf("\n") + 1);
      if (res.status === 200) return robotsRules(text);
      // Only a missing file says there are no rules: a refusal (401, 403, 429) hides them.
      return res.status === 404 || res.status === 410 ? NO_RULES : null;
    } catch (err) {
      // We cut the wait short, for the time left to this import: it says nothing about the site, nor for the next one.
      if (timeoutMs < MAX_MS && err instanceof SafeFetchError && err.reason === "timeout") throw err;
      // No answer, or an error page in its place: the page itself will say whether the site is there.
      return null;
    }
  }
}
