import { DEMO_IDS, schema as s } from "@boh/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { contextCoverage, latestObservations } from "../src/pricing/visibility.ts";
import { createTestContext } from "./harness.ts";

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

/** A demo product priced in store Alfa, and its seeded observation. */
async function pricedInAlfa() {
  const [row] = await ctx.db
    .select()
    .from(s.priceObservations)
    .where(eq(s.priceObservations.contextId, DEMO_IDS.contextAlfa))
    .orderBy(s.priceObservations.productId)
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
    const offers = await latestObservations(ctx.db, base.contextId, [base.productId], null, "offer_only");
    expect(offers.get(base.productId)!.id).toBe(offer!.id);

    // A product with only an offer has no price for the coverage of the store.
    const before = (await contextCoverage(ctx.db, [base.contextId], null)).get(base.contextId)!;
    await ctx.db.delete(s.priceObservations).where(eq(s.priceObservations.id, base.id));
    const after = (await contextCoverage(ctx.db, [base.contextId], null)).get(base.contextId)!;
    expect(after.pricedProducts).toBe(before.pricedProducts - 1);
    expect((await latestObservations(ctx.db, base.contextId, [base.productId], null)).has(base.productId)).toBe(false);
  });
});
