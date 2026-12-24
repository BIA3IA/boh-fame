import { schema as s, type Database } from "@boh/db";
import { offQuantity } from "@boh/domain";
import { and, eq } from "drizzle-orm";
import { SafeFetchError, type SafeFetcher } from "../import/safe-fetch.ts";
import type { Logger } from "../log.ts";

/**
 * Open Food Facts, one product by its barcode (docs/algoritmi/codice-a-barre.md §3.3–§3.5, E;
 * docs/sources.md, «open-food-facts»). Asked only while a person waits for that code, never ahead
 * nor in bulk; no prices, no photos. What they say stays in `off_products`, apart from our products.
 */

export const OFF_PROVIDER_KEY = "open-food-facts";
/** Their rule: the app's name, its version and a contact. The repository, never a person's email. */
export const OFF_USER_AGENT = "BohFame/0.4 (+https://github.com/BIA3IA/boh-fame)";

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
/** How long an answer is reused (§3.5). */
export const OFF_CACHE_DAYS = { found: 30, not_found: 7 } as const;
/** They allow 15 a minute for each address: ours are 10 for the whole site, one at a time. */
export const OFF_PER_MINUTE = 10;
export const OFF_PAUSE_MS = 10 * MINUTE_MS;
/** A `Retry-After` longer than the pause is respected, up to here. */
const MAX_PAUSE_MS = 60 * MINUTE_MS;
/** People who wait for their turn; the next one is told to try again. */
const MAX_WAITING = 4;
/** Failures in a row that mean «è giù», when they don't say it themselves. */
const FAILURES_TO_PAUSE = 2;

const FIELDS =
  "product_name,product_name_it,generic_name,brands,quantity,product_quantity,product_quantity_unit,categories_tags,allergens_tags,traces_tags,last_modified_t,lang";

export type OffRow = typeof s.offProducts.$inferSelect;
type OffFacts = Omit<OffRow, "gtin" | "checkedAt">;

export type OffAnswer =
  | { state: "known"; row: OffRow }
  /** Switched off: nobody is asked and nothing of theirs is shown, but a copy's allergens still count. */
  | { state: "off"; row: OffRow | null }
  /** Can't be asked now; `row` is an old copy, with its date. */
  | { state: "unavailable"; row: OffRow | null };

type Failure = { code: string; pauseMs?: number; blocked?: boolean };
type Reading = { facts: OffFacts; status: number } | { failure: Failure; status: number | null };

/** One line of plain text, cut to `max`; null when nothing is left. */
function plain(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const text = [...value.replace(/[\p{Cc}\p{Cs}\s]+/gu, " ").trim()].slice(0, max).join("").trim();
  return text || null;
}

const tags = (value: unknown): string[] => (Array.isArray(value) ? value.flatMap((t) => plain(t, 120) ?? []).slice(0, 200) : []);

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

const NOTHING: OffFacts = {
  outcome: "not_found",
  name: null,
  brand: null,
  quantityLabel: null,
  netQuantity: null,
  netUnit: null,
  categories: [],
  allergens: [],
  traces: [],
  lang: null,
  sourceModifiedAt: null,
};

/** They have it, but it is not a food (a detergent): for us it is a code they don't have. */
const NOT_THERE = new Set(["product_not_found", "product_found_with_a_different_product_type"]);

/** Their answer as our row; null when it is not an answer we understand. */
export function readOffAnswer(gtin: string, status: number, body: string): OffFacts | null {
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return null;
  }
  if (!isObject(json)) return null;
  const result = isObject(json.result) ? json.result.id : undefined;
  if (typeof result === "string" && NOT_THERE.has(result)) return NOTHING;
  if (status !== 200 || !isObject(json.product)) return null;
  // Another product than the one asked for: never shown as this one.
  if (typeof json.code === "string" && json.code.replace(/^0+/, "") !== gtin.replace(/^0+/, "")) return null;
  const p = json.product;
  const name = plain(p.product_name_it, 160) ?? plain(p.product_name, 160) ?? plain(p.generic_name, 160);
  const declared = { allergens: tags(p.allergens_tags), traces: tags(p.traces_tags) };
  // A page without a name: the person is asked, as for a code they don't have. Its allergens still count.
  if (!name) return { ...NOTHING, ...declared };
  const net = offQuantity(p.product_quantity, p.product_quantity_unit);
  const modified = typeof p.last_modified_t === "number" && p.last_modified_t > 0 && p.last_modified_t < 1e11 ? new Date(p.last_modified_t * 1000) : null;
  return {
    outcome: "found",
    name,
    brand: typeof p.brands === "string" ? plain(p.brands.split(",").find((b) => b.trim()), 80) : null,
    quantityLabel: plain(p.quantity, 80),
    netQuantity: net?.value ?? null,
    netUnit: net?.unit ?? null,
    categories: tags(p.categories_tags),
    ...declared,
    lang: plain(p.lang, 8),
    sourceModifiedAt: modified,
  };
}

