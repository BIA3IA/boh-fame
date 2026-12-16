import type { SourceLimits, SourcePermissions } from "@boh/contracts";

/**
 * Initial source registry (spec §8.3, §M0.8). Nothing is enabled on assumption:
 * third-party sources start "evaluating" with every permission off until the
 * owner's decision and the evidence are recorded in docs/sources.md.
 */
export interface RecipeSourceSeed {
  key: string;
  name: string;
  allowedHosts: string[];
  status: "disabled" | "evaluating" | "enabled" | "degraded";
  permissions: SourcePermissions;
  limits: SourceLimits;
  rightsReference: string | null;
  parserVersion: string | null;
}

const DEFAULT_LIMITS: SourceLimits = { rateLimitPerMinute: 6, timeoutMs: 10_000, maxResponseBytes: 5 * 1024 * 1024 };
const OFF: SourcePermissions = {
  fetchAllowed: false,
  storePrivateAllowed: false,
  publishMetadataAllowed: false,
  publishInstructionsAllowed: false,
  publishImagesAllowed: false,
  sendToAIAllowed: false,
};

export const RECIPE_SOURCES: RecipeSourceSeed[] = [
  {
    key: "own",
    name: "Ricette inserite a mano",
    allowedHosts: [],
    status: "enabled",
    // Nothing to fetch. Visibility of each recipe still follows its owner and scope.
    permissions: { ...OFF, storePrivateAllowed: true, publishMetadataAllowed: true, publishInstructionsAllowed: true, publishImagesAllowed: true },
    limits: DEFAULT_LIMITS,
    rightsReference: "Contenuti scritti dagli utenti di Boh, fame.",
    parserVersion: null,
  },
  {
    key: "boh-fame",
    name: "Boh, fame.",
    allowedHosts: [],
    status: "enabled",
    // Original recipes written for this project: public catalog, nothing fetched.
    permissions: { ...OFF, storePrivateAllowed: true, publishMetadataAllowed: true, publishInstructionsAllowed: true, publishImagesAllowed: true },
    limits: DEFAULT_LIMITS,
    rightsReference: "Testi originali scritti per Boh, fame. (packages/db/seed-data/recipes)",
    parserVersion: null,
  },
  {
    key: "giallozafferano",
    name: "GialloZafferano",
    allowedHosts: ["www.giallozafferano.it", "ricette.giallozafferano.it"],
    status: "evaluating",
    permissions: OFF,
    limits: DEFAULT_LIMITS,
    rightsReference: "docs/sources.md#giallozafferano",
    parserVersion: null,
  },
];

export interface PriceProviderSeed {
  key: string;
  name: string;
  adapter: string;
  status: "disabled" | "evaluating" | "enabled" | "degraded";
  isDemo: boolean;
  capabilities: string[];
  /** Freshness limit for "entro il budget stimato" (spec §11.7: configurable per provider). */
  policy: { freshnessMaxAgeHours: number };
  notes: string;
}

/** Spec default: observations no older than 24 hours (spec §11.7). */
export const DEFAULT_FRESHNESS_HOURS = 24;

export const PRICE_PROVIDERS: PriceProviderSeed[] = [
  {
    key: "demo",
    name: "Prezzi dimostrativi",
    adapter: "demo",
    status: "enabled",
    isDemo: true,
    capabilities: ["contexts", "observations"],
    // Demo prices are seeded once: a year keeps the demo usable; never applies to real data.
    policy: { freshnessMaxAgeHours: 24 * 365 },
    notes: "Dati inventati per provare il sito. Non compaiono mai nella versione con prezzi reali.",
  },
  {
    key: "manual",
    name: "Prezzi inseriti da te",
    adapter: "manual",
    status: "enabled",
    isDemo: false,
    capabilities: ["observations"],
    // A price you checked yourself stays usable for a week (decision M3, docs/decisions.md).
    policy: { freshnessMaxAgeHours: 24 * 7 },
    notes: "Prezzi che inserisci tu: restano privati e sono sempre segnati come «Inserito da te».",
  },
  {
    key: "open-prices",
    name: "Open Prices (Open Food Facts)",
    adapter: "open-prices",
    status: "evaluating",
    isDemo: false,
    capabilities: [],
    policy: { freshnessMaxAgeHours: DEFAULT_FRESHNESS_HOURS },
    notes: "Fonte candidata per Milano e San Giorgio. Copertura e condizioni d'uso ancora da verificare: per ora non fornisce prezzi.",
  },
];
