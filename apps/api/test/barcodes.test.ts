import type { BarcodeFood, BarcodeLookup, BarcodeProposals, PantryDetail, RecipeDetail, RecipeList } from "@boh/contracts";
import { DEMO_IDS, ProviderMappingFile, schema as s } from "@boh/db";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { OFF_PROVIDER_KEY } from "../src/providers/open-food-facts.ts";
import { LIMITS } from "../src/security/rate-limit.ts";
import { Client, createTestContext } from "./harness.ts";
import { fakeOff, OFF, offPage, testGtin, testShopCode } from "./off-net.ts";

/** `POST /barcode-lookups` and `PUT /barcode-foods` (docs/algoritmi/codice-a-barre.md §3–§5, D). Synthetic codes only. */

const START = Date.now();
const NOBODY = "00000000-0000-4000-8000-00000000ffff";
let clock = START;
const fake = fakeOff();
const net = fake.net;
let ctx: Awaited<ReturnType<typeof createTestContext>>;
let n = 1000;
/** A code no other test uses. */
let code: string;

beforeAll(async () => {
  ctx = await createTestContext({ catalog: true, now: () => new Date(clock), openFoodFacts: fake, env: { OFF_LOOKUP_ENABLED: "true", OFF_BASE_URL: "https://off.example", LOG_LEVEL: "info" } });
});
afterAll(async () => ctx?.dispose());
beforeEach(async () => {
  // Past the limit of the minute, and past any pause.
  clock += 61 * 60_000;
  code = testGtin(++n);
  net.answers.clear();
  net.calls.length = 0;
  await setOff("enabled");
});

const setOff = (status: "enabled" | "evaluating") => ctx.db.update(s.priceProviders).set({ status }).where(eq(s.priceProviders.key, OFF_PROVIDER_KEY));
async function idOf(key: string): Promise<string> {
  const [row] = await ctx.db.select({ id: s.ingredients.id }).from(s.ingredients).where(eq(s.ingredients.key, key));
  return row!.id;
}
async function lookup(c: Client, body: Record<string, unknown>): Promise<BarcodeLookup> {
  const res = await c.req("POST", "/barcode-lookups", body);
  expect(res.status).toBe(200);
  return res.json as BarcodeLookup;
}
const remember = (c: Client, body: Record<string, unknown>) => c.req("PUT", "/barcode-foods", body);
const principalOf = async (c: Client) => (await c.req("GET", "/me")).json.principalId as string;

type NewProduct = Partial<typeof s.products.$inferInsert> & { provider?: string; food?: string; price?: { contextId: string; cents: number } };
async function addProduct({ provider, food, price, ...over }: NewProduct): Promise<string> {
  const providerId = provider ? (await ctx.db.select({ id: s.priceProviders.id }).from(s.priceProviders).where(eq(s.priceProviders.key, provider)))[0]!.id : null;
  const [row] = await ctx.db
    .insert(s.products)
    .values({ name: "Prodotto di prova", packageLabel: "1 kg", usableQuantity: "1000", usableUnit: "g", scope: "public", providerId, ...over })
    .returning({ id: s.products.id });
  if (food) await ctx.db.insert(s.productMatches).values({ productId: row!.id, ingredientId: await idOf(food), scope: "public" });
  if (price) {
    await ctx.db.insert(s.priceObservations).values({
      productId: row!.id,
      contextId: price.contextId,
      priceCents: price.cents,
      usableQuantity: over.usableQuantity ?? "1000",
      usableUnit: over.usableUnit ?? "g",
      observedAt: new Date(START - 3_600_000),
      observedAtPrecision: "instant",
      sourceType: "demo",
      providerId,
      availability: "available",
    });
  }
  return row!.id;
}

describe("who and what", () => {
  it("is for accounts, and refuses a shop of somebody else", async () => {
    expect((await new Client(ctx.app).req("POST", "/barcode-lookups", { code })).status).toBe(401);
    const guest = new Client(ctx.app);
    await guest.guest();
    expect((await guest.req("POST", "/barcode-lookups", { code })).status).toBe(403);
    expect((await remember(guest, { code, isFood: false })).status).toBe(403);
    const a = await ctx.account();
    expect((await a.req("POST", "/barcode-lookups", { code, salesContextId: NOBODY })).status).toBe(404);
    expect((await remember(a, { code, isFood: false, salesContextId: NOBODY })).status).toBe(404);
    expect(net.calls).toHaveLength(0);
  });

  it("answers wrong numbers and books without searching them", async () => {
    const a = await ctx.account();
    const wrong = code.slice(0, 12) + ((Number(code[12]) + 1) % 10);
    expect(await lookup(a, { code: wrong })).toMatchObject({ code: wrong, kind: null, outcome: "invalid", product: null, food: { proposal: null, isFood: null } });
    expect(await lookup(a, { code: "9780000000002" })).toMatchObject({ kind: "not_food", outcome: "not_found", food: { isFood: false, needsConfirmation: false } });
    expect((await remember(a, { code: wrong, isFood: false })).status).toBe(422);
    expect((await remember(a, { code: "9780000000002", isFood: false })).status).toBe(422);
    expect(net.calls).toHaveLength(0);
  });

  it("has a limit for each person", async () => {
    const a = await ctx.account();
    await remember(a, { code, isFood: false, name: "Detersivo di prova" });
    const statuses: number[] = [];
    for (let i = 0; i <= LIMITS.barcodeLookups.limit; i++) statuses.push((await a.req("POST", "/barcode-lookups", { code })).status);
    expect(statuses.filter((x) => x === 200)).toHaveLength(LIMITS.barcodeLookups.limit);
    expect(statuses.at(-1)).toBe(429);
  });
});

