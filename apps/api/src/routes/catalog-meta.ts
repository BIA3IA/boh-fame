import type { AppMeta, PriceProvider, RecipeSource, SourceRegistry } from "@boh/contracts";
import { ENGINE_VERSION } from "@boh/domain";
import { schema as s } from "@boh/db";
import { asc } from "drizzle-orm";
import { Hono } from "hono";
import type { AppEnv } from "../http/env.ts";
import { oidcClientFor } from "./auth.ts";

export const metaRoutes = new Hono<AppEnv>()
  .get("/meta", (c) => {
    const body: AppMeta = {
      name: "Boh, fame.",
      demoMode: c.get("deps").config.DEMO_MODE,
      engineVersion: ENGINE_VERSION,
      apiVersion: "v1",
      auth: { enabled: oidcClientFor(c.get("deps")) !== null, name: c.get("deps").config.OIDC_NAME },
    };
    return c.json(body);
  })
  /** Public source registry: provenance and limits. The site has no page for it; the import form reads it. */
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
  });
