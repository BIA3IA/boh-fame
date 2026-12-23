import type { ItemProducts, Quote, RecipeEstimateResponse, ShoppingList, SuggestionsResponse } from "@boh/contracts";
import { DEMO_IDS, schema as s } from "@boh/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client, createTestContext } from "./harness.ts";
import { apply, get, houseOf, input, recipe, row } from "./week.ts";

/** «Ho la carta», per chain (docs/algoritmi/spesa.md §6.5, S8). At Beta the spaghetti are 1,09 €, 0,87 € with the card. */
let ctx: Awaited<ReturnType<typeof createTestContext>>;
let otherChain: string;
let noChain: string;

beforeAll(async () => {
  ctx = await createTestContext();
  const [demo] = await ctx.db.select().from(s.priceProviders).where(eq(s.priceProviders.key, "demo"));
  const [chain] = await ctx.db.insert(s.retailers).values({ name: "Altra Catena" }).returning();
  const store = async (name: string, retailerId: string | null) => {
    const [st] = await ctx.db.insert(s.stores).values({ name, retailerId }).returning();
    const [c] = await ctx.db.insert(s.salesContexts).values({ providerId: demo!.id, storeId: st!.id, channel: "physical", fulfillment: "in_store", scope: "public", dataMode: "demo" }).returning();
    return c!.id;
  };
  otherChain = await store("Negozio dell'altra", chain!.id);
  noChain = await store("Negozio da solo", null);
});
afterAll(async () => ctx?.dispose());

const say = (c: Client, store: string, has: boolean) => c.req("PUT", `/sales-contexts/${store}/loyalty-card`, { has });
const pasta = (c: Client) => recipe(c, input("Spaghetti in bianco", 2, "200 g di spaghetti"));

