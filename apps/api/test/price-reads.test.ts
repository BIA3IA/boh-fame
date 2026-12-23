import { DEMO_IDS, schema as s } from "@boh/db";
import { and, desc, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadMarket } from "../src/pricing/quote-service.ts";
import { contextCoverage, latestObservations, loadContexts, loadVisibleContext, priceRoleIs } from "../src/pricing/visibility.ts";
import { Client, createTestContext } from "./harness.ts";

/**
 * Which stored prices a read may use (docs/algoritmi/spesa.md A.5, A.10).
 * Synthetic rows only, written straight into the throwaway test database.
 */
let ctx: Awaited<ReturnType<typeof createTestContext>>;
beforeAll(async () => {
  ctx = await createTestContext();
});
afterAll(async () => {
  await ctx.dispose();
});

const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000);

/** A demo product with a full price in store Alfa, and that observation. */
async function pricedInAlfa() {
  const [row] = await ctx.db
    .select()
    .from(s.priceObservations)
    .where(and(eq(s.priceObservations.contextId, DEMO_IDS.contextAlfa), priceRoleIs("full")))
    // The latest full price of the first product, so `base` is what a read would pick.
    .orderBy(s.priceObservations.productId, desc(s.priceObservations.observedAt))
    .limit(1);
  return row!;
}

describe("full prices and offers (spesa.md A.5, A.10 item 6)", () => {
  it("the latest price of a product is the latest full price; an offer-only price is read apart", async () => {
    const base = await pricedInAlfa();
    const [offer] = await ctx.db
      .insert(s.priceObservations)
      .values({
        productId: base.productId,
        contextId: base.contextId,
        priceCents: Math.max(1, base.priceCents - 30),
        usableQuantity: base.usableQuantity,
        usableUnit: base.usableUnit,
        observedAt: hoursAgo(1),
        observedAtPrecision: "instant",
        sourceType: base.sourceType,
        providerId: base.providerId,
        promotion: { kind: "price_cut", priceCents: Math.max(1, base.priceCents - 30), requiresLoyaltyCard: false, validFrom: null, validUntil: null, description: "Offerta di prova", modeled: true },
        availability: "available",
        provenance: { priceRole: "offer_only" },
      })
      .returning();
    expect(offer!.observedAt.getTime()).toBeGreaterThan(base.observedAt.getTime());

    const full = await latestObservations(ctx.db, base.contextId, [base.productId], null);
    expect(full.get(base.productId)!.id).toBe(base.id);
    const offers = await latestObservations(ctx.db, base.contextId, [base.productId], null, { role: "offer_only" });
    expect(offers.get(base.productId)!.id).toBe(offer!.id);

    // A product with only an offer has no price for the coverage of the store.
    const before = (await contextCoverage(ctx.db, [base.contextId], null)).get(base.contextId)!;
    await ctx.db.delete(s.priceObservations).where(eq(s.priceObservations.id, base.id));
    const after = (await contextCoverage(ctx.db, [base.contextId], null)).get(base.contextId)!;
    expect(after.pricedProducts).toBe(before.pricedProducts - 1);
    expect((await latestObservations(ctx.db, base.contextId, [base.productId], null)).has(base.productId)).toBe(false);
  });
});

