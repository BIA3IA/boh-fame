import type { PriceObservation, SalesContext } from "@boh/contracts";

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

export interface AdapterResult<T> {
  status: AdapterStatus;
  data: T | null;
  provenance: Provenance;
  limits: string[];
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

export interface PriceProvider {
  readonly key: string;
  readonly version: string;
  readonly isDemo: boolean;
  capabilities(): readonly ("contexts" | "products" | "observations" | "promotions")[];
  listContexts(query: { text?: string }): Promise<AdapterResult<Omit<SalesContext, "id" | "providerId">[]>>;
  observations(contextExternalId: string, productExternalIds: string[]): Promise<AdapterResult<Omit<PriceObservation, "id" | "productId" | "contextId">[]>>;
}
