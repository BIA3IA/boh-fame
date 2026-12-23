import type { Promotion } from "@boh/contracts";
import { parseDecimalString, zonedDate, zonedStartOfDay } from "@boh/domain";
import { z } from "zod";
import { type SafeFetcher, SafeFetchError } from "../import/safe-fetch.ts";
import type { AdapterResult, AreaQuery, PriceProvider, Provenance, ProviderFailure, ProviderLocation, ProviderObservation } from "./types.ts";

/**
 * Open Prices (Open Food Facts) adapter, spec §11.5 and §20.8.
 *
 * - Read-only public endpoints, no account and no token.
 * - Only what the refresh needs: places in an area, and the prices of a short
 *   list of reviewed product codes at one place. Never the national catalog (§22.4).
 * - Contributor names, comments and proof images are never read into our data
 *   (spec §23.7): provenance keeps the price id, the place id and the kind of proof.
 * - The data is ODbL: wherever these prices appear we show the source and date.
 */

export const OPEN_PRICES_API = "https://prices.openfoodfacts.org/api/v1";
export const OPEN_PRICES_HOST = "prices.openfoodfacts.org";
export const OPEN_PRICES_ADAPTER_VERSION = "1";

/**
 * Generic, honest User-Agent: names the app and what it does. No personal data,
 * no contact address of the owner, no impersonation of a browser.
 */
export const OPEN_PRICES_USER_AGENT = "BohFame/0.3 (ricettario privato; aggiornamento giornaliero di pochi prezzi)";

export interface OpenPricesLimits {
  timeoutMs: number;
  maxResponseBytes: number;
}

// ---------------------------------------------------------------------------
// Response shapes: lenient (unknown fields ignored), strict on what we use.
// ---------------------------------------------------------------------------

const LocationJson = z.object({
  id: z.int().nonnegative(),
  type: z.string().nullish(),
  osm_name: z.string().nullish(),
  osm_brand: z.string().nullish(),
  osm_address_city: z.string().nullish(),
  osm_address_postcode: z.string().nullish(),
  osm_address_country_code: z.string().nullish(),
  osm_lat: z.number().min(-90).max(90).nullish().catch(null),
  osm_lon: z.number().min(-180).max(180).nullish().catch(null),
  price_count: z.int().nullish(),
});
type LocationJson = z.infer<typeof LocationJson>;

const LocationPage = z.object({ items: z.array(LocationJson) });

const PriceJson = z.object({
  id: z.int().nonnegative(),
  type: z.string(),
  location_id: z.int().nullish(),
  product_code: z.string().nullish(),
  price: z.number().nonnegative().nullish(),
  price_is_discounted: z.boolean().nullish(),
  price_without_discount: z.number().nonnegative().nullish(),
  discount_type: z.string().nullish(),
  price_per: z.string().nullish(),
  currency: z.string().nullish(),
  date: z.string().nullish(),
  duplicate_of: z.int().nullish(),
  proof: z.object({ type: z.string().nullish() }).nullish(),
});
export type OpenPricesPriceJson = z.infer<typeof PriceJson>;

const PricePage = z.object({ items: z.array(PriceJson), total: z.int().nullish(), pages: z.int().nullish() });

// ---------------------------------------------------------------------------
// Pure mapping (unit-tested with recorded synthetic fixtures)
// ---------------------------------------------------------------------------

export function mapLocation(loc: LocationJson): ProviderLocation | null {
  // ONLINE places have no physical store to choose; only OpenStreetMap shops are used.
  if (loc.type && loc.type !== "OSM") return null;
  const name = (loc.osm_name ?? loc.osm_brand ?? "").trim();
  if (!name) return null;
  return {
    externalId: String(loc.id),
    name: name.slice(0, 120),
    brand: loc.osm_brand?.trim() || null,
    city: loc.osm_address_city?.trim() || null,
    postalCode: loc.osm_address_postcode?.trim() || null,
    countryCode: loc.osm_address_country_code?.trim().toUpperCase() || null,
    ...(loc.osm_lat != null && loc.osm_lon != null ? { position: { lat: loc.osm_lat, lon: loc.osm_lon } } : {}),
    priceCount: loc.price_count ?? 0,
  };
}

export type SkipReason =
  | "not_product"
  | "duplicate"
  | "other_place"
  | "unmapped_code"
  | "no_price"
  | "currency"
  | "price_per_weight"
  | "sub_cent"
  | "no_date"
  | "future_date"
  | "too_old"
  | "not_representative"
  | "regular_price_unknown";

const NOT_REPRESENTATIVE = new Set(["EXPIRES_SOON", "SECOND_HAND", "PICK_IT_YOURSELF"]);

/** Whole cents, or null when the number is not a plain amount of euro cents (1e-7, 1.2345678, 1e21). */
function toCents(value: number): number | null {
  const text = String(value);
  if (!/^\d{1,14}(\.\d{1,6})?$/.test(text)) return null;
  const d = parseDecimalString(text).mul(100);
  return d.isInteger() ? d.toNumber() : null;
}

