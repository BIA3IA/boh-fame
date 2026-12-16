import type { AppMeta, PriceProvider, RecipeSource, SalesContext, SourceRegistry } from "@boh/contracts";
import { ENGINE_VERSION } from "@boh/domain";
import { schema as s } from "@boh/db";
import { and, asc, eq, ilike, or, type SQL } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../http/env.ts";
import { oidcClientFor } from "./auth.ts";

const SalesContextQuery = z.object({ q: z.string().trim().max(80).optional() });

export const metaRoutes = new Hono<AppEnv>()
  .get("/meta", (c) => {
    const body: AppMeta = {
      name: "Boh, fame.",
      demoMode: c.get("deps").config.DEMO_MODE,
      engineVersion: ENGINE_VERSION,
      apiVersion: "v1",
      auth: { google: oidcClientFor(c.get("deps")) !== null },
    };
    return c.json(body);
  })
  /** Public source registry: provenance and limits are part of the product (route /fonti). */
  .get("/sources", async (c) => {
    const { db, config } = c.get("deps");
    const sources = await db.select().from(s.recipeSources).orderBy(asc(s.recipeSources.key));
    const providers = await db.select().from(s.priceProviders).orderBy(asc(s.priceProviders.key));
    const body: SourceRegistry = {
      recipeSources: sources.map(
        (r): RecipeSource => ({
          id: r.id,
          key: r.key,
          name: r.name,
          allowedHosts: r.allowedHosts,
          status: r.status,
          permissions: r.permissions as RecipeSource["permissions"],
          limits: r.limits as RecipeSource["limits"],
          rightsReference: r.rightsReference,
          reviewedAt: r.reviewedAt?.toISOString() ?? null,
          parserVersion: r.parserVersion,
        }),
      ),
      priceProviders: providers
        .filter((p) => config.DEMO_MODE || !p.isDemo)
        .map(
          (p): PriceProvider => ({
            id: p.id,
            key: p.key,
            name: p.name,
            status: p.status,
            isDemo: p.isDemo,
            capabilities: p.capabilities as string[],
            lastSuccessAt: p.lastSuccessAt?.toISOString() ?? null,
            notes: p.notes,
          }),
        ),
    };
    return c.json(body);
  })
  /**
   * Supported sales contexts. Demo contexts exist only when DEMO_MODE is on
   * (AC-53); private manual contexts only for their owner.
   */
  .get("/sales-contexts", async (c) => {
    const { db, config } = c.get("deps");
    const { q } = SalesContextQuery.parse(c.req.query());
    const session = c.get("session");

    const visibility: SQL[] = [eq(s.salesContexts.scope, "public")];
    if (session) visibility.push(and(eq(s.salesContexts.scope, "private"), eq(s.salesContexts.ownerPrincipalId, session.principalId))!);
    const filters: (SQL | undefined)[] = [or(...visibility)];
    if (!config.DEMO_MODE) filters.push(or(eq(s.salesContexts.dataMode, "provider"), eq(s.salesContexts.dataMode, "manual")));
    if (q) {
      const like = `%${q.replace(/[%_\\]/g, (m) => `\\${m}`)}%`;
      filters.push(or(ilike(s.stores.name, like), ilike(s.stores.city, like), ilike(s.stores.postalCode, like), ilike(s.salesContexts.area, like)));
    }

    const rows = await db
      .select({ ctx: s.salesContexts, store: s.stores, retailer: s.retailers })
      .from(s.salesContexts)
      .leftJoin(s.stores, eq(s.stores.id, s.salesContexts.storeId))
      .leftJoin(s.retailers, eq(s.retailers.id, s.stores.retailerId))
      .where(and(...filters))
      .orderBy(asc(s.stores.name), asc(s.salesContexts.id))
      .limit(50);

    const items: SalesContext[] = rows.map(({ ctx, store, retailer }) => ({
      id: ctx.id,
      providerId: ctx.providerId,
      storeId: ctx.storeId,
      retailerName: retailer?.name ?? null,
      storeName: store?.name ?? null,
      city: store?.city ?? null,
      postalCode: store?.postalCode ?? null,
      area: ctx.area,
      channel: ctx.channel,
      fulfillment: ctx.fulfillment,
      currency: "EUR",
      scope: ctx.scope,
      dataMode: ctx.dataMode,
    }));
    if (session) c.header("Cache-Control", "private, no-store");
    return c.json({ items });
  });
