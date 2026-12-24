import type { IngestChainFinishResult, IngestChainPricesResult, OperatorCatalogQueue, ProductWithPrice, Quote, RecipeDetail, RecipeEstimateResponse, SalesContext, StoreComparison } from "@boh/contracts";
import { relinkProducts, schema as s } from "@boh/db";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { listPrice } from "../src/routes/ingest-chains.ts";
import { Client, createTestContext } from "./harness.ts";
import { unpricedByChain } from "../src/pricing/unpriced.ts";
import { input, recipe } from "./week.ts";

/** «Un listino per catena» (docs/decisions.md): one list for a chain, read by every store of it. Synthetic products and prices only. */
const TOKEN = "t".repeat(20) + "-chain-lists-token-0123456789";
const NOW = new Date("2026-12-22T10:00:00Z");
const READ_DAY = "2026-12-21";
const CHAIN = "Eurospin";

describe("listPrice (unit)", () => {
  const offer = (priceCents: number, until: string | null = null, card = false) => ({ priceCents, until, card });

  it("a full price alone, and with an offer until the end of its last day in Italy", () => {
    expect(listPrice({ priceCents: 200, offer: null }, READ_DAY)).toEqual({ priceCents: 200, promotion: null, offerOnly: false });
    expect(listPrice({ priceCents: 200, offer: offer(150, "2026-12-24", true) }, READ_DAY)).toMatchObject({
      priceCents: 200,
      offerOnly: false,
      promotion: { kind: "loyalty_price", priceCents: 150, requiresLoyaltyCard: true, validUntil: "2026-12-24T22:59:59.999Z", modeled: true },
    });
  });

  it("an offer without an end lasts until the next weekly reading", () => {
    expect(listPrice({ priceCents: 200, offer: offer(150) }, READ_DAY)!.promotion!.validUntil).toBe("2026-12-27T22:59:59.999Z");
  });

  it("an offer over, or that saves nothing, is no offer", () => {
    expect(listPrice({ priceCents: 200, offer: offer(150, "2026-12-20") }, READ_DAY)).toMatchObject({ priceCents: 200, promotion: null });
    expect(listPrice({ priceCents: 200, offer: offer(200) }, READ_DAY)).toMatchObject({ priceCents: 200, promotion: null });
  });

  it("an offer alone is the price only while it lasts", () => {
    expect(listPrice({ priceCents: null, offer: offer(150, READ_DAY) }, READ_DAY)).toMatchObject({ priceCents: 150, offerOnly: true });
    expect(listPrice({ priceCents: null, offer: offer(150, "2026-12-20") }, READ_DAY)).toBeNull();
  });
});

let ctx: Awaited<ReturnType<typeof createTestContext>>;
let now = NOW;
beforeAll(async () => {
  ctx = await createTestContext({ demoMode: false, env: { INGEST_TOKEN: TOKEN }, now: () => now });
});
afterAll(async () => ctx?.dispose());
beforeEach(async () => {
  now = NOW;
  await ctx.db.execute(sql`delete from products where provider_id = (select id from price_providers where key = 'chain-lists')`);
  await ctx.db.execute(sql`delete from sales_contexts where retailer_id is not null`);
});

