import type { Promotion, Quantity, Unit } from "@boh/contracts";
import { compareBase, dimensionOf, parseBarcode, toBase, zonedDate, zonedStartOfDay } from "@boh/domain";
import { z } from "zod";
import type { SafeFetcher } from "../import/safe-fetch.ts";
import { classifyFailure } from "./open-prices.ts";
import type { AdapterResult, ApprovedProduct, AreaQuery, PriceProvider, Provenance, ProviderFailure, ProviderLocation, ProviderObservation } from "./types.ts";

/**
 * Esselunga Spesa Online adapter (spec §11, §20.8), docs/sources.md#esselunga.
 *
 * - Only the public, anonymous JSON endpoints the shop's own pages call: no
 *   login, no "verifica indirizzo" (that flow runs reCAPTCHA: never automated),
 *   no cookies kept, nothing that bypasses a protection.
 * - An anonymous visit is tied by the shop to one default store (code "SULT" on
 *   18/12/2026) that it does not name; the site hides those prices from anonymous
 *   visitors (`hideProductPrice`). The context is therefore the online shop's
 *   default area, never a physical store.
 * - Only the reviewed product codes, one detail request each, at most one every
 *   `minIntervalMs`, with an in-process cache; never the whole catalogue (§22.4).
 * - Unknown stays unknown: variable-weight products are skipped (their price is
 *   per kg and the weight of the piece is not certain), a missing price is never zero.
 * - Nobody compared these prices with a store (the owner waived the hand comparison on
 *   23/12/2026, docs/decisions.md). In its place, a price counts only while the package
 *   and the barcode on the site are still the ones reviewed in the mapping. When they are not, or
 *   the product is gone, the prices stored before are withdrawn too.
 */

export const ESSELUNGA_HOST = "spesaonline.esselunga.it";
export const ESSELUNGA_BASE = `https://${ESSELUNGA_HOST}`;
export const ESSELUNGA_ADAPTER_VERSION = "3";

/** Says what these prices are: the online shop's, of a store the site does not name. */
export const ESSELUNGA_CONTEXT_NAME = "Esselunga online, prezzi indicativi";

/** Honest User-Agent: the app and what it does; no personal data, no browser impersonation. */
export const ESSELUNGA_USER_AGENT = "BohFame/0.4 (ricettario privato; legge pochi prezzi una volta al giorno, con cache)";

/** The shop's API answers only with the navigation it serves (seen 18/12/2026). */
const PAGE_PATH_HEADER = { "X-PAGE-PATH": "supermercato" } as const;

export interface EsselungaLimits {
  timeoutMs: number;
  maxResponseBytes: number;
  /** Pause before every product read, the first included (another call may just have ended). Default 2 s. */
  minIntervalMs?: number;
  /** A call never starts a read that could end after this long, and asks to be continued (job lease is 60 s). Default 50 s. */
  callBudgetMs?: number;
  /** How long a product read stays reusable in this process. Default 6 h. */
  cacheTtlMs?: number;
}

// ---------------------------------------------------------------------------
// Response shapes: lenient (unknown fields ignored), strict on what we use.
// ---------------------------------------------------------------------------

const PromoValueJson = z.object({
  messageType: z.string().nullish(),
  text: z.string().nullish(),
  actionType: z.number().nullish(),
  percentage: z.number().nullish(),
});

const PromotionDetailJson = z.object({
  description: z.string().nullish(),
  promoType: z.string().nullish(),
});

const ProductJson = z.object({
  code: z.string(),
  description: z.string().nullish(),
  brand: z.string().nullish(),
  price: z.number().nullish(),
  discountedPrice: z.number().nullish(),
  label: z.string().nullish(),
  unitText: z.string().nullish(),
  unitValue: z.string().nullish(),
  variableWeight: z.boolean().nullish(),
  outOfStock: z.boolean().nullish(),
  barcode: z.string().nullish(),
  sanitizeDescription: z.string().nullish(),
  values: z.array(PromoValueJson).nullish(),
  promotionsDetail: z.array(PromotionDetailJson).nullish(),
});
export type EsselungaProductJson = z.infer<typeof ProductJson>;