describe("cards per chain (S8)", () => {
  it("the card of that chain lowers quotes, lists and «Cambia prodotto»; another chain's does not", async () => {
    const a = await ctx.operator();
    const r = await pasta(a);
    const quoted = async () => {
      const res = await a.req("POST", "/quotes", { recipes: [{ recipeVersionId: r.shownVersion.id }], salesContextId: DEMO_IDS.contextBeta });
      expect(res.status, JSON.stringify(res.json)).toBeLessThan(300);
      const line = (res.json as Quote).purchaseLines.find((l) => l.metric === "full_purchase")!;
      return [line.appliedPriceCents, line.promotion?.status];
    };
    expect(await quoted()).toEqual([109, "not_eligible"]);

    expect((await say(a, otherChain, true)).json.retailerIds).toHaveLength(1);
    expect(await quoted()).toEqual([109, "not_eligible"]);

    // Said at Alfa, it counts at Beta: same chain. Twice is once.
    expect((await say(a, DEMO_IDS.contextAlfa, true)).status).toBe(200);
    expect((await say(a, DEMO_IDS.contextAlfa, true)).json.retailerIds).toHaveLength(2);
    expect((await a.req("GET", "/me/loyalty-cards")).json.retailerIds).toContain(DEMO_IDS.retailer);
    expect((await quoted())[0]).toBe(87);

    const made = await a.req("POST", "/shopping-lists", { recipes: [{ recipeVersionId: r.shownVersion.id }], salesContextId: DEMO_IDS.contextBeta });
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    const list = made.json as ShoppingList;
    expect(row(list, "spaghetti").content!.product!.costCents).toBe(87);
    const offered = (await a.req("GET", `/shopping-lists/${list.id}/items/${row(list, "spaghetti").id}/products`)).json as ItemProducts;
    expect(offered.options.map((o) => o.costCents)).toContain(87);

    const exported = (await a.req("GET", "/me/export")).json;
    expect(exported.loyaltyCards.map((x: { retailerName: string }) => x.retailerName)).toEqual(["Altra Catena", "Catena Demo"]);

    expect((await say(a, DEMO_IDS.contextBeta, false)).json.retailerIds).toHaveLength(1);
    expect((await quoted())[0]).toBe(109);
  });

  it("counts in the costs of the proposals, never in a group: it would tell the others", async () => {
    const a = await ctx.operator();
    const r = await pasta(a);
    const estimate = async () => {
      const res = await a.req("POST", "/recipe-estimates", { recipeIds: [r.id], salesContextId: DEMO_IDS.contextBeta });
      return (res.json as RecipeEstimateResponse).items[0]!.estimate!.estimatedSubtotalCents!;
    };
    const room = await a.req("POST", "/rooms", { name: "Cena", displayName: "Anna", settings: { people: 2, salesContextId: DEMO_IDS.contextBeta } });
    expect(room.status, JSON.stringify(room.json)).toBe(201);
    const inRoom = async () => {
      const res = await a.req("POST", `/rooms/${room.json.room.id}/suggestions`, {});
      expect(res.status, JSON.stringify(res.json)).toBe(200);
      const items = (res.json as SuggestionsResponse).items;
      expect(items.some((x) => x.estimateCents !== null)).toBe(true);
      return items.map((x) => [x.recipeId, x.estimateCents]);
    };
    const [before, group] = [await estimate(), await inRoom()];
    await say(a, DEMO_IDS.contextBeta, true);
    expect(before - (await estimate())).toBe(22);
    expect(await inRoom()).toEqual(group);
  });

  it("in a house it is the card of who recomputes, whatever the list remembers", async () => {
    const [a, b] = [await ctx.operator(), await ctx.operator()];
    const { house } = await houseOf(a, b);
    const r = await recipe(a, input("Spaghetti di casa", 2, "200 g di spaghetti"), "public");
    const made = await a.req("POST", `/houses/${house.id}/shopping-lists`, { recipes: [{ recipeVersionId: r.shownVersion.id }], salesContextId: DEMO_IDS.contextBeta, loyaltyEligibility: true });
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    const list = made.json as ShoppingList;
    const cost = (l: ShoppingList) => row(l, "spaghetti").content!.product!.costCents;
    expect(cost(list)).toBe(109);
    await say(b, DEMO_IDS.contextBeta, true);
    const again = async (c: Client) => {
      const now = await get(c, list.id);
      const preview = await c.req("POST", `/shopping-lists/${list.id}/recalculate`, { recipes: [{ recipeVersionId: r.shownVersion.id }], salesContextId: DEMO_IDS.contextBeta, loyaltyEligibility: true });
      expect(preview.status, JSON.stringify(preview.json)).toBe(201);
      return cost(await apply(c, now, preview.json));
    };
    expect(await again(b)).toBe(87);
    expect(await again(a)).toBe(109);
  });

  it("a guest has the switch of the request", async () => {
    const [a, g] = [await ctx.operator(), new Client(ctx.app)];
    await g.guest();
    const r = await recipe(a, input("Spaghetti per tutti", 2, "200 g di spaghetti"), "public");
    const quoted = async (loyaltyEligibility: boolean) =>
      ((await g.req("POST", "/quotes", { recipes: [{ recipeVersionId: r.shownVersion.id }], salesContextId: DEMO_IDS.contextBeta, loyaltyEligibility })).json as Quote).purchaseLines[0]!.appliedPriceCents;
    expect([await quoted(false), await quoted(true)]).toEqual([109, 87]);
  });

  it("each person has their own, a store without a chain has none, an unknown store is 404", async () => {
    const a = await ctx.operator();
    const b = await ctx.operator();
    await say(a, DEMO_IDS.contextBeta, true);
    expect((await b.req("GET", "/me/loyalty-cards")).json).toEqual({ retailerIds: [] });
    expect((await say(b, noChain, true)).status).toBe(422);
    expect((await say(b, crypto.randomUUID(), true)).status).toBe(404);
    expect((await say(b, "non-un-id", true)).status).toBe(404);
  });
});