const post = (path: string, body: unknown, token: string | null = TOKEN) =>
  ctx.app.request(`/api/v1/ingest/chains${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
async function ok<T>(path: string, body: unknown): Promise<T> {
  const res = await post(path, body);
  expect(res.status, await res.clone().text()).toBe(200);
  return (await res.json()) as T;
}
const SPAGHETTI = { externalId: "spaghetti", name: "Spaghetti 500 g", brand: null, packageQuantity: { value: "500", unit: "g" }, priceCents: 100 };
/** Starts with the food's name and says something more. */
const DOUBT = { externalId: "farina", name: "Farina 00 della nonna", brand: "Marca Prova", packageQuantity: { value: "1", unit: "kg" }, priceCents: 129 };
const NONE = { externalId: "bucato", name: "Ammorbidente lavanda", brand: null, packageQuantity: { value: "1", unit: "l" }, priceCents: 300 };
const send = (products: object[], more: object = {}) => ok<IngestChainPricesResult>("/prices", { chain: CHAIN, readId: "r1", readDay: READ_DAY, products, ...more });
const finish = (stored: number, more: object = {}) => ok<IngestChainFinishResult>("/finish", { chain: CHAIN, readId: "r1", stored, ...more });
const rows = () =>
  ctx.db
    .select({ name: s.products.name, priceCents: s.priceObservations.priceCents, id: s.priceObservations.id })
    .from(s.priceObservations)
    .innerJoin(s.products, eq(s.products.id, s.priceObservations.productId))
    .innerJoin(s.salesContexts, eq(s.salesContexts.id, s.priceObservations.contextId))
    .where(sql`${s.salesContexts.retailerId} is not null`)
    .orderBy(s.products.name);

let shops = 0;
/** A shop near this person, as «Usa questo» makes it. */
async function nearby(c: Client, name = CHAIN, retailer: string | null = name): Promise<string> {
  const osmId = `node/77${++shops}`;
  let retailerId: string | null = null;
  if (retailer) {
    const [known] = await ctx.db.select().from(s.retailers).where(eq(s.retailers.name, retailer));
    retailerId = known?.id ?? (await ctx.db.insert(s.retailers).values({ name: retailer }).returning())[0]!.id;
  }
  await ctx.db.insert(s.stores).values({ name, retailerId, osmId });
  const res = await c.req("POST", "/nearby-stores/choose", { osmId });
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  return (res.json as SalesContext).id;
}
const quoted = async (c: Client, r: RecipeDetail, store: string, more: object = {}) => {
  const res = await c.req("POST", "/quotes", { recipes: [{ recipeVersionId: r.shownVersion.id }], salesContextId: store, ...more });
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  return res.json as Quote;
};
const lineOf = (q: Quote) => {
  const l = q.purchaseLines.find((x) => x.metric === "full_purchase");
  return l ? [l.appliedPriceCents, l.basePriceCents] : null;
};
const spaghetti = (c: Client, visibility: "public" | "private" = "private") => recipe(c, input("Spaghetti in bianco", 2, "200 g di spaghetti"), visibility);
const shelf = async (c: Client, store: string) => (await c.req("GET", `/sales-contexts/${store}/products`)).json.items as ProductWithPrice[];

describe("sending a chain's list", () => {
  it("without the token it does not exist; it needs a chain we know and a day not in the future", async () => {
    const body = { chain: CHAIN, readId: "r1", readDay: READ_DAY, products: [SPAGHETTI] };
    expect((await post("/prices", body, null)).status).toBe(404);
    expect((await post("/finish", { chain: CHAIN, readId: "r1", stored: 1 }, null)).status).toBe(404);
    expect((await post("/prices", { ...body, chain: "Bottega Qualunque" })).status).toBe(422);
    // The name as we write it, or two spellings would be two lists.
    expect((await post("/prices", { ...body, chain: "EUROSPIN" })).status).toBe(422);
    expect((await post("/prices", { ...body, readDay: "2026-12-23" })).status).toBe(422);
    expect((await post("/prices", { ...body, products: [{ ...SPAGHETTI, priceCents: null }] })).status).toBe(422);
    expect((await post("/prices", { ...body, products: [SPAGHETTI, SPAGHETTI] })).status).toBe(422);
    expect(await rows()).toEqual([]);
  });

  it("links the sure ones, keeps the doubtful ones for a person, leaves the others out", async () => {
    expect(await send([SPAGHETTI, DOUBT, NONE])).toEqual({ received: 3, stored: 2, linked: 1, doubtful: 1, ignored: 1 });
    expect((await rows()).map((r) => [r.name, r.priceCents])).toEqual([["Farina 00 della nonna", 129], ["Spaghetti 500 g", 100]]);
    expect(await ctx.db.select().from(s.products).where(eq(s.products.name, NONE.name))).toEqual([]);
    const op = await ctx.operator();
    const queue = (await op.req("GET", "/operator/catalog/queue")).json as OperatorCatalogQueue;
    expect(JSON.stringify(queue)).toContain("Farina 00 della nonna");
  });

  it("a second reading updates the same rows, and finish removes what is gone", async () => {
    await send([SPAGHETTI, DOUBT]);
    expect(await finish(2)).toEqual({ prices: 2, removed: 0 });
    const before = await rows();
    expect((await send([{ ...SPAGHETTI, priceCents: 90 }], { readId: "r2" })).stored).toBe(1);
    const after = await rows();
    expect(after.map((r) => r.id)).toEqual(before.map((r) => r.id));
    expect(after.map((r) => r.priceCents)).toEqual([129, 90]);

    // One request was lost: nothing is removed.
    const lost = await post("/finish", { chain: CHAIN, readId: "r2", stored: 2 });
    expect(lost.status).toBe(409);
    expect(await rows()).toHaveLength(2);
    expect(await finish(1, { readId: "r2" })).toEqual({ prices: 1, removed: 1 });
    expect((await rows()).map((r) => r.name)).toEqual(["Spaghetti 500 g"]);
    // The doubtful one is sold no more: nobody has to decide about it.
    const queue = (await (await ctx.operator()).req("GET", "/operator/catalog/queue")).json as OperatorCatalogQueue;
    expect(JSON.stringify(queue)).not.toContain("Farina 00 della nonna");
  });

  it("the daily re-reading decides like the sending, also for what is loose", async () => {
    await send([SPAGHETTI, DOUBT, ...["Zucchine", "Mele", "Prosciutto cotto", "Parmigiano Reggiano", "Aglio", "Zenzero", "Basilico", "Funghi porcini secchi", "Salmone affumicato", "Prezzemolo", "Peperoncino", "Pinoli"].map((name) => ({ externalId: name.replaceAll(" ", "-"), name, brand: null, loose: true, packageQuantity: { value: "1", unit: "kg" }, priceCents: 200 }))]);
    expect(await relinkProducts(ctx.db)).toMatchObject({ linked: 0, moved: 0, unlinked: 0 });
  });

  it("each chain has its own list, also for the same code", async () => {
    await send([SPAGHETTI]);
    await send([{ ...SPAGHETTI, priceCents: 80 }], { chain: "MD" });
    expect((await rows()).map((r) => r.priceCents).sort()).toEqual([100, 80].sort());
    expect(await finish(1, { chain: "MD" })).toEqual({ prices: 1, removed: 0 });
    expect(await rows()).toHaveLength(2);
  });

  it("a store chosen before we knew the chain gets the list, with the card saved there", async () => {
    const a = await ctx.account();
    const store = await nearby(a, "IN'S Mercato");
    expect((await a.req("PUT", `/sales-contexts/${store}/loyalty-card`, { has: true })).status).toBe(200);
    await send([SPAGHETTI], { chain: "iN's" });
    expect((await shelf(a, store)).map((p) => p.name)).toEqual(["Spaghetti 500 g"]);
    const chains = await ctx.db.select().from(s.retailers).where(sql`lower(${s.retailers.name}) like 'in%s%'`);
    expect(chains.map((r) => r.name)).toEqual(["iN's"]);
    expect((await a.req("GET", "/me/loyalty-cards")).json.retailerIds).toEqual([chains[0]!.id]);
  });
});

describe("a store of the chain", () => {
  it("has the list's prices on its page, in quotes and in estimates", async () => {
    const a = await ctx.account();
    const store = await nearby(a);
    const r = await spaghetti(a);
    expect(await shelf(a, store)).toEqual([]);
    expect(lineOf(await quoted(a, r, store))).toBeNull();

    await send([SPAGHETTI, DOUBT]);
    // The doubtful one waits for a person: no price until then.
    expect((await shelf(a, store)).map((p) => [p.name, p.observation!.price.amountCents, p.observation!.attribution?.providerKey])).toEqual([["Spaghetti 500 g", 100, "chain-lists"]]);
    const q = await quoted(a, r, store);
    expect(lineOf(q)).toEqual([100, 100]);
    expect(q.purchaseLines[0]!.attribution?.providerKey).toBe("chain-lists");
    expect((await a.req("GET", `/sales-contexts/${store}`)).json.coverage).toMatchObject({ pricedProducts: 1 });
    const estimates = (await a.req("POST", "/recipe-estimates", { recipeIds: [r.id], salesContextId: store })).json as RecipeEstimateResponse;
    expect(estimates.items[0]!.estimate).not.toBeNull();
  });

  it("the store chosen after the list came has it at once, and another chain's never does", async () => {
    await send([SPAGHETTI]);
    const a = await ctx.account();
    expect(await shelf(a, await nearby(a))).toHaveLength(1);
    expect(await shelf(a, await nearby(a, "Conad"))).toEqual([]);
    expect(await shelf(a, await nearby(a, "Bottega", null))).toEqual([]);
  });

  it("offers count while they last, the card's only with the card", async () => {
    const a = await ctx.account();
    const [store, r] = [await nearby(a), await spaghetti(a)];
    await send([{ ...SPAGHETTI, offer: { priceCents: 70, until: "2026-12-23" } }]);
    expect(lineOf(await quoted(a, r, store))).toEqual([70, 100]);
    now = new Date("2026-12-24T10:00:00Z");
    expect(lineOf(await quoted(a, r, store))).toEqual([100, 100]);
    now = NOW;
    await send([{ ...SPAGHETTI, offer: { priceCents: 70, until: "2026-12-23", card: true } }]);
    expect(lineOf(await quoted(a, r, store))).toEqual([100, 100]);
    await a.req("PUT", `/sales-contexts/${store}/loyalty-card`, { has: true });
    expect(lineOf(await quoted(a, r, store))).toEqual([70, 100]);
  });

  it("an offer without a full price is a price until it ends, then nothing", async () => {
    const a = await ctx.account();
    const [store, r] = [await nearby(a), await spaghetti(a)];
    await send([{ ...SPAGHETTI, priceCents: null, offer: { priceCents: 70, until: "2026-12-23" } }]);
    expect((await shelf(a, store))[0]!.observation).toMatchObject({ offerOnly: true, price: { amountCents: 70 } });
    expect(lineOf(await quoted(a, r, store))![0]).toBe(70);
    now = new Date("2026-12-24T10:00:00Z");
    expect(lineOf(await quoted(a, r, store))).toBeNull();
    expect(await shelf(a, store)).toEqual([]);
    expect((await a.req("GET", `/sales-contexts/${store}`)).json.coverage).toMatchObject({ pricedProducts: 0 });
  });

  it("says apart what the list never had, what it had, and a store without a list (spesa.md §5.7)", async () => {
    const a = await ctx.account();
    const [store, conad, r] = [await nearby(a), await nearby(a, "Conad"), await spaghetti(a)];
    const why = async (at: string) => (await quoted(a, r, at)).costs.fullPurchase.unresolved.map((u) => u.reason);
    const FARINA = { ...SPAGHETTI, externalId: "farina-00", name: "Farina 00 500 g" };
    await send([SPAGHETTI], { chain: "Lidl" });
    // Eurospin's list has not been read yet, Conad's never will: nobody can say what they sell.
    expect(await why(store)).toEqual(["missing_price"]);
    await send([FARINA]);
    // The recipe asks for spaghetti alone: the flour of the list is enough to know there is one.
    expect(await why(store)).toEqual(["not_in_store"]);
    expect(await why(conad)).toEqual(["missing_price"]);

    await send([SPAGHETTI, FARINA]);
    expect(await why(store)).toEqual([]);
    await ctx.db.execute(sql`
      update price_observations set provenance = coalesce(provenance, '{}'::jsonb) || '{"priceRole":"withdrawn"}'::jsonb
      where product_id in (select id from products where name = ${SPAGHETTI.name})`);
    expect(await why(store)).toEqual(["missing_price"]);
  });

  it("an offer alone does not hide the person's own price when it does not apply", async () => {
    const a = await ctx.account();
    const [store, r] = [await nearby(a), await spaghetti(a)];
    now = new Date("2026-12-20T10:00:00Z");
    await send([SPAGHETTI], { readDay: "2026-12-19" });
    const [p] = await shelf(a, store);
    const typed = await a.req("POST", "/price-observations/manual", { contextId: store, productId: p!.id, priceCents: 85, observedOn: "2026-12-20" });
    expect(typed.status, JSON.stringify(typed.json)).toBeLessThan(300);
    now = NOW;
    await send([{ ...SPAGHETTI, priceCents: null, offer: { priceCents: 70, until: "2026-12-23" } }]);
    expect(lineOf(await quoted(a, r, store))![0]).toBe(70);
    now = new Date("2026-12-24T10:00:00Z");
    expect(lineOf(await quoted(a, r, store))).toEqual([85, 85]);
    now = NOW;
    await send([{ ...SPAGHETTI, priceCents: null, offer: { priceCents: 70, until: "2026-12-23", card: true } }]);
    expect(lineOf(await quoted(a, r, store))).toEqual([85, 85]);
  });

  it("what is sold loose costs what one takes", async () => {
    const a = await ctx.account();
    const store = await nearby(a);
    const sent = await send([{ externalId: "zucchine", name: "Zucchine", brand: null, loose: true, packageQuantity: { value: "1", unit: "kg" }, priceCents: 200 }]);
    expect(sent).toMatchObject({ linked: 1 });
    const r = await recipe(a, input("Zucchine lesse", 2, "300 g di zucchine"));
    const q = await quoted(a, r, store);
    // What the scales say is known at the till: an estimate, never a certain total.
    expect(q.costs.fullPurchase).toMatchObject({ totalCents: null, estimatedTotalCents: 60 });
  });

  it("a name with HTML entities and the producer twice is saved readable", async () => {
    const sent = await send([{ ...SPAGHETTI, externalId: "pelosi", name: "Pelosi S. &amp; C. Spaghetti 500 g Pelosi S. &amp; C.", brand: "Pelosi S. &amp; C." }]);
    expect(sent).toMatchObject({ stored: 1 });
    const [saved] = await ctx.db.select({ name: s.products.name, brand: s.products.brand }).from(s.products).where(sql`${s.products.name} ilike '%pelosi%'`);
    expect(saved).toEqual({ name: "Pelosi S. & C. Spaghetti 500 g", brand: "Pelosi S. & C." });
  });

  it("«Altri negozi» counts the lists, and offers only while they last", async () => {
    const a = await ctx.account();
    const [here, there] = [await nearby(a, "Lidl"), await nearby(a)];
    await send([{ ...SPAGHETTI, priceCents: null, offer: { priceCents: 70, until: "2026-12-23" } }]);
    const r = await spaghetti(a);
    const made = await a.req("POST", "/shopping-lists", { recipes: [{ recipeVersionId: r.shownVersion.id }], salesContextId: here });
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    const seen = async () => {
      const res = await a.req("GET", `/shopping-lists/${made.json.id}/stores`);
      expect(res.status, JSON.stringify(res.json)).toBe(200);
      return (res.json as StoreComparison).stores.filter((x) => x.context.id === there).map((x) => x.estimatedCents);
    };
    expect(await seen()).toEqual([70]);
    now = new Date("2026-12-24T10:00:00Z");
    expect(await seen()).toEqual([]);
  });

  it("the person's own price goes with the list's, and stays theirs", async () => {
    const [a, b] = [await ctx.account(), await ctx.account()];
    await send([SPAGHETTI]);
    const [mine, theirs] = [await nearby(a), await nearby(b)];
    const [p] = await shelf(a, mine);
    const res = await a.req("POST", "/price-observations/manual", { contextId: mine, productId: p!.id, priceCents: 85, observedOn: "2026-12-22" });
    expect(res.status, JSON.stringify(res.json)).toBeLessThan(300);
    expect((await shelf(a, mine))[0]!.observation!.price.amountCents).toBe(85);
    expect((await shelf(b, theirs))[0]!.observation!.price.amountCents).toBe(100);
  });
});

describe("who sees a list", () => {
  it("nobody can choose the list itself, and a guest sees none of it", async () => {
    await send([SPAGHETTI]);
    const [a, g] = [await ctx.account(), new Client(ctx.app)];
    await g.guest();
    const [list] = await ctx.db.select().from(s.salesContexts).where(sql`${s.salesContexts.retailerId} is not null`);
    for (const c of [a, g]) {
      expect((await c.req("GET", `/sales-contexts/${list!.id}`)).status).toBe(404);
      expect((await c.req("GET", `/products?contextId=${list!.id}`)).status).toBe(404);
      expect(((await c.req("GET", "/sales-contexts")).json.items as SalesContext[]).some((x) => x.id === list!.id)).toBe(false);
    }
  });

  it("a public store of the chain has it for accounts only", async () => {
    await send([SPAGHETTI]);
    const [retailer] = await ctx.db.select().from(s.retailers).where(eq(s.retailers.name, CHAIN));
    const [ingest] = await ctx.db.select().from(s.priceProviders).where(eq(s.priceProviders.key, "ingest"));
    const [store] = await ctx.db.insert(s.stores).values({ name: "Eurospin di tutti", retailerId: retailer!.id }).returning();
    const [pub] = await ctx.db
      .insert(s.salesContexts)
      .values({ providerId: ingest!.id, storeId: store!.id, channel: "physical", fulfillment: "in_store", scope: "public", dataMode: "provider" })
      .returning();
    const [a, g] = [await ctx.account(), new Client(ctx.app)];
    await g.guest();
    expect(await shelf(g, pub!.id)).toEqual([]);
    const r = await spaghetti(a, "public");
    expect(lineOf(await quoted(g, r, pub!.id))).toBeNull();
    const own = await ctx.db.select().from(s.priceObservations).where(and(eq(s.priceObservations.contextId, pub!.id)));
    expect(own).toEqual([]);
  });
});

describe("ops coverage --unpriced (spesa.md §5.7)", () => {
  it("counts the public recipes' rows without a price by cause, and says nothing of what is private", async () => {
    const c = new Client(ctx.app);
    await ctx.account(c);
    const before = await unpricedByChain(ctx.db, { PRICE_MAX_AGE_HOURS: 720 }, NOW);
    expect(before).toEqual([]);

    await send([SPAGHETTI]);
    await finish(1);
    const empty = (await unpricedByChain(ctx.db, { PRICE_MAX_AGE_HOURS: 720 }, NOW))[0]!;
    await recipe(c, input("Prova pubblica", 2, "200 g di spaghetti\n100 g di guanciale\n1 frobozzo segreto"), "public");
    await recipe(c, input("Prova privata", 2, "100 g di tartufo nero\n2 zucchine"), "private");
    const [chain, ...others] = await unpricedByChain(ctx.db, { PRICE_MAX_AGE_HOURS: 720 }, NOW);
    expect(others).toEqual([]);
    expect(chain).toMatchObject({ chain: CHAIN, recipes: empty.recipes + 1, rows: empty.rows + 3, unpriced: empty.unpriced + 2 });
    const rowsOf = (from: typeof empty, cause: string) => from.causes.find((x) => x.cause === cause);
    expect(rowsOf(chain!, "ingredient_unresolved")).toEqual({ cause: "ingredient_unresolved", rows: (rowsOf(empty, "ingredient_unresolved")?.rows ?? 0) + 1, foods: [] });
    expect(JSON.stringify(chain!.causes)).toContain("guanciale");
    expect(JSON.stringify(chain)).not.toMatch(/frobozzo|tartufo|zucchin|Prova/);
  });

  it("a food only another shop sells is «not in store»", async () => {
    const c = new Client(ctx.app);
    await ctx.account(c);
    await recipe(c, input("Due cose", 2, "200 g di spaghetti\n1 kg di farina 00"), "public");
    await send([SPAGHETTI]);
    await finish(1);
    await ok("/prices", { chain: "Lidl", readId: "r1", readDay: READ_DAY, products: [{ ...SPAGHETTI, externalId: "farina-00", name: "Farina 00 1 kg", packageQuantity: { value: "1", unit: "kg" } }] });
    const causeOf = (from: Awaited<ReturnType<typeof unpricedByChain>>, chain: string, name: RegExp) =>
      from.find((x) => x.chain === chain)!.causes.filter((x) => x.foods.some((f) => name.test(f.name))).map((x) => x.cause);
    const today = await unpricedByChain(ctx.db, { PRICE_MAX_AGE_HOURS: 720 }, NOW);
    expect(causeOf(today, CHAIN, /^farina/)).toEqual(["not_in_store"]);
    expect(causeOf(today, "Lidl", /^spaghetti/)).toEqual(["not_in_store"]);
    expect(causeOf(today, CHAIN, /^spaghetti/)).toEqual([]);
  });
});
