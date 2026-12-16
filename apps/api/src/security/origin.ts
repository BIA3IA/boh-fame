import type { MiddlewareHandler } from "hono";
import { AppError } from "../http/errors.ts";
import type { AppEnv } from "../http/env.ts";

const SAFE = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * CSRF defence for cookie-authenticated mutations (spec §23.5): every unsafe
 * request must come from our own origin. SameSite=Lax is a second layer, not
 * the only one. Requests without Origin are refused unless the browser says
 * they are same-origin through Sec-Fetch-Site.
 */
export const requireSameOrigin: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!SAFE.has(c.req.method)) {
    const allowed = c.get("deps").config.APP_ORIGIN;
    const origin = c.req.header("origin");
    const fetchSite = c.req.header("sec-fetch-site");
    const ok = origin ? origin === allowed : fetchSite === "same-origin";
    if (!ok) throw new AppError(403, "FORBIDDEN", "Richiesta non consentita da questa origine.");
  }
  await next();
};
