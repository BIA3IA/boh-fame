import { getConnInfo } from "@hono/node-server/conninfo";
import type { Context, MiddlewareHandler } from "hono";
import { AppError } from "../http/errors.ts";
import type { AppEnv } from "../http/env.ts";

/**
 * Abuse limits (spec §23.6). Fixed windows kept in memory: R1 runs one API
 * process (spec §22.1), so a shared store is not needed yet.
 *
 * The key is the session principal when there is one: shared addresses
 * (universities, flats) must not be the only identity of a limit. Without a
 * session the client address is used; X-Forwarded-For is honoured only with
 * TRUST_PROXY=true (production runs behind Caddy, which overwrites it).
 */
export interface LimitRule {
  /** Bucket name, also the log label. */
  name: string;
  limit: number;
  windowMs: number;
}

/** Defaults, documented in docs/decisions.md (M6) next to the spec's table. */
export const LIMITS = {
  /** Any write to the API (POST/PUT/PATCH/DELETE). */
  mutations: { name: "mutations", limit: 120, windowMs: 60_000 },
  /** New guest sessions from one address without a session. */
  guestSessions: { name: "guest-sessions", limit: 30, windowMs: 60 * 60_000 },
  /** Sign-in start and callback (OIDC). */
  auth: { name: "auth", limit: 20, windowMs: 10 * 60_000 },
  /** Links submitted for import (each link counts once): 100 an hour. */
  importUrls: { name: "import-urls", limit: 100, windowMs: 60 * 60_000 },
  /** Quotes (spec: 60/minute per principal). */
  quotes: { name: "quotes", limit: 60, windowMs: 60_000 },
  /** «Negozi vicini»: searches per person (cache hits included), 20 every 10 minutes. */
  nearbySearch: { name: "nearby-search", limit: 20, windowMs: 10 * 60_000 },
  /** Video uploads tried (refused ones too; the 10 a day count only accepted ones): 20 an hour. */
  videoUploads: { name: "video-uploads", limit: 20, windowMs: 60 * 60_000 },
  /** Comments written on the meals of a house calendar, per person: 20 every 10 minutes (calendario.md §7.2). */
  mealComments: { name: "meal-comments", limit: 20, windowMs: 10 * 60_000 },
  /** Options proposed for the meals to be decided, per person: 30 every 10 minutes (calendario-proposte.md §10). */
  mealOptions: { name: "meal-options", limit: 30, windowMs: 10 * 60_000 },
  /** Previews of «Riempi i giorni vuoti», «Rigenera» included, per person: 30 every 10 minutes (calendario.md §11). */
  planFill: { name: "plan-fill", limit: 30, windowMs: 10 * 60_000 },
  planFillSave: { name: "plan-fill-save", limit: 30, windowMs: 10 * 60_000 },
  /** Merges of one's own foods, previews and undos included, per person: 120 every 10 minutes (alimenti.md §3.6). */
  ownMerges: { name: "own-merges", limit: 120, windowMs: 10 * 60_000 },
  /** Personal AI keys tried, wrong ones too (docs/algoritmi/chiavi-ai.md §3): 10 an hour. */
  aiKeySaves: { name: "ai-key-saves", limit: 10, windowMs: 60 * 60_000 },
  /** Barcodes looked up, per person: 30 a minute (docs/algoritmi/codice-a-barre.md §9). */
  barcodeLookups: { name: "barcode-lookups", limit: 30, windowMs: 60_000 },
  /** Whoever generates the audio of the steps, all together (docs/algoritmi/voce-cucina.md): 300 a minute. */
  voiceGenerator: { name: "voice-generator", limit: 300, windowMs: 60_000 },
  /** Recorded steps downloaded, per person: a step is two or three files, 200 a minute is no cook's pace. */
  voiceFiles: { name: "voice-files", limit: 200, windowMs: 60_000 },
} as const satisfies Record<string, LimitRule>;

export class RateLimiter {
  private readonly windows = new Map<string, { start: number; count: number }>();
  private readonly maxKeys: number;