describe("where the product comes from (§3.2)", () => {
  it("asks Open Food Facts only when nobody else knows the code", async () => {
    const a = await ctx.account();
    net.answers.set(code, OFF.found);
    const outside = await lookup(a, { code: ` ${code.slice(0, 1)} ${code.slice(1, 7)} ${code.slice(7)}` });
    expect(outside).toMatchObject({
      code,
      kind: "gtin",
      outcome: "found",
      product: {
        productId: null,
        name: "Passata di pomodoro Prodotto di prova",
        brand: "Marca Prova",
        packageLabel: "700 g",
        netQuantity: { value: "700", unit: "g" },
        source: "open_food_facts",
        attribution: { label: "Open Food Facts", licence: "ODbL", url: `https://world.openfoodfacts.org/product/${code}` },
        declaredAllergens: { contains: [], mayContain: [], incomplete: false },
      },
      food: { needsConfirmation: true },
      prices: [],
    });
    expect(outside.product!.allergensAttribution).toEqual(outside.product!.attribution);

    // A price source has it: it comes before, and nobody is asked.
    const other = testGtin(++n);
    await addProduct({ provider: "demo", externalId: other, gtin: other, name: "Riso di prova", brand: "Marca Prova", food: "riso-carnaroli" });
    const sold = await lookup(a, { code: other, salesContextId: DEMO_IDS.contextAlfa });
    expect(sold).toMatchObject({ outcome: "found", product: { source: "price_source", providerKey: "demo", name: "Riso di prova", declaredAllergens: null, allergensAttribution: null } });
    // Ours comes before the source's.
    await addProduct({ gtin: other, name: "Riso nostro" });
    expect(await lookup(a, { code: other, salesContextId: DEMO_IDS.contextAlfa })).toMatchObject({ product: { source: "reviewed", providerKey: null, name: "Riso nostro" } });
    // And the person's own words before everything.
    await remember(a, { code: other, ingredientId: await idOf("riso-carnaroli"), name: "Il mio riso", quantity: { value: "0.5", unit: "kg" } });
    expect(await lookup(a, { code: other, salesContextId: DEMO_IDS.contextAlfa })).toMatchObject({ product: { source: "yours", name: "Il mio riso", netQuantity: { value: "0.5", unit: "kg" } } });
    expect(net.calls).toHaveLength(1);
  });

  it("finds the same product written as UPC-A or EAN-14", async () => {
    const a = await ctx.account();
    await addProduct({ gtin: `0${code}`, name: "Scritto con lo zero" });
    expect(await lookup(a, { code })).toMatchObject({ code, product: { name: "Scritto con lo zero" } });
  });

  it("keeps an unknown quantity unknown", async () => {
    const a = await ctx.account();
    net.answers.set(code, OFF.noQuantity);
    expect(await lookup(a, { code })).toMatchObject({ outcome: "found", product: { packageLabel: "una confezione", netQuantity: null, brand: null } });
  });

  it("says «not found» and «can't ask» apart", async () => {
    const a = await ctx.account();
    expect(await lookup(a, { code })).toMatchObject({ outcome: "not_found", product: null });
    const other = testGtin(++n);
    net.answers.set(other, OFF.tooMany);
    expect(await lookup(a, { code: other })).toMatchObject({ outcome: "source_unavailable", product: null });
  });

  it("works the same with Open Food Facts off, and asks nobody", async () => {
    await setOff("evaluating");
    const a = await ctx.account();
    net.answers.set(code, OFF.found);
    expect(await lookup(a, { code })).toMatchObject({ outcome: "not_found", product: null });
    expect((await remember(a, { code, ingredientId: await idOf("spaghetti"), name: "La mia pasta" })).status).toBe(200);
    expect(await lookup(a, { code })).toMatchObject({ outcome: "found", product: { name: "La mia pasta" }, food: { proposal: { name: "spaghetti", reason: "your_choice" }, needsConfirmation: false } });
    expect(net.calls).toHaveLength(0);
  });

  it("never shows somebody else's product", async () => {
    const [a, b] = [await ctx.account(), await ctx.account()];
    await addProduct({ gtin: code, name: "Solo mio", scope: "private", ownerPrincipalId: await principalOf(a) });
    expect(await lookup(a, { code })).toMatchObject({ product: { source: "yours", name: "Solo mio" } });
    expect(await lookup(b, { code })).toMatchObject({ outcome: "not_found", product: null });
  });
});