const DetailJson = z.object({ displayableProduct: ProductJson });

const RouteJson = z.object({
  hideProductPrice: z.boolean().nullish(),
  freeVisit: z.boolean().nullish(),
  store: z
    .object({
      code: z.string().nullish(),
      storeRef: z.number().nullish(),
      storeAbbreviation: z.string().nullish(),
    })
    .nullish(),
});

// ---------------------------------------------------------------------------
// Pure mapping (unit-tested with synthetic fixtures)
// ---------------------------------------------------------------------------

export type EsselungaSkipReason = "other_product" | "barcode_changed" | "variable_weight" | "package_unknown" | "package_changed" | "no_price" | "sub_cent" | "not_found";

/**
 * Skips that say the stored prices are of something else, or of nothing on sale: those stop
 * being used. Not `no_price` and `sub_cent`: the product is the same, only today's price is
 * missing, and the last one ages as any other.
 */
const WITHDRAWING: ReadonlySet<string> = new Set<EsselungaSkipReason>(["other_product", "barcode_changed", "variable_weight", "package_unknown", "package_changed", "not_found"]);

/**
 * True when the site shows another product under the same code. Only two real barcodes can say
 * so: Esselunga sometimes gives an internal number (11 digits, or a 2… code), which proves nothing.
 */
export function barcodeChanged(site: string | null | undefined, approved: string | null | undefined): boolean {
  if (!site || !approved) return false;
  const a = parseBarcode(site);
  const b = parseBarcode(approved);
  // `gtin` is one form for all lengths: leading zeros make no difference.
  return a.ok && b.ok && a.kind === "gtin" && b.kind === "gtin" && a.gtin !== b.gtin;
}

/** Units the shop writes in `unitText`. Any other (e.g. "ms", washes) is not a food package we know. */
const SITE_UNITS: Record<string, Unit> = { kg: "kg", g: "g", l: "l", ml: "ml", cl: "cl", pz: "piece" };

/**
 * Compares the package the site shows today with the approved one. "unknown" when either
 * side is missing or unreadable: without a confirmation the price is not used.
 */
export function checkPackage(p: Pick<EsselungaProductJson, "unitText" | "unitValue">, approved: Quantity | undefined): "same" | "changed" | "unknown" {
  const unit = SITE_UNITS[(p.unitText ?? "").trim().toLowerCase()];
  const value = (p.unitValue ?? "").trim().replace(",", ".");
  if (!approved || !unit || !/^\d{1,7}(\.\d{1,4})?$/.test(value)) return "unknown";
  if (dimensionOf(unit) !== dimensionOf(approved.unit)) return "changed";
  return compareBase(toBase({ value, unit }), toBase(approved)) === 0 ? "same" : "changed";
}

/** Whole cents, or null when the number is not a plain amount of euro cents. */
export function toCents(value: number): number | null {
  if (!Number.isFinite(value) || value < 0 || value > 1_000_000) return null;
  const cents = Math.round(value * 100);
  return Math.abs(cents - value * 100) < 1e-6 ? cents : null;
}

const PERIOD = /dal (\d{2})\/(\d{2})\/(\d{4}) al (\d{2})\/(\d{2})\/(\d{4})/;

function isoDay(d: string, m: string, y: string): string | null {
  const iso = `${y}-${m}-${d}`;
  const t = Date.parse(`${iso}T12:00:00Z`);
  return Number.isFinite(t) && new Date(t).toISOString().startsWith(iso) ? iso : null;
}

