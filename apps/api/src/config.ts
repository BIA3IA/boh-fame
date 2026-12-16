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
  APP_ORIGIN: z.url().default("http://localhost:5173"),
  PORT: z.coerce.number().int().min(0).max(65535).default(3000),
  DATABASE_URL: z.string().min(1, "DATABASE_URL è obbligatoria"),
  SESSION_COOKIE_NAME: z.string().regex(/^[A-Za-z0-9_-]+$/).optional(),
  SESSION_IDLE_DAYS: z.coerce.number().int().min(1).max(365).default(90),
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
  PROVIDER_REFRESH_ENABLED: bool.default(false),
  /** Off unless explicitly enabled: demo data must never be a production fallback. */
  DEMO_MODE: bool.default(false),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
  /** Built web app to serve from the same origin (production). */
  WEB_DIST_DIR: z.string().optional(),
});

export type Config = z.infer<typeof EnvSchema> & {
  sessionCookieName: string;
  secureCookies: boolean;
};

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const parsed = EnvSchema.safeParse(env);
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
  return {
    ...cfg,
    // __Host- requires Secure + Path=/ and no Domain, which pins the cookie to this origin.
    sessionCookieName: cfg.SESSION_COOKIE_NAME ?? (secureCookies ? "__Host-bohfame" : "bohfame_session"),
    secureCookies,
  };
}