describe("prices (§7)", () => {
  it("shows those of the chosen shop only, and marks another package", async () => {
    const a = await ctx.account();
    const base = { provider: "demo", gtin: code, name: "Riso di prova" };
    await addProduct({ ...base, externalId: `${code}-a`, price: { contextId: DEMO_IDS.contextAlfa, cents: 321 } });
    await addProduct({ ...base, externalId: `${code}-b`, price: { contextId: DEMO_IDS.contextBeta, cents: 299 } });
    expect((await lookup(a, { code })).prices).toEqual([]);
    const alfa = await lookup(a, { code, salesContextId: DEMO_IDS.contextAlfa });
    expect(alfa.prices.map((p) => [p.observation.price.amountCents, p.packageMismatch])).toEqual([[321, false]]);
    await remember(a, { code, ingredientId: await idOf("riso-carnaroli"), name: "Riso piccolo", quantity: { value: "500", unit: "g" } });
    const mine = await lookup(a, { code, salesContextId: DEMO_IDS.contextAlfa });
    expect(mine.prices.map((p) => [p.observation.price.amountCents, p.packageMismatch])).toEqual([[321, true]]);
  });

  it("changes no quote when a food is chosen", async () => {
    const a = await ctx.account();
    const list = (await a.req("GET", "/recipes?q=carbonara")).json as RecipeList;
    const recipe = (await a.req("GET", `/recipes/${list.items[0]!.id}`)).json as RecipeDetail;
    const [demo] = await ctx.db
      .select({ id: s.products.id })
      .from(s.products)
      .innerJoin(s.productMatches, eq(s.productMatches.productId, s.products.id))
      .where(eq(s.productMatches.ingredientId, await idOf("spaghetti")))
      .limit(1);
    await ctx.db.update(s.products).set({ gtin: code }).where(eq(s.products.id, demo!.id));
    const quote = async () => {
      const res = await a.req("POST", "/quotes", { recipes: [{ recipeVersionId: recipe.shownVersion.id }], salesContextId: DEMO_IDS.contextAlfa });
      expect(res.status).toBeLessThan(300);
      const { quoteId: _, createdAt: __, recheckAfter: ___, ...rest } = res.json;
      return rest;
    };
    const before = await quote();
    expect((await remember(a, { code, ingredientId: await idOf("zucchero") })).status).toBe(200);
    clock += 1_000;
    expect(await quote()).toEqual(before);
  });
});

