import { NearbyChoose, NearbySearch, type SalesContext } from "@boh/contracts";
import { Hono } from "hono";
import { AppError } from "../http/errors.ts";
import type { AppEnv } from "../http/env.ts";
import { jsonBody } from "../http/validate.ts";
import type { PlacesService } from "../places/service.ts";
import { contextCoverage, loadVisibleContext, toSalesContext } from "../pricing/visibility.ts";
import { enforceLimit, LIMITS } from "../security/rate-limit.ts";
import { requireAccount } from "../security/session.ts";

const disabled = () =>
  new AppError(503, "DEPENDENCY_UNAVAILABLE", "La ricerca dei negozi vicini è spenta. Puoi aggiungere un negozio a mano.", { retryable: false });

/**
 * «Negozi vicini» (docs/decisions.md, 18/12/2026). Both routes need an account: the
 * store they create is private, and visitors cannot spend the app's share of the
 * OpenStreetMap services. POST, so a position never ends up in a URL or a log.
 */
export function placeRoutes(service: PlacesService | null) {
  return new Hono<AppEnv>()
    .post("/nearby-stores/search", async (c) => {
      const session = requireAccount(c);
      if (!service) throw disabled();
      enforceLimit(c, LIMITS.nearbySearch);
      const body = await jsonBody(c, NearbySearch);
      const result = await service.search(body, session.principalId);
      c.header("Cache-Control", "private, no-store");
      return c.json(result);
    })
    .post("/nearby-stores/choose", async (c) => {
      const session = requireAccount(c);
      if (!service) throw disabled();
      const { osmId } = await jsonBody(c, NearbyChoose);
      // Find-or-create: choosing the same shop twice gives the same store, so no Idempotency-Key is needed.
      const { contextId, created } = await service.choose(osmId, session.principalId);
      const { db, config } = c.get("deps");
      const row = (await loadVisibleContext(db, config, contextId, session.principalId))!;
      const coverage = await contextCoverage(db, [contextId], session.principalId, c.get("deps").now?.());
      c.header("Cache-Control", "private, no-store");
      return c.json(toSalesContext(row, coverage.get(contextId)) satisfies SalesContext, created ? 201 : 200);
    });
}
