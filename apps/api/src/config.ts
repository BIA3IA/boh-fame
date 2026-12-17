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
   * Global switch for scheduled price refreshes (spec §22.4). Off by default; a
   * provider also needs its registry flag (policy.refresh.enabled) and the
   * status "enabled" in the database (the operator's kill switch).
   */
  PROVIDER_REFRESH_ENABLED: bool.default(false),
  /** Daily retention cleanup (spec §23.7) in the in-process worker. */
  RETENTION_ENABLED: bool.default(true),
  /** Abuse limits (spec §23.6): per session, with an IP fallback. Off only for local experiments. */
  RATE_LIMIT_ENABLED: bool.default(true),
  /**
   * Behind a reverse proxy (Caddy in production): take the client address from the
   * last X-Forwarded-For entry. Never enable without a proxy that overwrites it.
   */
  TRUST_PROXY: bool.default(false),
  /** Off unless explicitly enabled: demo data must never be a production fallback. */
  DEMO_MODE: bool.default(false),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
  /** Sign in with Google (spec §17.1). Both or neither; absent means guests only. Never logged, never VITE_*. */
  GOOGLE_CLIENT_ID: z.string().trim().min(1).optional(),
  GOOGLE_CLIENT_SECRET: z.string().trim().min(1).optional(),
  /** Comma-separated verified emails allowed to sign in. Unset: any verified Google account. */
  AUTH_ALLOWED_EMAILS: z.string().optional(),
  /**
   * Tests only: an OIDC provider used instead of Google (authorize, token, JWKS
   * under this base URL). Refused in production.
   */
  GOOGLE_OIDC_TEST_ISSUER: z.url().optional(),
  /**
   * Optional AI extraction of recipes from video captions (TikTok). Used only
   * when set AND the source allows it (sendToAIAllowed). Server-side only.
   */
  ANTHROPIC_API_KEY: z.string().trim().min(1).optional(),
  /** Built web app to serve from the same origin (production). */
  WEB_DIST_DIR: z.string().optional(),
});

export type Config = z.infer<typeof EnvSchema> & {
  sessionCookieName: string;
  secureCookies: boolean;
  /** Lowercased allowlist, or null when any verified email may sign in. */
  authAllowedEmails: string[] | null;
  googleAuthEnabled: boolean;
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
  if (!!cfg.GOOGLE_CLIENT_ID !== !!cfg.GOOGLE_CLIENT_SECRET) {
    throw new Error("GOOGLE_CLIENT_ID e GOOGLE_CLIENT_SECRET vanno impostate insieme (oppure nessuna delle due)");
  }
  if (cfg.NODE_ENV === "production" && cfg.GOOGLE_OIDC_TEST_ISSUER) {
    throw new Error("GOOGLE_OIDC_TEST_ISSUER è solo per i test e non può essere usata in produzione");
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
    googleAuthEnabled: !!cfg.GOOGLE_CLIENT_ID && !!cfg.GOOGLE_CLIENT_SECRET,
    // __Host- requires Secure + Path=/ and no Domain, which pins the cookie to this origin.
    sessionCookieName: cfg.SESSION_COOKIE_NAME ?? (secureCookies ? "__Host-bohfame" : "bohfame_session"),
    secureCookies,
  };
}