describe("only active sources are read (spesa.md §10, A.10 item 7)", () => {
  async function setStatus(key: string, status: "enabled" | "disabled" | "evaluating" | "degraded") {
    await ctx.db.update(s.priceProviders).set({ status }).where(eq(s.priceProviders.key, key));
  }

  it("a source under evaluation never shows: not its stores, not its prices, not in a quote", async () => {
    const [provider] = await ctx.db.select().from(s.priceProviders).where(eq(s.priceProviders.key, "open-prices"));
    expect(provider!.status).toBe("evaluating");
    const [latte] = await ctx.db.select().from(s.ingredients).where(eq(s.ingredients.key, "latte-intero"));
    const [place] = await ctx.db
      .insert(s.salesContexts)
      .values({ providerId: provider!.id, area: "Zona di prova", channel: "physical", fulfillment: "in_store", scope: "public", dataMode: "provider", externalId: "prova-1" })
      .returning();
    const [milk] = await ctx.db
      .insert(s.products)
      .values({ providerId: provider!.id, externalId: "prova-latte", name: "Latte di prova", packageLabel: "1 l", usableQuantity: "1000", usableUnit: "ml", scope: "public" })
      .returning();
    await ctx.db.insert(s.productMatches).values({ productId: milk!.id, ingredientId: latte!.id, scope: "public", status: "approved" });
    const observation = (contextId: string, priceCents: number) => ({
      productId: milk!.id,
      contextId,
      priceCents,
      usableQuantity: "1000",
      usableUnit: "ml" as const,
      observedAt: hoursAgo(1),
      observedAtPrecision: "instant" as const,
      sourceType: "provider" as const,
      providerId: provider!.id,
      availability: "unknown" as const,
    });
    const [own] = await ctx.db.insert(s.priceObservations).values(observation(place!.id, 149)).returning();

    // The same source's price inside a store that is visible (demo Alfa): ignored too.
    const alfa = await pricedInAlfa();
    await ctx.db.insert(s.priceObservations).values({ ...observation(alfa.contextId, 1), productId: alfa.productId, usableQuantity: alfa.usableQuantity, usableUnit: alfa.usableUnit });
    // Rows as a caller that already holds them would pass them, without the visibility filter.
    const [alfaRow] = await loadContexts(ctx.db, eq(s.salesContexts.id, alfa.contextId), 1);
    const [placeRow] = await loadContexts(ctx.db, eq(s.salesContexts.id, place!.id), 1);
    const alfaIngredients = (await ctx.db.select().from(s.productMatches).where(eq(s.productMatches.productId, alfa.productId))).map((m) => m.ingredientId);

    const guest = new Client(ctx.app);
    const listed = async () => ((await guest.req("GET", "/sales-contexts")).json.items as Array<{ id: string }>).map((i) => i.id);
    const reads = async () => ({
      listed: (await listed()).includes(place!.id),
      detail: (await guest.req("GET", `/sales-contexts/${place!.id}`)).status,
      context: (await loadVisibleContext(ctx.db, ctx.config, place!.id, null)) !== null,
      price: (await latestObservations(ctx.db, place!.id, [milk!.id], null)).get(milk!.id)?.id ?? null,
      inAlfa: (await latestObservations(ctx.db, alfa.contextId, [alfa.productId], null)).get(alfa.productId)!.id,
      market: (await loadMarket(ctx.db, ctx.config, placeRow!, null, [latte!.id])).observations.some((o) => o.productId === milk!.id),
      marketAlfa: (await loadMarket(ctx.db, ctx.config, alfaRow!, null, alfaIngredients)).observations.find((o) => o.productId === alfa.productId)!.priceCents,
      coverage: (await contextCoverage(ctx.db, [place!.id], null)).get(place!.id)!.pricedProducts,
    });

    try {
      for (const status of ["evaluating", "disabled"] as const) {
        await setStatus("open-prices", status);
        expect(await reads()).toEqual({ listed: false, detail: 404, context: false, price: null, inAlfa: alfa.id, market: false, marketAlfa: alfa.priceCents, coverage: 0 });
      }
      // A degraded source stops refreshing; what it already wrote stays readable and ages out.
      for (const status of ["enabled", "degraded"] as const) {
        await setStatus("open-prices", status);
        const r = await reads();
        expect(r).toMatchObject({ listed: true, detail: 200, context: true, price: own!.id, market: true, marketAlfa: 1, coverage: 1 });
        expect(r.inAlfa).not.toBe(alfa.id);
      }
    } finally {
      await setStatus("open-prices", "evaluating");
    }
  });
});