/** Without a product to read, the allergens known before stay: they are added, never taken away. */
const keepAllergens = (facts: OffFacts, before: OffRow | null): OffFacts =>
  facts.outcome === "found" || !before
    ? facts
    : { ...facts, allergens: [...new Set([...before.allergens, ...facts.allergens])], traces: [...new Set([...before.traces, ...facts.traces])] };

/** The cache says what a product is, not when somebody scanned it: the day is enough. */
const dayOf = (d: Date) => new Date(Math.floor(d.getTime() / DAY_MS) * DAY_MS);

export class OpenFoodFacts {
  private readonly db: Database;
  private readonly fetcher: SafeFetcher;
  private readonly enabled: boolean;
  private readonly baseUrl: string;
  private readonly now: () => Date;
  private readonly log: Logger | undefined;
  /** Two people with the same code wait for the same answer. */
  private readonly inFlight = new Map<string, Promise<OffAnswer>>();
  /** The end of the line: requests leave one at a time. */
  private turn: Promise<unknown> = Promise.resolve();
  private waiting = 0;
  /** When the requests of the last minute left. */
  private sent: number[] = [];
  private pausedUntil = 0;
  private failures = 0;

  constructor(options: { db: Database; fetcher: SafeFetcher; enabled: boolean; baseUrl: string; now?: () => Date; log?: Logger }) {
    this.db = options.db;
    this.fetcher = options.fetcher;
    this.enabled = options.enabled;
    this.baseUrl = options.baseUrl;
    this.now = options.now ?? (() => new Date());
    this.log = options.log;
  }

  /** What they say about a code, asking them when our copy is missing or old. Only real product codes. */
  lookup(gtin: string): Promise<OffAnswer> {
    let work = this.inFlight.get(gtin);
    if (!work) {
      work = this.find(gtin).finally(() => this.inFlight.delete(gtin));
      this.inFlight.set(gtin, work);
    }
    return work;
  }

  /** Our copy only, of any age: never the network. With `on` false only its allergens may be used. */
  async cached(gtin: string): Promise<{ on: boolean; row: OffRow | null }> {
    return { on: (await this.status()) !== null, row: await this.copy(gtin) };
  }

  /**
   * For a trial by hand, with the site's own lookups off (docs/sources.md): one request, whatever the switches
   * say. Nothing is written, not even in the registry; whoever calls keeps to `OFF_PER_MINUTE`. With `stop` they
   * told us to go away: no more requests.
   */
  async trial(gtin: string): Promise<{ row: OffRow } | { failure: string; stop: boolean }> {
    const reading = await this.read(gtin);
    if ("facts" in reading) return { row: { gtin, ...reading.facts, checkedAt: dayOf(this.now()) } };
    const { code, pauseMs, blocked } = reading.failure;
    return { failure: code, stop: pauseMs !== undefined || blocked === true };
  }

  private async copy(gtin: string): Promise<OffRow | null> {
    const [row] = await this.db.select().from(s.offProducts).where(eq(s.offProducts.gtin, gtin));
    return row ?? null;
  }

  /** Both switches, the setting and the registry's. `degraded` stops the requests; what was read stays readable. */
  private async status(): Promise<"enabled" | "degraded" | null> {
    if (!this.enabled) return null;
    const [row] = await this.db.select({ status: s.priceProviders.status }).from(s.priceProviders).where(eq(s.priceProviders.key, OFF_PROVIDER_KEY));
    return row?.status === "enabled" || row?.status === "degraded" ? row.status : null;
  }

  private async find(gtin: string): Promise<OffAnswer> {
    const status = await this.status();
    const row = await this.copy(gtin);
    if (!status) return { state: "off", row };
    if (row && this.now().getTime() - row.checkedAt.getTime() < OFF_CACHE_DAYS[row.outcome] * DAY_MS) return { state: "known", row };
    const facts = status === "enabled" ? await this.ask(gtin) : null;
    if (!facts) return { state: "unavailable", row };
    const values = { ...keepAllergens(facts, row), checkedAt: dayOf(this.now()) };
    const [saved] = await this.db
      .insert(s.offProducts)
      .values({ gtin, ...values })
      .onConflictDoUpdate({ target: s.offProducts.gtin, set: values })
      .returning();
    return { state: "known", row: saved! };
  }

