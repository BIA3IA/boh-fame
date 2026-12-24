import { ANY_SITE_SOURCE_KEY, type SourceLimits, type SourcePermissions } from "@boh/contracts";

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

/**
 * Public imports (owner's decision, 18/12/2026, docs/decisions.md): title, ingredients and steps
 * readable by everyone. For third-party sources `publishImagesAllowed` means the source's own
 * image URL is shown as a link (hotlinked); the app never downloads or rehosts it.
 */
const PUBLISH_AS_LINKED = { publishMetadataAllowed: true, publishInstructionsAllowed: true, publishImagesAllowed: true } as const;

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
    // Synthetic recipes written for this project: development and tests only. Production deletes
    // them at start (removeSampleCatalog, docs/decisions.md 18/12/2026); nothing fetched.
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
    // Owner's decisions (docs/sources.md#giallozafferano): fetch on the user's request (16/12/2026);
    // since 18/12/2026, taken after being told the site's terms limit reproduction and
    // republication, a saved import is public: metadata, ingredients and steps for everyone,
    // with source and link. The photo is only linked from the source, never downloaded or
    // rehosted. Nothing is sent to AI models.
    status: "enabled",
    permissions: { ...OFF, fetchAllowed: true, storePrivateAllowed: true, ...PUBLISH_AS_LINKED },
    limits: DEFAULT_LIMITS,
    rightsReference: "docs/sources.md#giallozafferano",
    reviewedAt: new Date("2026-12-18T00:00:00Z"),
    parserVersion: "jsonld-1",
  },
  {
    key: "tiktok",
    name: "TikTok",
    // Short links are resolved from their redirect; the oEmbed answer comes from www.tiktok.com.
    allowedHosts: ["www.tiktok.com", "tiktok.com", "m.tiktok.com", "vm.tiktok.com", "vt.tiktok.com"],
    // Owner's request (16/12/2026, docs/sources.md#tiktok): public oEmbed only (caption, author,
    // thumbnail link). Since 18/12/2026 (owner's decision) a saved import is public, with author
    // and link to the video. Video, audio and thumbnail are never downloaded or rehosted.
    // sendToAIAllowed: the owner's decision of 22/12/2026. The caption goes to the
    // AI provider with the key of who is importing (docs/algoritmi/chiavi-ai.md), never ours.
    status: "enabled",
    permissions: { ...OFF, fetchAllowed: true, storePrivateAllowed: true, sendToAIAllowed: true, ...PUBLISH_AS_LINKED },
    limits: { rateLimitPerMinute: 6, timeoutMs: 10_000, maxResponseBytes: 256 * 1024 },
    rightsReference: "docs/sources.md#tiktok",
    reviewedAt: new Date("2026-12-22T00:00:00Z"),
    parserVersion: "tiktok-oembed-1",
  },
  {
    key: ANY_SITE_SOURCE_KEY,
    name: "Altri siti",
    // No list: any public site without an entry of its own, by the rule in apps/api/src/import/web-source.ts.
    allowedHosts: [],
    // Owner's decision (22/12/2026, docs/sources.md#web): a recipe imported from any site is public
    // at once, with source and link, without approving the site first. robots.txt is read before
    // each page; the limits below are per site.
    // sendToAIAllowed (22/12/2026, docs/decisions.md): only the visible text of a page without a structured
    // recipe, with the key of who is importing, and never where the site's robots.txt turns AI systems away.
    status: "enabled",
    permissions: { ...OFF, fetchAllowed: true, storePrivateAllowed: true, sendToAIAllowed: true, ...PUBLISH_AS_LINKED },
    limits: DEFAULT_LIMITS,
    rightsReference: "docs/sources.md#web",
    reviewedAt: new Date("2026-12-22T00:00:00Z"),
    parserVersion: "jsonld-1",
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
  policy: {
    freshnessMaxAgeHours: number;
    /** Its prices are not known to be those of the user's store: they estimate a cost, never prove a budget. */
    indicative?: boolean;
    /**
     * Stores, products and prices only for people with an account, and never in a room: to set on
     * every source we read from a chain's own site (docs/decisions.md, «I prezzi letti dai siti
     * delle catene solo a chi ha un account»). The API enforces it (`pricing/visibility.ts`).
     * Set it before the source is enabled, never on one already in use: a round
     * already started with one of its stores could not be closed any more (404 at the choice).
     */
    accountOnly?: true;
    refresh?: ProviderRefreshPolicy;
  };
  notes: string;
}

/** An area a provider refresh covers: a city by name, or a circle around a point. */
export type RefreshArea =
  | { key: string; label: string; kind: "city"; city: string; countryCode: string }
  | { key: string; label: string; kind: "nearby"; lat: number; lon: number; radiusKm: number }
  /** An online shop: the provider decides which store or area its prices belong to. */
  | { key: string; label: string; kind: "online" };

/**
 * Scheduled refresh of a real provider (spec §22.4). `enabled` is the registry
 * flag: it is code, re-applied by every seed, and only turned on together with
 * the evidence in docs/sources.md (spec §11.8). It still needs
 * PROVIDER_REFRESH_ENABLED=true and the provider status "enabled" in the database
 * (the operator's kill switch, which seeding never overrides).
 */
