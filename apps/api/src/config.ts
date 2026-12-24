import { z } from "zod";

const bool = z
  .enum(["true", "false"])
  .transform((v) => v === "true");

/**
 * Environment configuration (spec §24.5). Every variable has a development
 * default, a validation rule and a documented behaviour when absent.
 */
const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  /**
   * Public origin of the site. Normalized to scheme://host[:port]: a trailing
   * slash or a path would never equal a browser's Origin header (every write
   * refused) and would break the OIDC redirect URI.
   */
  APP_ORIGIN: z
    .url({ protocol: /^https?$/ })
    .default("http://localhost:5173")
    .transform((v) => new URL(v).origin),
  PORT: z.coerce.number().int().min(0).max(65535).default(3000),
  DATABASE_URL: z.string().min(1, "DATABASE_URL è obbligatoria"),
  SESSION_COOKIE_NAME: z.string().regex(/^[A-Za-z0-9_-]+$/).optional(),
  SESSION_IDLE_DAYS: z.coerce.number().int().min(1).max(365).default(90),
  /**
   * Accounts keep their data for this many days after the last activity on any
   * device (guests: SESSION_IDLE_DAYS). Each browser session still ends after
   * SESSION_IDLE_DAYS of disuse; signing in again brings the data back.
   */
  ACCOUNT_IDLE_DAYS: z.coerce.number().int().min(30).max(3650).default(730),
  ROOM_TTL_HOURS: z.coerce.number().int().min(1).default(72),
  ROOM_MAX_MEMBERS: z.coerce.number().int().min(2).max(50).default(12),
  /** People in one house (docs/algoritmi/condivisione.md §3.1; owner's decision of 18/12/2026: 6). */
  HOUSE_MAX_MEMBERS: z.coerce.number().int().min(2).max(20).default(6),
  /** Houses one person can be in at the same time (same decision: 5). */
  HOUSES_PER_PERSON: z.coerce.number().int().min(1).max(20).default(5),
  PRICE_MAX_AGE_HOURS: z.coerce.number().int().min(1).default(24),
  QUOTE_RECHECK_MINUTES: z.coerce.number().int().min(1).default(15),
  IMPORT_MAX_URLS: z.coerce.number().int().min(1).max(20).default(20),
  IMPORT_MAX_BYTES: z.coerce.number().int().min(1024).default(5 * 1024 * 1024),
  /** In-process job worker (imports). Off only for special deployments; tests drive it directly. */
  IMPORT_WORKER_ENABLED: bool.default(true),
  /**
   * Tests only: send every validated import fetch to this local fixture server
   * (http, same path). URL validation and host allowlists still apply to the
   * original address. Refused in production.
   */
  IMPORT_TEST_UPSTREAM: z.url().optional(),
  /**
   * «Negozi vicini» (docs/sources.md, «OpenStreetMap»): the server asks Overpass for
   * shops and Nominatim for typed places. Off is the kill switch the OSM usage
   * policies ask apps to have: the page then offers only stores added by hand.
   */
  OSM_PLACES_ENABLED: bool.default(true),
  /**
   * Overpass endpoints, tried in order (comma-separated, https). The main instance
   * (overpass-api.de) asks websites and apps not to use it, so it is not a default.
   */
  OSM_OVERPASS_URLS: z
    .string()
    .default("https://overpass.private.coffee/api/interpreter,https://ovp.dresel.systems/api/interpreter")
    .transform((v) => v.split(",").map((u) => u.trim()).filter(Boolean))
    .pipe(z.array(z.url({ protocol: /^https$/ })).min(1)),
  OSM_NOMINATIM_URL: z.url({ protocol: /^https$/ }).default("https://nominatim.openstreetmap.org/search"),
  /**
   * Tests only: send every OpenStreetMap request to this local fixture server (http,
   * same path and query), like IMPORT_TEST_UPSTREAM. Refused in production.
   */
  PLACES_TEST_UPSTREAM: z.url().optional(),
  /**
   * Global switch for scheduled price refreshes (spec §22.4). Off by default; a
   * provider also needs its registry flag (policy.refresh.enabled) and the
   * status "enabled" in the database (the operator's kill switch).
   */
  PROVIDER_REFRESH_ENABLED: bool.default(false),
  /**
   * Open Food Facts, for a barcode we don't know (docs/sources.md, «open-food-facts»). Off by
   * default; it also needs its row in the registry to be "enabled", as the seed makes it. Their test
   * server (world.openfoodfacts.net) wants a login, that we don't send.
   */
  OFF_LOOKUP_ENABLED: bool.default(false),
  OFF_BASE_URL: z.url({ protocol: /^https$/ }).default("https://world.openfoodfacts.org"),
  /** Daily retention cleanup (spec §23.7) in the in-process worker. */
  RETENTION_ENABLED: bool.default(true),
  /**
   * The daily job that re-reads saved recipe lines with the matcher of today (alimenti.md §6.8,
   * §10 step 8): «count» only counts and logs what it would change (the trial run), «apply»
   * writes, «off» skips it. `ops.js relink` runs it by hand.
   */
  CATALOG_RELINK: z.enum(["off", "count", "apply"]).default("count"),
  /** Abuse limits (spec §23.6): per session, with an IP fallback. Off only for local experiments. */
  RATE_LIMIT_ENABLED: bool.default(true),
  /**
   * New guest sessions one address may create in an hour (spec §23.6). The end-to-end suite
   * raises it: every browser test starts as a new guest from 127.0.0.1. Production keeps 30;
   * the 10 000 cap only stops a typo from switching the limit off.
   */
  GUEST_SESSIONS_PER_HOUR: z.coerce.number().int().min(1).max(10_000).default(30),
  /**
   * Behind a reverse proxy (Caddy in production): take the client address from the
   * last X-Forwarded-For entry. Never enable without a proxy that overwrites it.
   */
  TRUST_PROXY: bool.default(false),
  /** Off unless explicitly enabled: demo data must never be a production fallback. */
  DEMO_MODE: bool.default(false),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
  /**
   * Sign in with OpenID Connect (spec §17.1): PocketID, the owner's self-hosted
   * passkey provider (docs/decisions.md, "Accesso con PocketID"). All three or
   * none; absent means guests only. The issuer is exactly the provider's `iss`
   * (endpoints come from its discovery document); https in production, http
   * also accepted elsewhere (local provider, tests). Never logged, never VITE_*.
   */
  OIDC_ISSUER: z.url({ protocol: /^https?$/ }).optional(),
  OIDC_CLIENT_ID: z.string().trim().min(1).optional(),
  OIDC_CLIENT_SECRET: z.string().trim().min(1).optional(),
  /** Provider name shown on the sign-in button ("Accedi con …"). */
  OIDC_NAME: z.string().trim().min(1).max(40).default("PocketID"),
  /** Comma-separated verified emails allowed to sign in. Unset: anyone the provider lets through. */
  AUTH_ALLOWED_EMAILS: z.string().optional(),
  /**
   * Encrypts the personal AI keys people save in Settings (docs/algoritmi/chiavi-ai.md): each pays
   * for their own TikTok imports, the server has no key. Unset: nobody can save one and TikTok
   * links answer «not available now»; the rest works. Changed: the keys have to be typed again.
   * Never logged, never VITE_*.
   */
  AI_KEYS_SECRET: z.string().min(32, "AI_KEYS_SECRET: almeno 32 caratteri").optional(),
  /** Tests only: a fake AI provider on this address instead of the real one. Refused in production. */
  AI_TEST_UPSTREAM: z.url().optional(),
  /**
   * «Aggiungi il video» on TikTok drafts (docs/algoritmi/import.md §7): the video goes to
   * the `transcriber` service, whisper.cpp hears the recipe. Off by default; on only after
   * the measurement on Drago Nero. Off, the review page shows nothing of it.
   */
  TRANSCRIBE_ENABLED: bool.default(false),
  /** The transcriber on the internal network, e.g. http://transcriber:3000. Required when enabled. */
  TRANSCRIBER_URL: z.url({ protocol: /^https?$/ }).optional(),
  /** Shared secret with the transcriber (same value there). Required when enabled. Never logged. */
  TRANSCRIBER_TOKEN: z.string().min(32, "TRANSCRIBER_TOKEN: almeno 32 caratteri").optional(),
  /**
   * Bearer token of the hidden bulk-load endpoints `/api/v1/ingest/*` (docs/decisions.md,
   * «Caricamento di negozi e prezzi»). Unset: they do not exist (404). Never logged, never VITE_*.
   */
  INGEST_TOKEN: z.string().min(32, "INGEST_TOKEN: almeno 32 caratteri").optional(),
  /**
   * Bearer token of whoever generates the audio of the steps, `/api/v1/voice/*` (docs/algoritmi/
   * voce-cucina.md). Another one than INGEST_TOKEN. Unset: no personal voice anywhere, every path of
   * it answers 404 and the device reads. Never logged, never VITE_*.
   */
  VOICE_TOKEN: z.string().min(32, "VOICE_TOKEN: almeno 32 caratteri").optional(),
  /** Built web app to serve from the same origin (production). */
  WEB_DIST_DIR: z.string().optional(),
});