describe("which food (§4)", () => {
  it("proposes in order: category before the name, reviewed before them, yours before all", async () => {
    const a = await ctx.account();
    net.answers.set(code, OFF.found);
    const byName = await lookup(a, { code });
    expect(byName.food.proposal === null || byName.food.proposal.reason === "name").toBe(true);
    // The most precise category wins; a wide one we don't have proposes nothing.
    await ctx.db.insert(s.offCategoryIngredients).values([
      { category: "en:test-sauces", ingredientId: await idOf("sale-fino") },
      { category: "en:test-tomato-purees", ingredientId: await idOf("passata-pomodoro") },
    ]);
    expect((await lookup(a, { code })).food).toMatchObject({ proposal: { name: "passata di pomodoro", reason: "category" }, needsConfirmation: true, isFood: true });
    await ctx.db.insert(s.barcodeFoods).values({ scope: "public", gtin: code, isFood: true, ingredientId: await idOf("zucchero") });
    expect((await lookup(a, { code })).food).toMatchObject({ proposal: { name: "zucchero semolato", reason: "reviewed" }, needsConfirmation: true });
    await remember(a, { code, ingredientId: await idOf("sale-fino") });
    expect((await lookup(a, { code })).food).toMatchObject({ proposal: { name: "sale fino", reason: "your_choice" }, needsConfirmation: false });
    await ctx.db.delete(s.offCategoryIngredients);
  });

  it("a category that is none of our foods stops the wider ones", async () => {
    const a = await ctx.account();
    net.answers.set(code, OFF.found);
    try {
      await ctx.db.insert(s.offCategoryIngredients).values({ category: "en:test-sauces", ingredientId: await idOf("sale-fino") });
      expect((await lookup(a, { code })).food.proposal).toMatchObject({ name: "sale fino", reason: "category" });
      await ctx.db.insert(s.offCategoryIngredients).values({ category: "en:test-tomato-purees", ingredientId: null });
      expect((await lookup(a, { code })).food.proposal?.reason).not.toBe("category");
    } finally {
      await ctx.db.delete(s.offCategoryIngredients);
    }
  });

  it("uses the link of a price source's product", async () => {
    const a = await ctx.account();
    await addProduct({ provider: "demo", externalId: code, gtin: code, name: "Nome che non dice niente", food: "riso-carnaroli" });
    expect((await lookup(a, { code, salesContextId: DEMO_IDS.contextAlfa })).food).toMatchObject({ proposal: { name: "riso carnaroli", reason: "reviewed" }, needsConfirmation: true });
  });

  it("proposes nothing against the label's allergens, and doesn't remember it", async () => {
    const a = await ctx.account();
    net.answers.set(code, OFF.allergens);
    const riso = await idOf("riso-carnaroli");
    // By its name alone it is a doubt (a brand nobody knows): the food is left out, and we say it.
    const doubt = (await lookup(a, { code })).food;
    expect(doubt).toMatchObject({ proposal: null, allergenWarning: { allergens: ["latte"], ingredientName: "riso carnaroli" } });
    expect(doubt.candidates.map((c) => c.ingredientId)).not.toContain(riso);
    await ctx.db.insert(s.offCategoryIngredients).values({ category: "en:test-rices", ingredientId: riso });
    const first = await lookup(a, { code });
    expect(first.product).toMatchObject({ declaredAllergens: { contains: ["latte"], mayContain: ["frutta_a_guscio"] } });
    expect(first.food).toMatchObject({ proposal: null, allergenWarning: { allergens: ["latte"], ingredientName: "riso carnaroli" } });
    expect(first.food.candidates[0]).toEqual({ ingredientId: riso, name: "riso carnaroli" });
    const refused = await remember(a, { code, ingredientId: riso });
    expect(refused.status).toBe(422);
    expect(refused.json.error.fieldErrors.ingredientId).toBeDefined();
    expect(await ctx.db.select().from(s.barcodeFoods).where(eq(s.barcodeFoods.gtin, code))).toHaveLength(0);
    // A food that has them is fine.
    expect((await remember(a, { code, ingredientId: await idOf("burro") })).status).toBe(200);
    // An old choice made before we knew the label is stopped too.
    await ctx.db.update(s.barcodeFoods).set({ ingredientId: riso }).where(eq(s.barcodeFoods.gtin, code));
    expect((await lookup(a, { code })).food).toMatchObject({ proposal: null, needsConfirmation: true, allergenWarning: { allergens: ["latte"] } });
    await ctx.db.delete(s.offCategoryIngredients);
  });
});

describe("allergens we only half know (§4.1)", () => {
  const WARNING = { attribution: { label: "Open Food Facts" } };

  it("never calls sure a product whose label we can't read to the end", async () => {
    const a = await ctx.account();
    const riso = await idOf("riso-carnaroli");
    await addProduct({ gtin: code, name: "Riso di prova", food: "riso-carnaroli" });
    await ctx.db.insert(s.offProducts).values({ gtin: code, outcome: "found", name: "Riso", allergens: ["de:sellerie-xyz"], checkedAt: new Date(clock) });
    const first = await lookup(a, { code });
    expect(first.product!.declaredAllergens).toMatchObject({ incomplete: true });
    expect(first.food).toMatchObject({ proposal: { ingredientId: riso }, needsConfirmation: true, allergenWarning: { allergens: [], incomplete: true, ingredientName: null, ...WARNING } });
    // Remembered, since nothing contradicts it, but asked again every time.
    expect((await remember(a, { code, ingredientId: riso })).status).toBe(200);
    expect((await lookup(a, { code })).food).toMatchObject({ proposal: { reason: "your_choice" }, needsConfirmation: true, allergenWarning: { incomplete: true } });
  });

  it("uses those of a page without a name", async () => {
    const a = await ctx.account();
    net.answers.set(code, offPage({ allergens_tags: ["en:milk"], traces_tags: ["en:nuts"] }));
    expect(await lookup(a, { code })).toMatchObject({
      outcome: "not_found",
      product: null,
      food: { proposal: null, allergenWarning: { allergens: ["latte"], mayContain: ["frutta_a_guscio"], ingredientName: null, ...WARNING } },
    });
    const riso = await idOf("riso-carnaroli");
    expect((await remember(a, { code, ingredientId: riso })).status).toBe(422);
    await ctx.db.insert(s.barcodeFoods).values({ scope: "public", gtin: code, isFood: true, ingredientId: riso });
    expect((await lookup(a, { code })).food).toMatchObject({ proposal: null, allergenWarning: { allergens: ["latte"], ingredientName: "riso carnaroli" } });
  });

  it("says the traces of a page without a name, and stops nothing for them", async () => {
    const a = await ctx.account();
    net.answers.set(code, offPage({ traces_tags: ["en:nuts"] }));
    const riso = await idOf("riso-carnaroli");
    expect((await lookup(a, { code })).food.allergenWarning).toMatchObject({ allergens: [], mayContain: ["frutta_a_guscio"] });
    expect((await remember(a, { code, ingredientId: riso })).status).toBe(200);
    expect((await lookup(a, { code })).food).toMatchObject({ proposal: { ingredientId: riso }, needsConfirmation: false, allergenWarning: { mayContain: ["frutta_a_guscio"] } });
  });

  it("still warns and refuses from the copy with the source off, and shows nothing else of it", async () => {
    const a = await ctx.account();
    net.answers.set(code, OFF.allergens);
    await lookup(a, { code });
    await setOff("evaluating");
    // Long after the copy, but still inside the 90 days of the session.
    clock += 80 * 24 * 60 * 60_000;
    const riso = await idOf("riso-carnaroli");
    const off = await lookup(a, { code });
    expect(off).toMatchObject({ outcome: "not_found", product: null, food: { proposal: null, candidates: [], allergenWarning: { allergens: ["latte"], ingredientName: null } } });
    expect((await remember(a, { code, ingredientId: riso })).status).toBe(422);
    await addProduct({ gtin: code, name: "Riso di prova", food: "riso-carnaroli" });
    expect(await lookup(a, { code })).toMatchObject({
      product: { source: "reviewed", declaredAllergens: { contains: ["latte"] }, allergensAttribution: WARNING.attribution },
      food: { proposal: null, allergenWarning: { ingredientName: "riso carnaroli" } },
    });
    expect(net.calls).toHaveLength(1);
  });
});

