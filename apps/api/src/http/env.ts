import type { Database } from "@boh/db";
import type { OidcClient } from "../auth/oidc.ts";
import type { Config } from "../config.ts";
import type { RateLimiter } from "../security/rate-limit.ts";

export interface SessionPrincipal {
  principalId: string;
  kind: "guest" | "account" | "operator";
  sessionId: string;
  expiresAt: Date;
}

export interface Deps {
  config: Config;
  db: Database;
  now?: () => Date;
  /** Tests: a client bound to a fake OIDC provider (null: sign-in off). Default: built from config. */
  oidc?: OidcClient | null;
  /** Abuse-limit counters; one per app by default (tests can share or inspect one). */
  rateLimiter?: RateLimiter;
}

export type AppEnv = {
  Variables: {
    requestId: string;
    deps: Deps;
    session: SessionPrincipal | null;
    rateLimiter: RateLimiter;
  };
};
