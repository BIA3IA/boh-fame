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
  /** When the evidence in docs/sources.md was last reviewed. */
  reviewedAt: Date | null;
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
    reviewedAt: null,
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
    reviewedAt: null,
    parserVersion: null,
  },
  {
    key: "giallozafferano",
    name: "GialloZafferano",
    allowedHosts: ["www.giallozafferano.it", "ricette.giallozafferano.it"],
    // Owner's decision (16/12/2026, docs/sources.md#giallozafferano): private use only.
    // Fetch on the user's request and keep a private copy; nothing is ever published,
    // photos are only linked, and nothing is sent to AI models.
    status: "enabled",
    permissions: { ...OFF, fetchAllowed: true, storePrivateAllowed: true },
    limits: DEFAULT_LIMITS,
    rightsReference: "docs/sources.md#giallozafferano",
    reviewedAt: new Date("2026-12-16T00:00:00Z"),
    parserVersion: "jsonld-1",
  },
  {
    key: "tiktok",
    name: "TikTok",
    // Short links are resolved from their redirect; the oEmbed answer comes from www.tiktok.com.
    allowedHosts: ["www.tiktok.com", "tiktok.com", "m.tiktok.com", "vm.tiktok.com", "vt.tiktok.com"],
    // Owner's request (16/12/2026, docs/sources.md#tiktok): public oEmbed only (caption, author,
    // thumbnail link). Private copy on the user's request; video, audio and thumbnail are never
    // downloaded or published. sendToAIAllowed stays false until the owner turns it on here.
    status: "enabled",
    permissions: { ...OFF, fetchAllowed: true, storePrivateAllowed: true },
    limits: { rateLimitPerMinute: 6, timeoutMs: 10_000, maxResponseBytes: 256 * 1024 },
    rightsReference: "docs/sources.md#tiktok",
    reviewedAt: new Date("2026-12-17T00:00:00Z"),
    parserVersion: "tiktok-oembed-1",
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