function nextDay(iso: string): string {
  return new Date(Date.parse(`${iso}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
}

const italian = (iso: string) => iso.split("-").reverse().join("/");

/** Action numbers the shop prefixes to `promotionsDetail[].description` ("15 - Sconto Articolo Fìdaty"). */
function actionNumber(description: string | null | undefined): number | null {
  const m = /^\s*(\d{1,4})\s*-/.exec(description ?? "");
  return m ? Number(m[1]) : null;
}

/**
 * Discount codes seen on 18/12/2026 whose meaning is clear: 4 "Prezzo Imposto" and
 * 3 "Prezzi Corti" (for everyone), 15 "Sconto Articolo Fìdaty" (card holders),
 * 35/44 "Q.tà Limitata" (a few pieces per order). Any other code is shown, never applied.
 */
const PRICE_CUT_ACTIONS = new Set([3, 4, 35, 44]);
const LOYALTY_ACTIONS = new Set([15]);

/**
 * The discount of a product, or null when it has none. Regular price stays the
 * base; the discounted price becomes the promotion, applied by the cost engine
 * only when it is a plain cut with known dates and no quantity limit (spec §12.6).
 */
export function mapPromotion(p: EsselungaProductJson, regularCents: number): Promotion | null {
  if (p.discountedPrice == null) return null;
  const promoCents = toCents(p.discountedPrice);
  if (promoCents === null || promoCents >= regularCents || promoCents === 0) return null;

  const discounts = (p.promotionsDetail ?? []).filter((d) => d.promoType === "DISCOUNT");
  const actions = new Set(discounts.map((d) => actionNumber(d.description)).filter((n): n is number => n !== null));
  const promoTexts = (p.values ?? []).filter((v) => v.messageType === "PROMO");
  const text = promoTexts.find((v) => v.actionType != null && actions.has(v.actionType))?.text ?? (actions.size === 0 ? (promoTexts[0]?.text ?? null) : null);

  const loyalty = [...actions].some((a) => LOYALTY_ACTIONS.has(a)) || discounts.some((d) => /f[iì]daty/i.test(d.description ?? ""));
  const limited = discounts.some((d) => /q\.?\s*t[aà]\s*limitata/i.test(d.description ?? "")) || /\bmax\s+\d+/i.test(text ?? "");
  const period = text ? PERIOD.exec(text) : null;
  const from = period ? isoDay(period[1]!, period[2]!, period[3]!) : null;
  const until = period ? isoDay(period[4]!, period[5]!, period[6]!) : null;

  const known = actions.size > 0 && [...actions].every((a) => PRICE_CUT_ACTIONS.has(a) || LOYALTY_ACTIONS.has(a));
  const kind: Promotion["kind"] = !known ? "other" : loyalty ? "loyalty_price" : "price_cut";
  const modeled = kind !== "other" && actions.size === 1 && !limited && from !== null && until !== null;
  const what = loyalty ? "Prezzo con carta Fìdaty" : limited ? "Sconto per pochi pezzi" : "Sconto";
  const when = from && until ? ` dal ${italian(from)} al ${italian(until)}` : "; non sappiamo fino a quando vale";
  return {
    kind,
    priceCents: promoCents,
    requiresLoyaltyCard: loyalty,
    validFrom: from ? zonedStartOfDay(from).toISOString() : null,
    // Valid through the last day included, in Rome.
    validUntil: until ? new Date(zonedStartOfDay(nextDay(until)).getTime() - 1).toISOString() : null,
    description: `${what}${when} su Esselunga Spesa Online.`.slice(0, 200),
    modeled,
  };
}

/** Canonical product page, as the shop's own SEO data gives it. */
export function productPageUrl(code: string, slug: string | null | undefined): string {
  const tail = slug && /^[a-z0-9-]{1,200}$/.test(slug) ? `/${slug}` : "";
  return `${ESSELUNGA_BASE}/commerce/nav/supermercato/store/prodotto/${encodeURIComponent(code)}${tail}`;
}

/**
 * One product read → one observation of its current price, or why it is left out.
 * Conservative (spec §11.8): anything unclear is skipped and counted, never guessed.
 */
export function mapProduct(
  p: EsselungaProductJson,
  ctx: { requestedCode: string; locationExternalId: string; now: Date; approved: ApprovedProduct | undefined },
): ProviderObservation | { skip: EsselungaSkipReason } {
  if (p.code !== ctx.requestedCode) return { skip: "other_product" };
  if (barcodeChanged(p.barcode, ctx.approved?.gtin)) return { skip: "barcode_changed" };
  // The price of a variable-weight item is per kg (e.g. zucchine 2,48 €/kg, pieces of ~900 g):
  // not the price of a package we could count on.
  if (p.variableWeight) return { skip: "variable_weight" };
  // A new size under the same code would give a wrong price per kilo: skipped until reviewed again.
  const pack = checkPackage(p, ctx.approved?.usable);
  if (pack !== "same") return { skip: pack === "changed" ? "package_changed" : "package_unknown" };
  if (p.price == null) return { skip: "no_price" };
  const priceCents = toCents(p.price);
  if (priceCents === null) return { skip: "sub_cent" };
  // A zero price is an error on the page, not a free product: unknown stays unknown.
  if (priceCents === 0) return { skip: "no_price" };

  const promotion = mapPromotion(p, priceCents);
  const day = zonedDate(ctx.now);
  return {
    // One observation per place, product, day and price: a rerun never stores it twice,
    // a price change during the day is a new observation.
    externalId: `${ctx.locationExternalId}:${p.code}:${day}:${priceCents}:${promotion?.priceCents ?? "-"}`,
    locationExternalId: ctx.locationExternalId,
    productCode: p.code,
    priceCents,
    observedOn: day,
    // The shop answers with its current price: the moment of the read is the observation.
    observedAt: ctx.now.toISOString(),
    availability: p.outOfStock === true ? "unavailable" : p.outOfStock === false ? "available" : "unknown",
    promotion,
    sourceUrl: productPageUrl(p.code, p.sanitizeDescription),
    provenance: {
      adapter: "esselunga",
      adapterVersion: ESSELUNGA_ADAPTER_VERSION,
      store: ctx.locationExternalId,
      productCode: p.code,
      barcode: p.barcode ?? null,
      description: (p.description ?? "").trim().slice(0, 160) || null,
      // What the shop says the package is, to check the reviewed mapping against.
      packageUnit: p.unitText ?? null,
      packageValue: p.unitValue ?? null,
      unitPriceLabel: (p.label ?? "").trim().slice(0, 40) || null,
      originalPrice: String(p.price),
      originalDiscountedPrice: p.discountedPrice == null ? null : String(p.discountedPrice),
      promotionCodes: (p.promotionsDetail ?? []).map((d) => d.description ?? "").filter(Boolean).join("; ").slice(0, 200) || null,
    },
  };
}

// ---------------------------------------------------------------------------
// Cache shared by the adapters of one process (spec §22.5: optional, bounded, TTL)
// ---------------------------------------------------------------------------

export class EsselungaCache {
  private readonly entries = new Map<string, { at: number; product: EsselungaProductJson | null }>();
  private readonly maxEntries: number;

  constructor(maxEntries = 500) {
    this.maxEntries = maxEntries;
  }

  /** Keyed by place and code (spec §22.5: never by code alone); `at` is when the shop answered. */
  get(place: string, code: string, now: number, ttlMs: number): { at: number; product: EsselungaProductJson | null } | undefined {
    const key = `${place}|${code}`;
    const e = this.entries.get(key);
    if (!e) return undefined;
    if (now - e.at > ttlMs) {
      this.entries.delete(key);
      return undefined;
    }
    return e;
  }

  set(place: string, code: string, product: EsselungaProductJson | null, at: number): void {
    const key = `${place}|${code}`;
    this.entries.delete(key);
    this.entries.set(key, { at, product });
    while (this.entries.size > this.maxEntries) this.entries.delete(this.entries.keys().next().value!);
  }

  clear(): void {
    this.entries.clear();
  }
}

const sharedCache = new EsselungaCache();
const sleepFor = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------------------
// Adapter
// ---------------------------------------------------------------------------

export class EsselungaProvider implements PriceProvider {
  readonly key = "esselunga";
  readonly version = ESSELUNGA_ADAPTER_VERSION;
  readonly isDemo = false;
  private readonly fetcher: SafeFetcher;
  private readonly limits: Required<EsselungaLimits>;
  private readonly now: () => Date;
  private readonly cache: EsselungaCache;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(options: { fetcher: SafeFetcher; limits: EsselungaLimits; now?: () => Date; cache?: EsselungaCache; sleep?: (ms: number) => Promise<void> }) {
    this.fetcher = options.fetcher;
    const l = options.limits;
    this.limits = {
      timeoutMs: l.timeoutMs,
      maxResponseBytes: l.maxResponseBytes,
      minIntervalMs: l.minIntervalMs ?? 2_000,
      callBudgetMs: l.callBudgetMs ?? 50_000,
      cacheTtlMs: l.cacheTtlMs ?? 6 * 60 * 60 * 1000,
    };
    this.now = options.now ?? (() => new Date());
    this.cache = options.cache ?? sharedCache;
    this.sleep = options.sleep ?? sleepFor;
  }

  capabilities() {
    return ["contexts", "observations", "promotions"] as const;
  }

  private provenance(sourceUrl: string | null): Provenance {
    return { providerKey: this.key, adapterVersion: this.version, fetchedAt: this.now().toISOString(), sourceUrl };
  }

  private async getJson<T>(path: string, schema: z.ZodType<T>): Promise<{ ok: true; data: T } | { ok: false; status: number | null; failure: ProviderFailure }> {
    let res;
    try {
      res = await this.fetcher.fetch(new URL(path, ESSELUNGA_BASE), {
        allowedHosts: [ESSELUNGA_HOST],
        maxBytes: this.limits.maxResponseBytes,
        timeoutMs: this.limits.timeoutMs,
        maxRedirects: 0,
        followRedirects: false,
        accept: "application/json",
        idleTimeoutMs: this.limits.timeoutMs,
        extraHeaders: PAGE_PATH_HEADER,
      });
    } catch (err) {
      return { ok: false, status: null, failure: classifyFailure(err instanceof Error ? err : new Error(String(err))) };
    }
    // A redirect here means a login wall or a challenge page: never followed.
    if (res.status >= 300 && res.status < 400) return { ok: false, status: res.status, failure: { kind: "blocked", retryAfterSeconds: null, code: `http_${res.status}` } };
    if (res.status < 200 || res.status >= 300) return { ok: false, status: res.status, failure: classifyFailure(res) };
    let json: unknown;
    try {
      json = JSON.parse(res.body);
    } catch {
      return { ok: false, status: res.status, failure: { kind: "incompatible", retryAfterSeconds: null, code: "invalid_json" } };
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success) return { ok: false, status: res.status, failure: { kind: "incompatible", retryAfterSeconds: null, code: "unexpected_shape" } };
    return { ok: true, data: parsed.data };
  }

  /**
   * The online shop's default area for an anonymous visit: one context, keyed
   * on the store code the shop reports (which says nothing about where it is). Only `kind: "online"` makes sense here.
   */
  async listContexts(area: AreaQuery): Promise<AdapterResult<ProviderLocation[]>> {
    if (area.kind !== "online") {
      return { status: "unsupported", data: null, provenance: this.provenance(null), limits: ["Esselunga Spesa Online non permette di scegliere un negozio senza indirizzo verificato."] };
    }
    const res = await this.getJson("/commerce/resources/route/v1/supermercato", RouteJson);
    if (!res.ok) return { status: "unavailable", data: null, provenance: this.provenance(null), limits: [], failure: res.failure };
    const code = res.data.store?.code?.trim();
    if (!code || !/^[A-Za-z0-9]{1,12}$/.test(code)) {
      return { status: "unavailable", data: null, provenance: this.provenance(null), limits: [], failure: { kind: "incompatible", retryAfterSeconds: null, code: "no_default_store" } };
    }
    const limits = ["Il sito non dice di quale negozio sono questi prezzi: nel tuo possono essere diversi."];
    if (res.data.hideProductPrice) limits.push("Il sito non mostra questi prezzi a chi non ha verificato un indirizzo.");
    return {
      status: "ok",
      data: [
        {
          externalId: `spesaonline-${code}`,
          channel: "online",
          name: ESSELUNGA_CONTEXT_NAME,
          brand: "Esselunga",
          city: null,
          postalCode: null,
          countryCode: "IT",
          priceCount: 0,
        },
      ],
      provenance: this.provenance(`${ESSELUNGA_BASE}/commerce/nav/supermercato/store/home`),
      limits,
    };
  }

  /**
   * Current prices of the given product codes. `sinceDate` does not apply: the
   * shop only has today's price. Reads go one at a time with a pause; cached
   * reads are free. When the time budget runs out, `more` asks to be called again.
   */
  async observations(locationExternalId: string, productCodes: string[], _sinceDate: string, approved?: ReadonlyMap<string, ApprovedProduct>): Promise<AdapterResult<ProviderObservation[]>> {
    const started = Date.now();
    const out: ProviderObservation[] = [];
    const skipped = new Map<string, number>();
    const withdrawn: { productCode: string; reason: string }[] = [];
    const skip = (reason: string, productCode?: string) => {
      skipped.set(reason, (skipped.get(reason) ?? 0) + 1);
      if (productCode && WITHDRAWING.has(reason)) withdrawn.push({ productCode, reason });
    };
    let fetched = 0;
    let answered = 0;
    let more = false;
    for (const code of [...new Set(productCodes)].sort()) {
      if (!/^[0-9]{1,12}$/.test(code)) {
        skip("bad_code");
        continue;
      }
      let cached = this.cache.get(locationExternalId, code, this.now().getTime(), this.limits.cacheTtlMs);
      if (!cached) {
        // At least one new read per call, so a continuation always makes progress; never start
        // a read that could run past the budget (pause + timeout), which stays inside the job lease.
        if (fetched > 0 && Date.now() - started + this.limits.minIntervalMs + this.limits.timeoutMs > this.limits.callBudgetMs) {
          more = true;
          break;
        }
        await this.sleep(this.limits.minIntervalMs);
        fetched++;
        const res = await this.getJson(`/commerce/resources/displayable/detail/code/${code}`, DetailJson);
        const at = this.now().getTime();
        if (!res.ok && (res.status === 404 || res.status === 410)) {
          // Delisted or never existed: remembered, so it is not asked again until the cache expires.
          this.cache.set(locationExternalId, code, null, at);
          cached = { at, product: null };
        } else if (!res.ok) {
          // Refused, rate limited, changed or down: stop the whole call, never work around it (spec §22.3).
          return { status: "unavailable", data: null, provenance: this.provenance(null), limits: [], failure: res.failure };
        } else {
          this.cache.set(locationExternalId, code, res.data.displayableProduct, at);
          cached = { at, product: res.data.displayableProduct };
        }
      }
      answered++;
      if (!cached.product) {
        skip("not_found", code);
        continue;
      }
      // The observation is the moment the shop answered, also when it comes from the cache.
      const m = mapProduct(cached.product, { requestedCode: code, locationExternalId, now: new Date(cached.at), approved: approved?.get(code) });
      if ("skip" in m) skip(m.skip, code);
      else out.push(m);
    }
    // Every product is gone or has a package we cannot read: more likely the endpoint or its fields
    // changed than the whole list did. An API we no longer understand: the provider degrades, and
    // no stored price is withdrawn for it.
    const missing = skipped.get("not_found") ?? 0;
    if (answered > 1 && missing + (skipped.get("package_unknown") ?? 0) === answered) {
      const code = missing === answered ? "all_not_found" : "all_package_unknown";
      return { status: "unavailable", data: null, provenance: this.provenance(null), limits: [], failure: { kind: "incompatible", retryAfterSeconds: null, code } };
    }
    const limits = [...skipped.entries()].sort().map(([reason, n]) => `skipped:${reason}=${n}`);
    if (more) limits.push("Altri prodotti al prossimo giro.");
    return { status: more ? "partial" : "ok", data: out, provenance: this.provenance(null), limits, more, withdrawn };
  }
}