describe("what the name can't settle (§4)", () => {
  it("proposes nobody when two products of the code are different foods", async () => {
    const a = await ctx.account();
    // The first name alone would be sure.
    await addProduct({ gtin: code, name: "Zucchero semolato", food: "zucchero" });
    expect((await lookup(a, { code })).food.proposal).toMatchObject({ name: "zucchero semolato" });
    await addProduct({ gtin: code, name: "Sale fino", food: "sale-fino" });
    const { food } = await lookup(a, { code });
    expect(food).toMatchObject({ proposal: null, isFood: null, needsConfirmation: true, allergenWarning: null });
    expect(food.candidates.slice(0, 2).map((c) => c.name)).toEqual(["sale fino", "zucchero semolato"]);
  });

  it("does not bring back a food an operator refused", async () => {
    const a = await ctx.account();
    // The shop said it has no brand: with a brand nobody told, the name alone is never sure.
    const productId = await addProduct({ gtin: code, name: "Zucchero semolato", noBrand: true });
    expect((await lookup(a, { code })).food).toMatchObject({ proposal: { name: "zucchero semolato", reason: "name" } });
    await ctx.db.update(s.products).set({ attributes: { match: { by: "person", outcome: "none" } } }).where(eq(s.products.id, productId));
    expect((await lookup(a, { code })).food).toMatchObject({ proposal: null, candidates: [] });
    // A person's own choice still counts.
    await remember(a, { code, ingredientId: await idOf("zucchero") });
    expect((await lookup(a, { code })).food).toMatchObject({ proposal: { reason: "your_choice" } });
  });
});

it("keeps only real codes on a bought item", async () => {
  const a = await ctx.account();
  const [list] = await ctx.db.insert(s.shoppingLists).values({ name: "Prova", ownerPrincipalId: await principalOf(a) }).returning({ id: s.shoppingLists.id });
  const add = (purchasedGtin: string | null) => ctx.db.insert(s.shoppingItems).values({ listId: list!.id, origin: "manual", name: "Pane", department: "altro", purchasedGtin });
  for (const ok of [null, code, code.slice(0, 8)]) await add(ok);
  for (const wrong of ["", "abc", code.slice(0, 12), ` ${code}`]) await expect(add(wrong)).rejects.toMatchObject({ cause: { constraint_name: "shopping_items_purchased_gtin" } });
});