function italianDate(isoDate: string): string {
  const [y, m, d] = isoDate.split("-");
  return `${d}/${m}/${y}`;
}

/**
 * One Open Prices price → one observation, or the reason it is left out.
 * Conservative by design (spec §11.8 "quantità e prezzo interpretabili senza
 * ambiguità"): anything unclear is skipped and counted, never guessed.
 */
export function mapPrice(
  p: OpenPricesPriceJson,
  ctx: { locationExternalId: string; mappedCodes: ReadonlySet<string>; sinceDate: string; now: Date },
): ProviderObservation | { skip: SkipReason } {
  if (p.type !== "PRODUCT" || !p.product_code) return { skip: "not_product" };
  if (p.duplicate_of != null) return { skip: "duplicate" };
  if (p.location_id != null && String(p.location_id) !== ctx.locationExternalId) return { skip: "other_place" };
  if (!ctx.mappedCodes.has(p.product_code)) return { skip: "unmapped_code" };
  if (p.price == null) return { skip: "no_price" };
  // We store EUR only (spec §11.4 R1); the original currency stays in provenance.
  if (p.currency !== "EUR") return { skip: "currency" };
  // A per-kg/per-litre price of a packaged product is not the price of the package.
  if (p.price_per && p.price_per !== "UNIT") return { skip: "price_per_weight" };
  if (!p.date || !/^\d{4}-\d{2}-\d{2}$/.test(p.date)) return { skip: "no_date" };
  if (p.date > zonedDate(ctx.now)) return { skip: "future_date" };
  if (p.date < ctx.sinceDate) return { skip: "too_old" };

  const paid = toCents(p.price);
  if (paid === null) return { skip: "sub_cent" };
  // A zero price is a typo, not a free product: unknown stays unknown.
  if (paid === 0) return { skip: "no_price" };
  let priceCents = paid;
  let promotion: Promotion | null = null;
  if (p.price_is_discounted) {
    if (p.discount_type && NOT_REPRESENTATIVE.has(p.discount_type)) return { skip: "not_representative" };
    const regular = p.price_without_discount == null ? null : toCents(p.price_without_discount);
    // Without the regular price we cannot tell what the product normally costs.
    if (regular === null || regular < paid) return { skip: "regular_price_unknown" };
    priceCents = regular;
    const loyalty = p.discount_type === "LOYALTY_PROGRAM";
    promotion = {
      kind: loyalty ? "loyalty_price" : p.discount_type === "QUANTITY" ? "multi_buy" : "price_cut",
      priceCents: paid,
      requiresLoyaltyCard: loyalty,
      validFrom: zonedStartOfDay(p.date).toISOString(),
      validUntil: null,
      description: `${loyalty ? "Prezzo con carta" : "Sconto"} visto il ${italianDate(p.date)} su Open Prices; non sappiamo fino a quando vale.`,
      // The end of an observed discount is unknown: it is shown, never applied (spec §12.6).
      modeled: false,
    };
  }

  return {
    externalId: String(p.id),
    locationExternalId: ctx.locationExternalId,
    productCode: p.product_code,
    priceCents,
    observedOn: p.date,
    promotion,
    sourceUrl: `https://${OPEN_PRICES_HOST}/prices/${p.id}`,
    provenance: {
      adapter: "open-prices",
      adapterVersion: OPEN_PRICES_ADAPTER_VERSION,
      priceId: p.id,
      locationId: ctx.locationExternalId,
      originalPrice: String(p.price),
      originalCurrency: p.currency,
      discounted: p.price_is_discounted ?? false,
      discountType: p.discount_type ?? null,
      proofType: p.proof?.type ?? null,
      licence: "ODbL",
    },
  };
}

/** Classifies an HTTP answer or a network error (spec §22.3). */
export function classifyFailure(input: { status: number; retryAfterSeconds: number | null } | SafeFetchError | Error): ProviderFailure {
  if (input instanceof SafeFetchError) {
    return input.retryable ? { kind: "temporary", retryAfterSeconds: null, code: `network_${input.reason}` } : { kind: "incompatible", retryAfterSeconds: null, code: `fetch_${input.reason}` };
  }
  if (input instanceof Error) return { kind: "temporary", retryAfterSeconds: null, code: "network" };
  const { status, retryAfterSeconds } = input;
  if (status === 429) return { kind: "rate_limited", retryAfterSeconds, code: "http_429" };
  if (status === 401 || status === 403) return { kind: "blocked", retryAfterSeconds: null, code: `http_${status}` };
  if (status >= 500 || status === 408) return { kind: "temporary", retryAfterSeconds, code: `http_${status}` };
  // 400/404/410…: the API changed or our query is wrong. Do not hammer it.
  return { kind: "incompatible", retryAfterSeconds: null, code: `http_${status}` };
}

// ---------------------------------------------------------------------------
// Adapter
// ---------------------------------------------------------------------------

export class OpenPricesProvider implements PriceProvider {
  readonly key = "open-prices";
  readonly version = OPEN_PRICES_ADAPTER_VERSION;
  readonly isDemo = false;
  private readonly fetcher: SafeFetcher;
  private readonly limits: OpenPricesLimits;
  private readonly now: () => Date;

