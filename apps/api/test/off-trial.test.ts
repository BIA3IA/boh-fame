import { schema as s, seedOffCategories } from "@boh/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { offTrial, readTrialCodes, trialRefusal } from "../src/barcodes/trial.ts";
import { SafeFetcher } from "../src/import/safe-fetch.ts";
import { OFF_PER_MINUTE, OFF_PROVIDER_KEY, OFF_USER_AGENT, OpenFoodFacts } from "../src/providers/open-food-facts.ts";
import { createTestContext } from "./harness.ts";
import { fakeOff, OFF, offPage, testGtin, testShopCode } from "./off-net.ts";

/** `ops off-trial`: the trial by hand, while the site doesn't ask Open Food Facts. Synthetic codes only. */
let ctx: Awaited<ReturnType<typeof createTestContext>>;
beforeAll(async () => {
  ctx = await createTestContext({ catalog: true });
  await seedOffCategories(ctx.db);
});
afterAll(async () => ctx?.dispose());

function trial() {
  const { net, resolver, transport } = fakeOff();
  let clock = Date.now();
  const lines: string[] = [];
  const pauses: number[] = [];
  const off = new OpenFoodFacts({ db: ctx.db, fetcher: new SafeFetcher({ userAgent: OFF_USER_AGENT, resolver, transport }), enabled: false, baseUrl: "https://off.example", now: () => new Date(clock) });
  const run = (codes: string[]) => offTrial({ db: ctx.db, off, print: (l) => lines.push(l), sleep: async (ms) => void (pauses.push(ms), (clock += ms)) }, codes);
  return { net, lines, pauses, run };
}

it("asks while switched off, says the food we would propose, and keeps nothing", async () => {
  await ctx.db.update(s.priceProviders).set({ status: "disabled" }).where(eq(s.priceProviders.key, OFF_PROVIDER_KEY));
  const { net, lines, run } = trial();
  const [a, b, c] = [testGtin(1), testGtin(2), testGtin(3)];
  net.answers.set(a, offPage({ product_name: "Zxqv", categories_tags: ["en:dairies", "en:milks", "en:whole-milks"], product_quantity: 1000, product_quantity_unit: "ml", allergens_tags: ["en:milk"] }));
  net.answers.set(b, offPage({ product_name: "Zxqv", categories_tags: ["en:dark-chocolates", "en:filled-dark-chocolates"] }));
  expect(await run([a, b, c, testShopCode(1), "12345"])).toEqual({ asked: 3, found: 2, withQuantity: 1, withFood: 1, unanswered: 0 });
  expect(net.calls).toHaveLength(3);
  expect(lines.join("\n")).toContain("alimento: latte intero (dalla categoria)");
  expect(lines.join("\n")).toContain("quantità: 1000 ml");
  expect(await ctx.db.select().from(s.offProducts)).toHaveLength(0);
  const [provider] = await ctx.db.select().from(s.priceProviders).where(eq(s.priceProviders.key, OFF_PROVIDER_KEY));
  expect(provider).toMatchObject({ status: "disabled", lastSuccessAt: null, lastFailureAt: null, lastError: null });
});

it("doesn't start next to the site's own lookups, nor after a refusal", async () => {
  const refusal = async (status: "enabled" | "disabled" | "degraded", lookupsOn: boolean) => {
    await ctx.db.update(s.priceProviders).set({ status }).where(eq(s.priceProviders.key, OFF_PROVIDER_KEY));
    return trialRefusal(ctx.db, lookupsOn);
  };
  expect(await refusal("enabled", true)).toContain("limite");
  expect(await refusal("degraded", false)).toContain("rifiutato");
  expect(await refusal("enabled", false)).toBeNull();
  expect(await refusal("disabled", true)).toBeNull();
});

it("goes slowly enough for all the codes", async () => {
  const { net, pauses, run } = trial();
  net.fallback = OFF.found;
  expect(await run(Array.from({ length: 25 }, (_, i) => testGtin(100 + i)))).toMatchObject({ asked: 25, found: 25, unanswered: 0 });
  expect(pauses).toHaveLength(24);
  expect(Math.min(...pauses)).toBeGreaterThan(60_000 / OFF_PER_MINUTE);
});

it("leaves out what a price list already knows of the code", async () => {
  const { net, lines, run } = trial();
  const gtin = testGtin(50);
  net.answers.set(gtin, offPage({ product_name: "Zxqv" }));
  const [provider] = await ctx.db.select({ id: s.priceProviders.id }).from(s.priceProviders).limit(1);
  const [food] = await ctx.db.select({ id: s.ingredients.id }).from(s.ingredients).limit(1);
  await ctx.db.insert(s.providerProductMappings).values({ providerId: provider!.id, name: "Prodotto di prova", packageLabel: "500 g", usableQuantity: "500", usableUnit: "g", gtin, ingredientId: food!.id, status: "approved" });
  expect(await run([gtin])).toMatchObject({ found: 1, withFood: 0 });
  expect(lines.join("\n")).toContain("nessuna proposta");
});

it("stops at once when they tell us to, after two silences otherwise", async () => {
  const { net, lines, run } = trial();
  net.fallback = OFF.tooMany;
  expect(await run([1, 2, 3, 4].map(testGtin))).toMatchObject({ asked: 1, unanswered: 1 });
  expect(net.calls).toHaveLength(1);
  expect(lines.join("\n")).toContain("rate_limited");
  const down = trial();
  down.net.fallback = { status: 500, body: "" };
  expect(await down.run([1, 2, 3, 4].map(testGtin))).toMatchObject({ asked: 2, unanswered: 2 });
  expect(down.net.calls).toHaveLength(2);
});

it("asks once for a code written with and without the zeros in front", async () => {
  const { net, run } = trial();
  net.fallback = OFF.found;
  expect(await run(["012345678905", "0012345678905"])).toMatchObject({ asked: 1 });
});

it("reads the codes however they are pasted", () => {
  expect(readTrialCodes(["1 2,3", "3\n4"])).toEqual(["1", "2", "3", "4"]);
});