describe("remembering (PUT /barcode-foods)", () => {
  it("keeps one choice for a code, the last one, visible only to who made it", async () => {
    const [a, b] = [await ctx.account(), await ctx.account()];
    const spaghetti = await idOf("spaghetti");
    const first = await remember(a, { code, ingredientId: spaghetti, name: "Nome segreto", brand: "Marca mia", quantity: { value: "500", unit: "g" } });
    expect(first.status).toBe(200);
    expect(first.json as BarcodeFood).toMatchObject({ code, isFood: true, ingredient: { ingredientId: spaghetti, name: "spaghetti" }, name: "Nome segreto", brand: "Marca mia", quantity: { value: "500", unit: "g" } });
    expect(JSON.stringify(await lookup(b, { code }))).not.toContain("segreto");
    // A new choice replaces the old; what isn't sent stays, null empties.
    expect((await remember(a, { code, ingredientId: await idOf("zucchero"), quantity: null })).json).toMatchObject({ ingredient: { name: "zucchero semolato" }, name: "Nome segreto", quantity: null });
    expect((await remember(a, { code, isFood: false })).json).toMatchObject({ isFood: false, ingredient: null });
    expect((await lookup(a, { code })).food).toMatchObject({ proposal: null, isFood: false, needsConfirmation: false });
    expect(await ctx.db.select().from(s.barcodeFoods).where(eq(s.barcodeFoods.gtin, code))).toHaveLength(1);
    // It is in «Scarica i tuoi dati», of who made it only.
    expect((await a.req("GET", "/me/export")).json.barcodes).toMatchObject([{ code, isFood: false, name: "Nome segreto" }]);
    expect((await b.req("GET", "/me/export")).json.barcodes).toEqual([]);
  });

  it("refuses half requests and foods that aren't there for them", async () => {
    const [a, b] = [await ctx.account(), await ctx.account()];
    const spaghetti = await idOf("spaghetti");
    expect((await remember(a, { code })).status).toBe(422);
    expect((await remember(a, { code, ingredientId: spaghetti, isFood: false })).status).toBe(422);
    expect((await remember(a, { code, ingredientId: spaghetti, quantity: { value: "0", unit: "g" } })).status).toBe(422);
    expect((await remember(a, { code, ingredientId: NOBODY })).status).toBe(404);
    const [own] = await ctx.db
      .insert(s.ingredients)
      .values({ key: "cibo-solo-di-b", canonicalName: "cibo solo di b", status: "pending", ownerPrincipalId: await principalOf(b) })
      .returning({ id: s.ingredients.id });
    expect((await remember(a, { code, ingredientId: own!.id })).status).toBe(404);
    expect((await remember(b, { code, ingredientId: own!.id })).status).toBe(200);
  });

  it("leaves one row when the same person saves twice at once", async () => {
    const a = await ctx.account();
    const [x, y] = [await idOf("spaghetti"), await idOf("zucchero")];
    const all = await Promise.all([x, y, x, y].map((ingredientId) => remember(a, { code, ingredientId })));
    expect(all.map((r) => r.status)).toEqual([200, 200, 200, 200]);
    expect(await ctx.db.select().from(s.barcodeFoods).where(eq(s.barcodeFoods.gtin, code))).toHaveLength(1);
  });

  it("asks outside once when two people scan the same thing together", async () => {
    const [a, b] = [await ctx.account(), await ctx.account()];
    net.answers.set(code, OFF.found);
    const [x, y] = await Promise.all([lookup(a, { code }), lookup(b, { code })]);
    expect(x.product).toEqual(y.product);
    expect(net.calls).toHaveLength(1);
  });
});

describe("codes a shop prints itself (§3.1)", () => {
  it("never leave, and are remembered for that chain and that person", async () => {
    const [a, b] = [await ctx.account(), await ctx.account()];
    const shop = testShopCode(++n);
    const here = { code: shop, salesContextId: DEMO_IDS.contextAlfa };
    const food = { ingredientId: await idOf("spaghetti"), name: "Pasta del banco" };
    expect(await lookup(a, here)).toMatchObject({ kind: "store_internal", outcome: "not_found" });
    expect((await remember(a, { code: shop, ...food })).status).toBe(422);
    expect((await remember(a, { ...here, ...food })).status).toBe(200);
    // The same chain, another shop.
    const beta = { code: shop, salesContextId: DEMO_IDS.contextBeta };
    expect(await lookup(a, beta)).toMatchObject({ product: { name: "Pasta del banco" }, food: { proposal: { name: "spaghetti" } } });
    expect(await lookup(b, here)).toMatchObject({ outcome: "not_found", food: { proposal: null } });
    // Without a shop, or in another chain, the number means nothing.
    expect(await lookup(a, { code: shop })).toMatchObject({ outcome: "not_found", food: { proposal: null } });
    const [chain] = await ctx.db.insert(s.retailers).values({ name: "Altra catena di prova" }).returning();
    const [store] = await ctx.db.insert(s.stores).values({ name: "Altro negozio", retailerId: chain!.id }).returning();
    const [elsewhere] = await ctx.db.insert(s.salesContexts).values({ storeId: store!.id, channel: "physical", scope: "public", dataMode: "demo" }).returning();
    expect(await lookup(a, { code: shop, salesContextId: elsewhere!.id })).toMatchObject({ outcome: "not_found", food: { proposal: null } });
    // Nor does a source's product of this chain show up there.
    const sold = testShopCode(++n);
    await addProduct({ provider: "demo", externalId: sold, gtin: sold, name: "Pane del banco", price: { contextId: DEMO_IDS.contextAlfa, cents: 250 } });
    expect(await lookup(a, { code: sold, salesContextId: DEMO_IDS.contextBeta })).toMatchObject({ product: { name: "Pane del banco" }, prices: [] });
    expect(await lookup(a, { code: sold, salesContextId: elsewhere!.id })).toMatchObject({ outcome: "not_found" });
    expect(net.calls).toHaveLength(0);
  });
});

