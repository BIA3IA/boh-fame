import type { Database } from "@boh/db";
import type { Config } from "../config.ts";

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
}

export type AppEnv = {
  Variables: {
    requestId: string;
    deps: Deps;
    session: SessionPrincipal | null;
  };
};