  /** One request in its turn, within the limits; null when it can't leave or fails. No second try. */
  private async ask(gtin: string): Promise<OffFacts | null> {
    if (this.waiting >= MAX_WAITING || this.paused()) return null;
    this.waiting++;
    const mine = this.turn.then(() => this.send(gtin)).finally(() => this.waiting--);
    this.turn = mine.catch(() => {});
    return mine;
  }

  private paused(): boolean {
    return this.now().getTime() < this.pausedUntil;
  }

  private async send(gtin: string): Promise<OffFacts | null> {
    // Again: whoever was before in the line may have found them down, or been refused.
    if (this.paused() || (await this.status()) !== "enabled") return null;
    const at = this.now().getTime();
    this.sent = this.sent.filter((t) => at - t < MINUTE_MS);
    if (this.sent.length >= OFF_PER_MINUTE) {
      this.log?.info("off_lookup", { outcome: "limit" });
      return null;
    }
    this.sent.push(at);
    const started = performance.now();
    const reading = await this.read(gtin);
    // Never the code: with the request's log next to it, it would say what somebody has at home.
    const fields = { status: reading.status, ms: Math.round(performance.now() - started) };
    if ("failure" in reading) {
      this.log?.warn("off_lookup", { outcome: reading.failure.code, ...fields });
      await this.onFailure(reading.failure);
      return null;
    }
    this.log?.info("off_lookup", { outcome: reading.facts.outcome, ...fields });
    this.failures = 0;
    const now = this.now();
    // The day only: /sources is public, and the time would say when somebody scanned.
    await this.db.update(s.priceProviders).set({ lastSuccessAt: dayOf(now), updatedAt: now }).where(eq(s.priceProviders.key, OFF_PROVIDER_KEY));
    return reading.facts;
  }

  private async read(gtin: string): Promise<Reading> {
    const url = new URL(`/api/v3/product/${gtin}`, this.baseUrl);
    url.searchParams.set("fields", FIELDS);
    try {
      const res = await this.fetcher.fetch(url, {
        allowedHosts: [url.hostname],
        maxBytes: 1024 * 1024,
        timeoutMs: 5_000,
        followRedirects: false,
        accept: "application/json",
        contentTypes: ["application/json"],
        readBodyOf: [404],
      });
      const { status } = res;
      if (status === 429 || status === 503) {
        const pauseMs = Math.min(Math.max(OFF_PAUSE_MS, (res.retryAfterSeconds ?? 0) * 1000), MAX_PAUSE_MS);
        return { status, failure: { code: status === 429 ? "rate_limited" : "http_503", pauseMs } };
      }
      if (status === 401 || status === 403) return { status, failure: { code: `http_${status}`, blocked: true } };
      if (status !== 200 && status !== 404) return { status, failure: { code: `http_${status}` } };
      const facts = readOffAnswer(gtin, status, res.body);
      return facts ? { status, facts } : { status, failure: { code: "unexpected_answer" } };
    } catch (err) {
      if (!(err instanceof SafeFetchError)) throw err;
      return { status: null, failure: { code: err.reason } };
    }
  }

  private async onFailure(failure: Failure): Promise<void> {
    this.failures++;
    const now = this.now();
    const pauseMs = failure.pauseMs ?? (this.failures >= FAILURES_TO_PAUSE ? OFF_PAUSE_MS : 0);
    if (pauseMs) {
      this.pausedUntil = now.getTime() + pauseMs;
      this.failures = 0;
    }
    await this.db.update(s.priceProviders).set({ lastFailureAt: now, lastError: failure.code, updatedAt: now }).where(eq(s.priceProviders.key, OFF_PROVIDER_KEY));
    if (failure.blocked) {
      // Never around a refusal: stopped until a person turns it on again.
      await this.db
        .update(s.priceProviders)
        .set({ status: "degraded", updatedAt: now })
        .where(and(eq(s.priceProviders.key, OFF_PROVIDER_KEY), eq(s.priceProviders.status, "enabled")));
      this.log?.warn("provider_degraded", { provider: OFF_PROVIDER_KEY, code: failure.code });
    }
  }
}
