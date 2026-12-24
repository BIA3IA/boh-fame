import type { Database } from "@boh/db";
import type { AiProvider } from "../ai/provider.ts";
import type { OidcClient } from "../auth/oidc.ts";
import type { Config } from "../config.ts";
import type { Resolver, Transport } from "../import/safe-fetch.ts";
import type { TranscriberClient } from "../import/transcriber-client.ts";
import type { UpstreamBudget } from "../places/service.ts";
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
  /** Open lists recompute themselves when read (docs/decisions.md, «La lista si ricalcola da sola»). Default on; the tests of before turn it off. */
  autoRecalc?: boolean;
  /** Tests: a client bound to a fake OIDC provider (null: sign-in off). Default: built from config. */
  oidc?: OidcClient | null;
  /** Abuse-limit counters; one per app by default (tests can share or inspect one). */
  rateLimiter?: RateLimiter;
  /** Tests: where OpenStreetMap requests go (a fake transport), a sleep that does not wait, a smaller budget. */
  places?: { resolver?: Resolver; transport?: Transport; sleep?: (ms: number) => Promise<void>; budget?: UpstreamBudget };
  /** Tests: where Open Food Facts requests go. */
  openFoodFacts?: { resolver?: Resolver; transport?: Transport };
  /** The `transcriber` service (TRANSCRIBE_ENABLED). Default: an http client from TRANSCRIBER_URL; tests pass their own. */
  transcriber?: TranscriberClient | null;
  /** Tests: a fake AI provider. Default: the real one, always with the person's own key. */
  aiProvider?: AiProvider;
}

export type AppEnv = {
  Variables: {
    requestId: string;
    deps: Deps;
    session: SessionPrincipal | null;
    rateLimiter: RateLimiter;
  };
};