  constructor(maxKeys = 50_000) {
    this.maxKeys = maxKeys;
  }

  /** Counts `cost` hits against the rule; refuses when the window would overflow. */
  hit(rule: LimitRule, key: string, nowMs: number, cost = 1): { ok: true } | { ok: false; retryAfterSeconds: number } {
    const id = `${rule.name}\u0000${key}`;
    let w = this.windows.get(id);
    if (!w || nowMs - w.start >= rule.windowMs) {
      if (!w && this.windows.size >= this.maxKeys) this.prune(nowMs);
      w = { start: nowMs, count: 0 };
      this.windows.set(id, w);
    }
    if (w.count + cost > rule.limit) {
      return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil((w.start + rule.windowMs - nowMs) / 1000)) };
    }
    w.count += cost;
    return { ok: true };
  }

  /** Drops expired windows; if still full, the oldest ones (memory stays bounded). */
  private prune(nowMs: number) {
    for (const [id, w] of this.windows) if (nowMs - w.start >= 60 * 60_000) this.windows.delete(id);
    if (this.windows.size < this.maxKeys) return;
    const drop = Math.ceil(this.maxKeys / 10);
    let i = 0;
    for (const id of this.windows.keys()) {
      if (i++ >= drop) break;
      this.windows.delete(id);
    }
  }
}

/** The client address: last X-Forwarded-For hop behind a trusted proxy, else the socket. */
export function clientAddress(c: Context<AppEnv>, trustProxy: boolean): string {
  if (trustProxy) {
    const xff = c.req.header("x-forwarded-for");
    const last = xff?.split(",").map((p) => p.trim()).filter(Boolean).at(-1);
    if (last && last.length <= 64) return last;
  }
  try {
    return getConnInfo(c).remote.address ?? "unknown";
  } catch {
    // Not running on the Node server (tests call app.request directly).
    return "unknown";
  }
}

/** `p:<principal>` with a session, `ip:<address>` without. */
export function limitKey(c: Context<AppEnv>): string {
  const session = c.get("session");
  if (session) return `p:${session.principalId}`;
  return `ip:${clientAddress(c, c.get("deps").config.TRUST_PROXY)}`;
}

/** The rules each request already counted against. */
const counted = new WeakMap<Context<AppEnv>, Set<string>>();

/**
 * Throws the standard 429 envelope with Retry-After when the rule is exceeded. A request counts once
 * against a rule: inside a transaction that crossed another one, this runs again (`inTransaction`).
 */
export function enforceLimit(c: Context<AppEnv>, rule: LimitRule, cost = 1, key = limitKey(c)): void {
  const deps = c.get("deps");
  if (!deps.config.RATE_LIMIT_ENABLED) return;
  const done = counted.get(c) ?? new Set<string>();
  counted.set(c, done);
  const id = `${rule.name}\u0000${key}`;
  if (done.has(id)) return;
  const limiter = c.get("rateLimiter");
  const nowMs = (deps.now?.() ?? new Date()).getTime();
  const res = limiter.hit(rule, key, nowMs, cost);
  if (!res.ok) {
    c.header("Retry-After", String(res.retryAfterSeconds));
    throw new AppError(429, "RATE_LIMITED", rateLimitMessage(res.retryAfterSeconds), { retryable: true });
  }
  done.add(id);
}

export function rateLimitMessage(seconds: number): string {
  const wait = seconds < 90 ? `${seconds} secondi` : `${Math.ceil(seconds / 60)} minuti`;
  return `Troppe richieste in poco tempo. Riprova tra ${wait}.`;
}

/** Middleware form of enforceLimit for a whole route. */
export const rateLimit =
  (rule: LimitRule): MiddlewareHandler<AppEnv> =>
  async (c, next) => {
    enforceLimit(c, rule);
    await next();
  };

const SAFE = new Set(["GET", "HEAD", "OPTIONS"]);

/** Every write to the API counts against `LIMITS.mutations`. */
export const limitMutations: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!SAFE.has(c.req.method)) enforceLimit(c, LIMITS.mutations);
  await next();
};