describe("a lot with its code (§4.1, §H step 5)", () => {
  const newPantry = async (c: Client) => (await c.req("POST", "/pantries", { name: "Dispensa di prova" })).json as PantryDetail;
  const milk = { contains: ["latte"], mayContain: ["soia"], incomplete: false };
  const lotsIn = (pantryId: string) => ctx.db.select().from(s.pantryLots).where(eq(s.pantryLots.pantryId, pantryId)).orderBy(s.pantryLots.createdAt);

  it("keeps the code and what the server knows of the label, not what the phone says", async () => {
    const a = await ctx.account();
    const p = await newPantry(a);
    const riso = await idOf("riso");
    await ctx.db.insert(s.offProducts).values({ gtin: code, outcome: "found", name: "Riso di prova", allergens: ["en:milk"], traces: ["en:soybeans"], checkedAt: new Date(clock) });
    const res = await a.req("POST", `/pantries/${p.id}/lots`, { ingredientId: riso, quantityState: "known", quantity: { value: "500", unit: "g" }, gtin: ` ${code}`, declaredAllergens: { contains: [], mayContain: [], incomplete: false } });
    expect(res.status).toBe(201);
    expect((res.json as PantryDetail).lots[0]!).toMatchObject({ declaredAllergens: milk, allergensAttribution: { licence: "ODbL", url: `https://world.openfoodfacts.org/product/${code}` } });
    expect(await lotsIn(p.id)).toMatchObject([{ gtin: code, declaredAllergens: milk }]);

    // A code nobody knows, a shop's own, and no code: nobody told us, which is not «senza».
    for (const gtin of [testGtin(++n), testShopCode(++n), null]) {
      const q = await newPantry(a);
      const added = (await a.req("POST", `/pantries/${q.id}/lots`, { ingredientId: riso, quantityState: "present_unknown", gtin })).json as PantryDetail;
      expect(added.lots[0]!).toMatchObject({ declaredAllergens: null, allergensAttribution: null });
      expect((await lotsIn(q.id))[0]!.gtin).toBe(gtin);
    }
    expect(net.calls).toHaveLength(0);
  });

  it("refuses a wrong code and a book", async () => {
    const a = await ctx.account();
    const p = await newPantry(a);
    const wrong = code.slice(0, 12) + ((Number(code[12]) + 1) % 10);
    for (const gtin of [wrong, "9780000000002"]) {
      expect((await a.req("POST", `/pantries/${p.id}/lots`, { ingredientId: await idOf("riso"), quantityState: "present_unknown", gtin })).status).toBe(422);
    }
    expect(await lotsIn(p.id)).toEqual([]);
  });

  it("follows the food into a copy and an opened pack, and never covers another purchase", async () => {
    const a = await ctx.account();
    const p = await newPantry(a);
    const riso = await idOf("riso");
    await ctx.db.insert(s.offProducts).values({ gtin: code, outcome: "found", name: "Riso di prova", allergens: ["en:milk"], traces: ["en:soybeans"], checkedAt: new Date(clock) });
    const pack = { value: "500", unit: "g" };
    const added = (await a.req("POST", `/pantries/${p.id}/lots`, { ingredientId: riso, quantityState: "known", quantity: { value: "1000", unit: "g" }, packageQuantity: pack, gtin: code })).json as PantryDetail;
    const copy = await a.req("POST", `/pantries/${p.id}/copy`, {});
    expect(copy.status).toBe(201);
    expect((copy.json as PantryDetail).lots[0]!.declaredAllergens).toEqual(milk);

    const opened = await a.req("POST", `/pantries/${p.id}/lots/${added.lots[0]!.id}/open`, { expectedVersion: added.lots[0]!.version });
    expect(opened.status).toBeLessThan(300);
    expect(await lotsIn(p.id)).toMatchObject([{ gtin: code, declaredAllergens: milk }, { gtin: code, declaredAllergens: milk }]);

    // Bought without a code: a lot of its own.
    const buy = () => a.req("POST", `/pantries/${p.id}/inventory-events`, { operationId: crypto.randomUUID(), type: "purchase", adjustments: [{ ingredientId: riso, quantity: pack }] });
    const bought = await buy();
    expect(bought.status, JSON.stringify(bought.json)).toBeLessThan(300);
    expect((await lotsIn(p.id)).map((l) => l.gtin)).toEqual([code, code, null]);

    // A finished row used again starts from nothing.
    await ctx.db.delete(s.pantryLots).where(and(eq(s.pantryLots.pantryId, p.id), sql`gtin is null`));
    await ctx.db.update(s.pantryLots).set({ quantityState: "absent", quantity: null, unit: null, packageQuantity: null }).where(eq(s.pantryLots.pantryId, p.id));
    expect((await buy()).status).toBeLessThan(300);
    expect((await lotsIn(p.id)).filter((l) => l.quantityState === "known")).toMatchObject([{ gtin: null, declaredAllergens: null }]);
  });
});