export interface ProviderRefreshPolicy {
  enabled: boolean;
  /** Requests per minute to the provider, across all jobs of this process. */
  rateLimitPerMinute: number;
  timeoutMs: number;
  maxResponseBytes: number;
  /** Only prices observed in the last N days are fetched; older ones are history. */
  lookbackDays: number;
  /** At most this many places per area (largest price count first). */
  maxLocationsPerArea: number;
  areas: RefreshArea[];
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
    // The adapter exists (M6) but the activation gate of spec §11.8 is not passed:
    // the 17/12/2026 sample found 91 prices in Milano (newest 36 days old) and none
    // within 30 km of San Giorgio Scarampi (docs/sources.md#open-prices). Refresh stays off.
    capabilities: ["contexts", "observations"],
    policy: {
      freshnessMaxAgeHours: DEFAULT_FRESHNESS_HOURS,
      refresh: {
        enabled: false,
        rateLimitPerMinute: 10,
        timeoutMs: 15_000,
        maxResponseBytes: 2 * 1024 * 1024,
        lookbackDays: 30,
        maxLocationsPerArea: 25,
        areas: [
          { key: "milano", label: "Milano", kind: "city", city: "Milano", countryCode: "IT" },
          // San Giorgio Scarampi (AT), near Roccaverano: the owner's mountain area.
          { key: "langa-astigiana", label: "San Giorgio Scarampi e dintorni", kind: "nearby", lat: 44.6115, lon: 8.2425, radiusKm: 30 },
        ],
      },
    },
    notes: "Prezzi raccolti dalla comunità Open Food Facts (licenza ODbL). Collegata ma non attiva: nelle nostre zone i dati sono ancora troppo pochi e vecchi.",
  },
  {
    key: "esselunga",
    name: "Esselunga online, prezzi indicativi",
    adapter: "esselunga",
    // Owner's decision of 18/12/2026 (docs/decisions.md, docs/sources.md#esselunga): the shop's
    // internal anonymous API may be used for this private app, accepting the terms-of-use risk.
    // On 23/12/2026 the owner waived the hand comparison of spec §11.8 for this source: nobody has
    // checked these prices against a store. They belong to an unnamed default store that the site
    // itself hides; choosing one needs the reCAPTCHA address check, which is never automated.
    // On in the code; nothing is read until the server has PROVIDER_REFRESH_ENABLED=true
    // (docs/sources.md#esselunga). Migration 0041 turns it on where the row already exists.
    status: "enabled",
    isDemo: false,
    capabilities: ["contexts", "observations", "promotions"],
    policy: {
      freshnessMaxAgeHours: DEFAULT_FRESHNESS_HOURS,
      accountOnly: true,
      indicative: true,
      refresh: {
        enabled: true,
        // One product page every 2 s within a job, a daily run, approved codes only.
        rateLimitPerMinute: 30,
        timeoutMs: 15_000,
        // The shop's navigation answer (store and flags) is about 0.9 MB of JSON.
        maxResponseBytes: 2 * 1024 * 1024,
        lookbackDays: 1,
        maxLocationsPerArea: 1,
        areas: [{ key: "spesaonline", label: "Esselunga Spesa Online", kind: "online" }],
      },
    },
    notes: "Prezzi indicativi, letti dal sito della spesa online. Il sito non dice di quale negozio sono: nel tuo possono essere diversi, e nessuno li ha confrontati con un negozio. Li vede solo chi ha un account.",
  },
  {
    key: "ingest",
    name: "Catalogo caricato",
    adapter: "ingest",
    // Stores and prices pushed by a script to the hidden /api/v1/ingest endpoints
    // (docs/decisions.md, «Caricamento di negozi e prezzi»; docs/sources.md#ingest).
    // Enabled by the owner on 22/12/2026 before the check of spec §11.8: where the data comes from
    // and the comparison by hand are still missing, and the note below says so on the site.
    status: "enabled",
    isDemo: false,
    capabilities: ["contexts", "products", "observations"],
    // A one-off load is not refreshed every day: like a price checked by hand, it proves a budget for a week.
    policy: { freshnessMaxAgeHours: 24 * 7 },
    notes: "Negozi e prezzi caricati in blocco da un catalogo esterno. Non li abbiamo ancora confrontati con i negozi: alla cassa il prezzo può essere diverso.",
  },
  {
    key: "chain-lists",
    name: "Listini delle catene",
    adapter: "chain-lists",
    // Prices and offers of a whole chain, read from its public pages by the owner's own reader and pushed
    // to the hidden /api/v1/ingest/chains endpoints (docs/sources.md#chain-lists). Turned on by the owner
    // on 23/12/2026, only for people with an account. No `refresh`: Boh Fame never reads the chains.
    status: "enabled",
    isDemo: false,
    capabilities: ["contexts", "products", "observations"],
    // Read once a week: nine days leave room for a late reading, then a price no longer proves a budget.
    policy: { freshnessMaxAgeHours: 24 * 9, accountOnly: true },
    notes: "Prezzi e offerte delle catene, letti una volta a settimana dalle loro pagine pubbliche. Valgono per tutti i negozi della catena. Li vede solo chi ha un account.",
  },
  {
    key: "open-food-facts",
    name: "Open Food Facts (prodotti)",
    adapter: "open-food-facts",
    // Products by barcode, one at a time, when a person scans one (docs/sources.md#open-food-facts).
    // Turned on by the owner on 24/12/2026, who gave up the trial on 20 real codes: nobody checked it.
    // No `refresh`: nothing here is ever scheduled, and it never gives a price. OFF_LOOKUP_ENABLED must
    // be on too.
    status: "enabled",
    isDemo: false,
    capabilities: ["products"],
    // About prices, which it has none of; how long a product is kept is in apps/api/src/providers/open-food-facts.ts.
    policy: { freshnessMaxAgeHours: DEFAULT_FRESHNESS_HOURS },
    notes: "Nome, marca, quantità e allergeni di un prodotto dal suo codice a barre, scritti dalla comunità (licenza ODbL). Non dà prezzi. Non li abbiamo controllati su prodotti veri: per gli allergeni guarda sempre l'etichetta.",
  },
];