export type Config = z.infer<typeof EnvSchema> & {
  sessionCookieName: string;
  secureCookies: boolean;
  /** Lowercased allowlist, or null when anyone the provider lets through may sign in. */
  authAllowedEmails: string[] | null;
  oidcEnabled: boolean;
};

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  // `VAR=` in a .env file means "not set" (Docker passes it through as an empty string).
  const present = Object.fromEntries(Object.entries(env).filter(([, v]) => v !== undefined && v.trim() !== ""));
  const parsed = EnvSchema.safeParse(present);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`Configurazione non valida:\n${issues}`);
  }
  const cfg = parsed.data;
  const secureCookies = cfg.APP_ORIGIN.startsWith("https://");
  if (cfg.NODE_ENV === "production" && !secureCookies) {
    throw new Error("In produzione APP_ORIGIN deve essere https://");
  }
  if (cfg.NODE_ENV === "production" && cfg.IMPORT_TEST_UPSTREAM) {
    throw new Error("IMPORT_TEST_UPSTREAM è solo per i test e non può essere usata in produzione");
  }
  if (cfg.NODE_ENV === "production" && cfg.PLACES_TEST_UPSTREAM) {
    throw new Error("PLACES_TEST_UPSTREAM è solo per i test e non può essere usata in produzione");
  }
  if (cfg.NODE_ENV === "production" && cfg.AI_TEST_UPSTREAM) {
    throw new Error("AI_TEST_UPSTREAM è solo per i test e non può essere usata in produzione");
  }
  if (cfg.TRANSCRIBE_ENABLED && (!cfg.TRANSCRIBER_URL || !cfg.TRANSCRIBER_TOKEN)) {
    throw new Error("Con TRANSCRIBE_ENABLED=true servono TRANSCRIBER_URL e TRANSCRIBER_TOKEN");
  }
  if (cfg.VOICE_TOKEN && cfg.VOICE_TOKEN === cfg.INGEST_TOKEN) {
    throw new Error("VOICE_TOKEN deve essere diversa da INGEST_TOKEN");
  }
  const oidcSet = [cfg.OIDC_ISSUER, cfg.OIDC_CLIENT_ID, cfg.OIDC_CLIENT_SECRET].filter(Boolean).length;
  if (oidcSet !== 0 && oidcSet !== 3) {
    throw new Error("OIDC_ISSUER, OIDC_CLIENT_ID e OIDC_CLIENT_SECRET vanno impostate insieme (oppure nessuna)");
  }
  if (cfg.OIDC_ISSUER) {
    const issuer = new URL(cfg.OIDC_ISSUER);
    if (issuer.search || issuer.hash) throw new Error("OIDC_ISSUER non può avere query né frammento");
    if (cfg.NODE_ENV === "production" && issuer.protocol !== "https:") throw new Error("In produzione OIDC_ISSUER deve essere https://");
  }
  const allowed = (cfg.AUTH_ALLOWED_EMAILS ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  if (allowed.some((e) => !z.email().safeParse(e).success)) {
    throw new Error("AUTH_ALLOWED_EMAILS: ogni voce deve essere un indirizzo email, separato da virgole");
  }
  return {
    ...cfg,
    authAllowedEmails: allowed.length ? allowed : null,
    oidcEnabled: oidcSet === 3,
    // __Host- requires Secure + Path=/ and no Domain, which pins the cookie to this origin.
    sessionCookieName: cfg.SESSION_COOKIE_NAME ?? (secureCookies ? "__Host-bohfame" : "bohfame_session"),
    secureCookies,
  };
}