describe("the operator's queue (§4)", () => {
  it("shows a food two people chose, without who nor their words, and makes it public", async () => {
    const [a, b, op] = [await ctx.account(), await ctx.account(), await ctx.operator()];
    const ingredientId = await idOf("spaghetti");
    const mine = async () => ((await op.req("GET", "/operator/catalog/barcode-proposals")).json as BarcodeProposals).items.filter((p) => p.code === code);
    const approve = (c: Client) => c.req("POST", "/operator/catalog/barcode-proposals/approve", { code, ingredientId });
    await remember(a, { code, ingredientId, name: "Nome segreto" });
    expect(await mine()).toEqual([]);
    expect((await approve(op)).status).toBe(404);
    await remember(b, { code, ingredientId });
    const [proposal] = await mine();
    expect(proposal).toEqual({ code, ingredient: { ingredientId, name: "spaghetti" }, userCount: 2, latestAt: expect.any(String), current: null, others: [] });
    expect((await a.req("GET", "/operator/catalog/barcode-proposals")).status).toBeGreaterThanOrEqual(401);
    expect((await approve(a)).status).toBeGreaterThanOrEqual(401);

    const twice = await Promise.all([approve(op), approve(op)]);
    expect(twice.map((r) => r.status)).toEqual([200, 200]);
    expect(await mine()).toEqual([]);
    const audits = await ctx.db.select().from(s.auditEvents).where(and(eq(s.auditEvents.action, "catalog.barcode.approve"), sql`${s.auditEvents.diff}->'after'->>'gtin' = ${code}`));
    expect(audits).toHaveLength(1);
    // Everybody gets the proposal, to confirm; nobody the name somebody typed.
    const third = await lookup(await ctx.account(), { code });
    expect(third).toMatchObject({ product: null, food: { proposal: { name: "spaghetti", reason: "reviewed" }, needsConfirmation: true } });
  });
});

it("shows the operator today's link and who disagrees, without naming private foods", async () => {
  const people = await Promise.all(Array.from({ length: 6 }, () => ctx.account()));
  const op = await ctx.operator();
  const [spaghetti, zucchero] = [await idOf("spaghetti"), await idOf("zucchero")];
  await ctx.db.insert(s.barcodeFoods).values({ scope: "public", gtin: code, isFood: true, ingredientId: await idOf("sale-fino") });
  const [own] = await ctx.db
    .insert(s.ingredients)
    .values({ key: "cibo-segreto", canonicalName: "cibo segreto", status: "pending", ownerPrincipalId: await principalOf(people[4]!) })
    .returning({ id: s.ingredients.id });
  const choices = [{ ingredientId: spaghetti }, { ingredientId: spaghetti }, { ingredientId: spaghetti }, { ingredientId: zucchero }, { ingredientId: own!.id }, { isFood: false }];
  for (const [i, choice] of choices.entries()) expect((await remember(people[i]!, { code, ...choice })).status).toBe(200);
  const { items } = (await op.req("GET", "/operator/catalog/barcode-proposals")).json as BarcodeProposals;
  const [proposal, ...rest] = items.filter((p) => p.code === code);
  expect(rest).toEqual([]);
  expect(proposal).toMatchObject({ ingredient: { ingredientId: spaghetti }, userCount: 3, current: { isFood: true, ingredient: { name: "sale fino" } } });
  expect(proposal!.others).toHaveLength(3);
  expect(proposal!.others).toEqual(
    expect.arrayContaining([
      { isFood: true, ingredient: { ingredientId: zucchero, name: "zucchero semolato" }, userCount: 1 },
      { isFood: true, ingredient: null, userCount: 1 },
      { isFood: false, ingredient: null, userCount: 1 },
    ]),
  );
  expect(JSON.stringify(items)).not.toContain("segreto");
});

it("writes no code in the log", async () => {
  const lines: string[] = [];
  const keep = (chunk: unknown) => (lines.push(String(chunk)), true);
  const spies = [vi.spyOn(process.stdout, "write").mockImplementation(keep), vi.spyOn(process.stderr, "write").mockImplementation(keep)];
  try {
    const a = await ctx.account();
    net.answers.set(code, OFF.found);
    await lookup(a, { code });
    await remember(a, { code, ingredientId: await idOf("passata-pomodoro") });
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
  expect(lines.join("")).toContain("off_lookup");
  expect(lines.join("")).not.toContain(code);
});

it("refuses a reviewed code with a wrong last digit", () => {
  const file = (gtin: string) => ({
    provider: "x",
    about: "test",
    reviewedAt: "2026-12-23",
    mappings: [{ gtin, ingredient: "spaghetti", status: "approved", name: "x", brand: null, packageLabel: "500 g", usable: { value: "500", unit: "g" }, note: "test" }],
  });
  const wrong = `${code.slice(0, -1)}${(Number(code.at(-1)) + 1) % 10}`;
  expect(ProviderMappingFile.safeParse(file(code)).success).toBe(true);
  expect(ProviderMappingFile.safeParse(file(wrong)).success).toBe(false);
});