  constructor(options: { fetcher: SafeFetcher; limits: OpenPricesLimits; now?: () => Date }) {
    this.fetcher = options.fetcher;
    this.limits = options.limits;
    this.now = options.now ?? (() => new Date());
  }

  capabilities() {
    return ["contexts", "observations"] as const;
  }

  private provenance(sourceUrl: string | null): Provenance {
    return { providerKey: this.key, adapterVersion: this.version, fetchedAt: this.now().toISOString(), sourceUrl };
  }

  private async getJson<T>(url: URL, schema: z.ZodType<T>): Promise<{ ok: true; data: T } | { ok: false; failure: ProviderFailure }> {
    let res;
    try {
      res = await this.fetcher.fetch(url, {
        allowedHosts: [OPEN_PRICES_HOST],
        maxBytes: this.limits.maxResponseBytes,
        timeoutMs: this.limits.timeoutMs,
        maxRedirects: 0,
        accept: "application/json",
        // Uncached queries can take several seconds before the first byte (7.4 s seen on 17/12/2026).
        idleTimeoutMs: this.limits.timeoutMs,
      });
    } catch (err) {
      return { ok: false, failure: classifyFailure(err instanceof Error ? err : new Error(String(err))) };
    }
    if (res.status < 200 || res.status >= 300) return { ok: false, failure: classifyFailure(res) };
    let json: unknown;
    try {
      json = JSON.parse(res.body);
    } catch {
      return { ok: false, failure: { kind: "incompatible", retryAfterSeconds: null, code: "invalid_json" } };
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success) return { ok: false, failure: { kind: "incompatible", retryAfterSeconds: null, code: "unexpected_shape" } };
    return { ok: true, data: parsed.data };
  }

  async listContexts(area: AreaQuery): Promise<AdapterResult<ProviderLocation[]>> {
    if (area.kind === "online") return { status: "unsupported", data: null, provenance: this.provenance(null), limits: ["Open Prices non ha negozi online."] };
    const size = String(Math.min(Math.max(area.limit * 2, 10), 100));
    let url: URL;
    if (area.kind === "city") {
      url = new URL(`${OPEN_PRICES_API}/locations`);
      url.search = new URLSearchParams({
        osm_address_city__like: area.city ?? "",
        osm_address_country_code: area.countryCode ?? "IT",
        type: "OSM",
        price_count__gte: "1",
        order_by: "-price_count",
        size,
      }).toString();
    } else {
      url = new URL(`${OPEN_PRICES_API}/locations/nearby`);
      url.search = new URLSearchParams({ lat: String(area.lat), lon: String(area.lon), radius_km: String(area.radiusKm), size }).toString();
    }
    const res = await this.getJson(url, LocationPage);
    if (!res.ok) return { status: "unavailable", data: null, provenance: this.provenance(null), limits: [], failure: res.failure };
    const places = res.data.items
      .map(mapLocation)
      .filter((l): l is ProviderLocation => l !== null && l.priceCount > 0)
      .sort((a, b) => b.priceCount - a.priceCount || Number(a.externalId) - Number(b.externalId));
    const limits = ["Solo negozi fisici con almeno un prezzo; Open Prices non dice cosa c'è oggi sugli scaffali."];
    if (places.length > area.limit) limits.push(`Solo i ${area.limit} negozi con più prezzi.`);
    return { status: "ok", data: places.slice(0, area.limit), provenance: this.provenance(null), limits };
  }

  /**
   * Prices of the given codes at one place, newest first, one page of at most 100.
   * Returns the mapped observations; skipped prices are counted in `limits`.
   */
  async observations(locationExternalId: string, productCodes: string[], sinceDate: string): Promise<AdapterResult<ProviderObservation[]>> {
    if (productCodes.length === 0) return { status: "ok", data: [], provenance: this.provenance(null), limits: [] };
    const url = new URL(`${OPEN_PRICES_API}/prices`);
    url.search = new URLSearchParams({
      location_id: locationExternalId,
      product_code__in: [...productCodes].sort().join(","),
      date__gte: sinceDate,
      type: "PRODUCT",
      order_by: "-date",
      size: "100",
    }).toString();
    const res = await this.getJson(url, PricePage);
    if (!res.ok) return { status: "unavailable", data: null, provenance: this.provenance(null), limits: [], failure: res.failure };
    const mappedCodes = new Set(productCodes);
    const out: ProviderObservation[] = [];
    const skipped = new Map<SkipReason, number>();
    for (const p of res.data.items) {
      const m = mapPrice(p, { locationExternalId, mappedCodes, sinceDate, now: this.now() });
      if ("skip" in m) skipped.set(m.skip, (skipped.get(m.skip) ?? 0) + 1);
      else out.push(m);
    }
    const limits = [...skipped.entries()].sort().map(([reason, n]) => `skipped:${reason}=${n}`);
    const partial = (res.data.pages ?? 1) > 1;
    if (partial) limits.push("Solo i 100 prezzi più recenti.");
    return { status: partial ? "partial" : "ok", data: out, provenance: this.provenance(null), limits };
  }
}
