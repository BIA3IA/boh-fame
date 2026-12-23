import type { Availability, Promotion, Quantity } from "@boh/contracts";
import type { LatLon } from "@boh/domain";

/**
 * Adapter contracts (spec §20.8). Adapters never write public recipes and
 * never compute a personal budget. Every result says who produced it, when,
 * and with which limits; "unsupported", "partial" and "unavailable" are
 * normal outcomes, not exceptions that break the domain.
 */
export type AdapterStatus = "ok" | "partial" | "unsupported" | "unavailable";

export interface Provenance {
  providerKey: string;
  adapterVersion: string;
  fetchedAt: string;
  sourceUrl: string | null;
}

/**
 * Why a provider call failed, classified for the job runner (spec §22.3):
 * temporary → retry with backoff; rate_limited → wait Retry-After;
 * blocked / incompatible → stop and degrade the provider, never work around it.
 */
export interface ProviderFailure {
  kind: "temporary" | "rate_limited" | "blocked" | "incompatible";
  retryAfterSeconds: number | null;
  /** Short classified code for logs and `price_providers.last_error` (no URLs, no payloads). */
  code: string;
}

export interface AdapterResult<T> {
  status: AdapterStatus;
  data: T | null;
  provenance: Provenance;
  limits: string[];
  failure?: ProviderFailure;
  /**
   * The call stopped early to stay within its time budget and can be called
   * again to continue (already-read items come from the adapter's cache).
   */
  more?: boolean;
  /**
   * Products the provider answered about, in a way that makes the prices stored
   * before unusable (gone, another package, another barcode). The caller stops
   * using them; a later good read brings the product back.
   */
  withdrawn?: { productCode: string; reason: string }[];
}

/** What a person approved for a provider's product code: checked against what the provider shows today. */
export interface ApprovedProduct {
  usable: Quantity;
  gtin: string | null;
}

export interface RecipeDraftExtract {
  title: string | null;
  rawIngredients: string[];
  rawSteps: { section: string | null; text: string }[];
  rawYield: string | null;
  canonicalUrl: string;
}

export interface RecipeProvider {
  readonly key: string;
  readonly version: string;
  capabilities(): readonly ("fetch" | "jsonld" | "html_selectors")[];
  /** Pure check against the provider's host allowlist; no network. */
  acceptsUrl(url: URL): boolean;
  /** Fetches through the shared safe HTTP client and returns drafts, never published recipes. */
  extract(url: URL): Promise<AdapterResult<RecipeDraftExtract[]>>;
}

/**
 * A place where the provider has prices: becomes a public sales context. A
 * physical shop by default; an online shop's area has `channel: "online"`.
 */
export interface ProviderLocation {
  externalId: string;
  /** Default "physical" (a shop on a map). */
  channel?: "physical" | "online";
  name: string;
  brand: string | null;
  city: string | null;
  postalCode: string | null;
  countryCode: string | null;
  /** Missing when the provider does not say where it is. */
  position?: LatLon;
  priceCount: number;
}

/** One price of one package, as observed by the provider, already validated. */
export interface ProviderObservation {
  externalId: string;
  locationExternalId: string;
  productCode: string;
  /** Regular price of the selling unit, integer cents, EUR. */
  priceCents: number;
  /** Day of the observation (YYYY-MM-DD) in Rome. */
  observedOn: string;
  /**
   * The instant, when the provider shows the price live (an online shop read at
   * that moment). Absent: only the day is known (spec §11.7).
   */
  observedAt?: string;
  /** Stock as the provider states it; absent means unknown (spec §11.3). */
  availability?: Availability;
  /**
   * The provider's discount. It lowers a total only when `modeled` (known kind,
   * dates and conditions, spec §12.6); Open Prices discounts never are.
   */
  promotion: Promotion | null;
  sourceUrl: string;
  /**
   * Stored with the price. `priceRole: "offer_only"` marks a price that is only an
   * offer, never a base price (docs/algoritmi/spesa.md A.5); absent means a full price.
   */
  provenance: Record<string, string | number | boolean | null>;
}

export interface AreaQuery {
  /** "online": the provider's online shop, whose area the provider decides. */
  kind: "city" | "nearby" | "online";
  city?: string;
  countryCode?: string;
  lat?: number;
  lon?: number;
  radiusKm?: number;
  limit: number;
}

export interface PriceProvider {
  readonly key: string;
  readonly version: string;
  readonly isDemo: boolean;
  capabilities(): readonly ("contexts" | "products" | "observations" | "promotions")[];
  /** Places with prices in an area, largest price count first. */
  listContexts(area: AreaQuery): Promise<AdapterResult<ProviderLocation[]>>;
  /**
   * Prices for the given product codes at one place, observed on or after `sinceDate`.
   * `approved` (code → reviewed package and barcode) lets an adapter that sees them
   * check that the product is still the approved one; adapters that cannot ignore it.
   */
  observations(
    locationExternalId: string,
    productCodes: string[],
    sinceDate: string,
    approved?: ReadonlyMap<string, ApprovedProduct>,
  ): Promise<AdapterResult<ProviderObservation[]>>;
}
