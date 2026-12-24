import type { InventoryEventResult, ManualPriceResult, PantryDetail, ProductWithPrice, Quote, RecipeDetail, RecipeList, SalesContext } from "@boh/contracts";
import { DEMO_IDS } from "@boh/db";
import { parseIngredientsText } from "@boh/domain";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client, createTestContext } from "./harness.ts";

let ctx: Awaited<ReturnType<typeof createTestContext>>;
beforeAll(async () => {
  ctx = await createTestContext({ catalog: true });
});
afterAll(async () => {
  await ctx.dispose();
});

const today = new Date().toISOString().slice(0, 10);

async function ingredientId(c: Client, name: string): Promise<string> {
  const res = await c.req("GET", `/ingredients/suggest?q=${encodeURIComponent(name)}`);
  const hit = (res.json.items as Array<{ id: string; name: string }>).find((i) => i.name === name);
  if (!hit) throw new Error(`ingrediente ${name} non trovato`);
  return hit.id;
}

async function recipeBySlugTitle(c: Client, q: string): Promise<RecipeDetail> {
  const list = (await c.req("GET", `/recipes?q=${encodeURIComponent(q)}`)).json as RecipeList;
  return (await c.req("GET", `/recipes/${list.items[0]!.id}`)).json as RecipeDetail;
}

async function newPantry(c: Client, name = "Casa"): Promise<PantryDetail> {
  const created = await c.req("POST", "/pantries", { name });
  return (await c.req("GET", `/pantries/${created.json.id}`)).json as PantryDetail;
}

describe("pantry lots (spec §10, §20.2)", () => {
  it("adds known and unknown lots, edits with versions, accepts a repeated desired state, deletes", async () => {
    const a = new Client(ctx.app);
    await ctx.account(a);
    const pantry = await newPantry(a);
    const pasta = await ingredientId(a, "spaghetti");
    const sale = await ingredientId(a, "sale fino");

    const known = await a.req("POST", `/pantries/${pantry.id}/lots`, { ingredientId: pasta, quantityState: "known", quantity: { value: "500", unit: "g" } });
    expect(known.status).toBe(201);
    const unknown = await a.req("POST", `/pantries/${pantry.id}/lots`, { ingredientId: sale, quantityState: "present_unknown" });
    const detail = unknown.json as PantryDetail;
    expect(detail.lots.map((l) => [l.ingredient.name, l.quantityState, l.quantity])).toEqual([
      ["sale fino", "present_unknown", null],
      ["spaghetti", "known", { value: "500", unit: "g" }],
    ]);
    expect(detail.version).toBe(pantry.version + 2);

    // A number for an unknown quantity, or a known state without a number, is refused.
    expect((await a.req("POST", `/pantries/${pantry.id}/lots`, { ingredientId: sale, quantityState: "present_unknown", quantity: { value: "1", unit: "g" } })).status).toBe(422);
    expect((await a.req("POST", `/pantries/${pantry.id}/lots`, { ingredientId: sale, quantityState: "known" })).status).toBe(422);

    const lot = detail.lots.find((l) => l.ingredient.name === "spaghetti")!;
    const patch = { expectedVersion: lot.version, quantityState: "known", quantity: { value: "300", unit: "g" } };
    const edited = await a.req("PATCH", `/pantries/${pantry.id}/lots/${lot.id}`, patch);
    expect(edited.status).toBe(200);
    // Same desired state again with the old version: success, not a conflict (spec §21.4).
    expect((await a.req("PATCH", `/pantries/${pantry.id}/lots/${lot.id}`, patch)).status).toBe(200);
    const stale = await a.req("PATCH", `/pantries/${pantry.id}/lots/${lot.id}`, { ...patch, quantity: { value: "100", unit: "g" } });
    expect(stale.status).toBe(409);
    expect(stale.json.error.currentVersion).toBe(lot.version + 1);

    expect((await a.req("DELETE", `/pantries/${pantry.id}/lots/${lot.id}?expectedVersion=0`)).status).toBe(409);
    expect((await a.req("DELETE", `/pantries/${pantry.id}/lots/${lot.id}`)).status).toBe(204);

    // AC-49: another principal learns nothing from the ids.
    const b = new Client(ctx.app);
    await ctx.account(b);
    expect((await b.req("GET", `/pantries/${pantry.id}`)).status).toBe(404);
    expect((await b.req("POST", `/pantries/${pantry.id}/lots`, { ingredientId: sale, quantityState: "present_unknown" })).status).toBe(404);
    const other = (await a.req("GET", `/pantries/${pantry.id}`)).json as PantryDetail;
    expect((await b.req("PATCH", `/pantries/${pantry.id}/lots/${other.lots[0]!.id}`, { expectedVersion: 0, quantityState: "absent" })).status).toBe(404);
  });

  it("AC-34: the same operation id is applied once, even when retried; quantities never go negative", async () => {
    const a = new Client(ctx.app);
    await ctx.account(a);
    const pantry = await newPantry(a);
    const burro = await ingredientId(a, "burro");
    const op = { operationId: "op-acquisto-0001", type: "purchase", adjustments: [{ ingredientId: burro, quantity: { value: "250", unit: "g" } }] };
    const first = await a.req("POST", `/pantries/${pantry.id}/inventory-events`, op);
    expect(first.status).toBe(201);
    const retry = await a.req("POST", `/pantries/${pantry.id}/inventory-events`, op);
    expect(retry.status).toBe(200);
    expect((retry.json as InventoryEventResult).replayed).toBe(true);
    const lots = (retry.json as InventoryEventResult).pantry.lots;
    expect(lots).toHaveLength(1);
    expect(lots[0]!.quantity).toEqual({ value: "250", unit: "g" });

    // Concurrent retries of one consumption: still a single effect.
    const consume = { operationId: "op-consumo-0001", type: "consumption", adjustments: [{ ingredientId: burro, quantity: { value: "0.4", unit: "kg" } }] };
    const results = await Promise.all([1, 2, 3].map(() => a.req("POST", `/pantries/${pantry.id}/inventory-events`, consume)));
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    const after = (await a.req("GET", `/pantries/${pantry.id}`)).json as PantryDetail;
    expect(after.lots[0]!.quantityState).toBe("absent");
    expect((results.find((r) => r.status === 201)!.json as InventoryEventResult).notSubtracted).toEqual([
      { ingredientId: burro, quantity: { value: "150", unit: "g" } },
    ]);

    const changed = await a.req("POST", `/pantries/${pantry.id}/inventory-events`, { ...op, adjustments: [{ ingredientId: burro, quantity: { value: "1", unit: "g" } }] });
    expect(changed.status).toBe(409);
    expect(changed.json.error.code).toBe("IDEMPOTENCY_CONFLICT");
  });
});

describe("stores and manual prices (spec §11, FR-16)", () => {
  it("AC-27: a manual price of a new product creates private product, context and observation; B sees none of it", async () => {
    const a = new Client(ctx.app);
    await ctx.account(a);
    const pasta = await ingredientId(a, "pasta corta");
    const res = await a.req("POST", "/price-observations/manual", {
      newContext: { storeName: "Alimentari sotto casa", city: "Milano", postalCode: "20121" },
      newProduct: { ingredientId: pasta, name: "Fusilli", brand: "Pastificio di prova", packageQuantity: { value: "500", unit: "g" } },
      priceCents: 135,
      observedOn: today,
    });
    expect(res.status).toBe(201);
    const out = res.json as ManualPriceResult;
    expect(out.context.scope).toBe("private");
    expect(out.context.dataMode).toBe("manual");
    expect(out.context.coverage).toEqual({ pricedProducts: 1, lastObservedAt: expect.any(String) });
    expect(out.product.scope).toBe("private");
    expect(out.product.observation!.sourceType).toBe("manual");
    expect(out.product.observation!.observedAtPrecision).toBe("date");

    const mine = (await a.req("GET", "/sales-contexts")).json.items as SalesContext[];
    expect(mine.some((x) => x.id === out.context.id)).toBe(true);

    const b = new Client(ctx.app);
    await ctx.account(b);
    const theirs = (await b.req("GET", "/sales-contexts")).json.items as SalesContext[];
    expect(theirs.some((x) => x.id === out.context.id)).toBe(false);
    expect((await b.req("GET", `/sales-contexts/${out.context.id}`)).status).toBe(404);
    expect((await b.req("GET", `/products?contextId=${out.context.id}`)).status).toBe(404);
    // Even in a public store, A's private product and price stay A's.
    const inDemo = await a.req("POST", "/price-observations/manual", { contextId: DEMO_IDS.contextAlfa, productId: out.product.id, priceCents: 99, observedOn: today });
    expect(inDemo.status).toBe(201);
    const bProducts = (await b.req("GET", `/products?contextId=${DEMO_IDS.contextAlfa}&q=Fusilli`)).json.items as ProductWithPrice[];
    expect(bProducts).toEqual([]);
    expect((await b.req("POST", "/price-observations/manual", { contextId: DEMO_IDS.contextAlfa, productId: out.product.id, priceCents: 1, observedOn: today })).status).toBe(404);
  });

  it("refuses future dates, negative prices and empty packages", async () => {
    const a = new Client(ctx.app);
    await ctx.account(a);
    const pasta = await ingredientId(a, "pasta corta");
    const base = { contextId: DEMO_IDS.contextAlfa, newProduct: { ingredientId: pasta, name: "Prova", packageQuantity: { value: "500", unit: "g" } } };
    expect((await a.req("POST", "/price-observations/manual", { ...base, priceCents: 100, observedOn: "2099-01-01" })).status).toBe(422);
    expect((await a.req("POST", "/price-observations/manual", { ...base, priceCents: -1, observedOn: today })).status).toBe(422);
    expect(
      (await a.req("POST", "/price-observations/manual", { ...base, newProduct: { ...base.newProduct, packageQuantity: { value: "0", unit: "g" } }, priceCents: 1, observedOn: today })).status,
    ).toBe(422);
  });

  it("lists demo products with their price in a context, with coverage on the context", async () => {
    const c = new Client(ctx.app);
    const contexts = (await c.req("GET", "/sales-contexts")).json.items as SalesContext[];
    const alfa = contexts.find((x) => x.id === DEMO_IDS.contextAlfa)!;
    expect(alfa.coverage!.pricedProducts).toBeGreaterThan(30);
    const spaghetti = await ingredientId(c, "spaghetti");
    const items = (await c.req("GET", `/products?contextId=${DEMO_IDS.contextAlfa}&ingredientId=${spaghetti}`)).json.items as ProductWithPrice[];
    expect(items.map((p) => [p.usable.value, p.observation?.price.amountCents])).toEqual([
      ["500", 119],
      ["1000", 205],
    ]);
  });
});

describe("quotes (spec §12, §20.6)", () => {
  async function carbonara(c: Client) {
    return recipeBySlugTitle(c, "carbonara");
  }

  it("prices the carbonara in a demo store: partial for q.b., complete once confirmed; immutable and private", async () => {
    const a = new Client(ctx.app);
    await ctx.account(a);
    const r = await carbonara(a);
    const body = { recipes: [{ recipeVersionId: r.shownVersion.id }], salesContextId: DEMO_IDS.contextAlfa };
    const res = await a.req("POST", "/quotes", body);
    expect(res.status).toBe(201);
    const q = res.json as Quote;
    expect(q.dataMode).toBe("demo");
    expect(q.engineVersion).toBe("6");
    // What one would buy for them is told, next to its price, and is in no total.
    const open = q.requirements.filter((r) => r.status === "to_confirm").map((r) => r.requirementId);
    expect(q.possibleLines!.length).toBeGreaterThan(0);
    for (const l of q.possibleLines!) expect(l.requirementIds.every((id) => open.includes(id))).toBe(true);
    // pepe e sale q.b. stay unresolved: never zero (AC-15).
    expect(q.costs.fullPurchase.totalCents).toBeNull();
    expect(q.costs.fullPurchase.knownSubtotalCents).toBe(119 + 329 + 259 + 399);
    expect(q.costs.fullPurchase.coverage).toBe("partial");
    expect(q.costs.fullPurchase.coveredGroups).toBe(5);
    expect(q.costs.fullPurchase.totalGroups).toBe(7);
    // Four yolks and one egg share one box of six.
    const eggs = q.purchaseLines.filter((l) => l.metric === "full_purchase" && l.productName === "Uova fresche medie");
    expect(eggs).toHaveLength(1);
    expect(eggs[0]!.packages).toBe(1);
    expect(eggs[0]!.requirementIds).toHaveLength(2);

    const confirmations = q.requirements
      .filter((x) => x.status === "to_confirm")
      .map((x) => ({ requirementId: x.requirementId, kind: "sufficient", requiredQuantity: x.required, scale: x.scale }));
    const done = (await a.req("POST", "/quotes", { ...body, sufficiencyConfirmations: confirmations, budget: { amountCents: 1500 } })).json as Quote;
    expect(done.costs.fullPurchase.totalCents).toBeNull();
    expect(done.costs.missingPurchase.totalCents).toBe(1106);
    expect(done.budget).toMatchObject({ status: "within", evaluationMode: "demo", totalBudgetCents: 1500 });

    const again = await a.req("GET", `/quotes/${q.quoteId}`);
    expect(again.json).toEqual(q);
    const b = new Client(ctx.app);
    await ctx.account(b);
    expect((await b.req("GET", `/quotes/${q.quoteId}`)).status).toBe(404);
  });

  it("AC-24: the same product in two contexts never shares a price; changing context recomputes", async () => {
    const a = new Client(ctx.app);
    await ctx.account(a);
    const r = await carbonara(a);
    const quote = async (salesContextId: string, loyaltyEligibility = false) =>
      (await a.req("POST", "/quotes", { recipes: [{ recipeVersionId: r.shownVersion.id }], salesContextId, loyaltyEligibility })).json as Quote;
    const alfa = await quote(DEMO_IDS.contextAlfa);
    const beta = await quote(DEMO_IDS.contextBeta);
    const price = (q: Quote, name: string) => q.purchaseLines.find((l) => l.metric === "full_purchase" && l.productName.startsWith(name))!;
    expect(price(alfa, "Spaghetti").appliedPriceCents).toBe(119);
    expect(price(beta, "Spaghetti").appliedPriceCents).toBe(109);
    expect(price(alfa, "Spaghetti").observationId).not.toBe(price(beta, "Spaghetti").observationId);
    expect(beta.context.salesContextId).toBe(DEMO_IDS.contextBeta);
    // Beta: loyalty promo only with the card (AC-25); the sold-out 300 g guanciale is never chosen.
    expect(price(beta, "Spaghetti").promotion!.status).toBe("not_eligible");
    // For an account the card is the one it said it has, not what the request asks.
    expect(price(await quote(DEMO_IDS.contextBeta, true), "Spaghetti").appliedPriceCents).toBe(109);
    expect((await a.req("PUT", `/sales-contexts/${DEMO_IDS.contextBeta}/loyalty-card`, { has: true })).status).toBe(200);
    const card = await quote(DEMO_IDS.contextBeta);
    expect(price(card, "Spaghetti").appliedPriceCents).toBe(87);
    expect(price(beta, "Guanciale").packageLabel).toBe("150 g");
  });

  it("scales, uses the pantry and binds confirmations to the need (AC-12)", async () => {
    const a = new Client(ctx.app);
    await ctx.account(a);
    const r = await carbonara(a);
    const pantry = await newPantry(a, "Casa");
    const spaghetti = await ingredientId(a, "spaghetti");
    const guanciale = await ingredientId(a, "guanciale");
    await a.req("POST", `/pantries/${pantry.id}/lots`, { ingredientId: spaghetti, quantityState: "known", quantity: { value: "200", unit: "g" } });
    const p = (await a.req("POST", `/pantries/${pantry.id}/lots`, { ingredientId: guanciale, quantityState: "present_unknown" })).json as PantryDetail;
    const body = (people: string, confirmations: unknown[] = []) => ({
      recipes: [{ recipeVersionId: r.shownVersion.id, targetYield: { kind: "servings", value: people } }],
      salesContextId: DEMO_IDS.contextAlfa,
      pantryId: pantry.id,
      expectedPantryVersion: p.version,
      sufficiencyConfirmations: confirmations,
    });
    const two = (await a.req("POST", "/quotes", body("2"))).json as Quote;
    const sp = two.requirements.find((x) => x.ingredient?.name === "spaghetti")!;
    expect(sp.required).toBe("180");
    expect(sp.status).toBe("available");
    const gu = two.requirements.find((x) => x.ingredient?.name === "guanciale")!;
    expect(gu.status).toBe("to_confirm");
    expect(two.unresolvedRequirements).toContainEqual({ requirementId: gu.requirementId, metric: "missing_purchase", reason: "pantry_quantity_unknown" });

    const confirm = { requirementId: gu.requirementId, kind: "sufficient", requiredQuantity: gu.required, scale: gu.scale };
    const confirmed = (await a.req("POST", "/quotes", body("2", [confirm]))).json as Quote;
    expect(confirmed.requirements.find((x) => x.requirementId === gu.requirementId)!.status).toBe("available");
    const grown = (await a.req("POST", "/quotes", body("4", [confirm]))).json as Quote;
    expect(grown.requirements.find((x) => x.requirementId === gu.requirementId)).toMatchObject({ status: "to_confirm", confirmation: { valid: false } });
    expect(grown.requirements.find((x) => x.ingredient?.name === "spaghetti")).toMatchObject({ required: "360", allocated: "200", missing: "160", status: "partial" });

    expect((await a.req("POST", "/quotes", { ...body("2"), expectedPantryVersion: 0 })).status).toBe(409);
    expect((await a.req("POST", "/quotes", { ...body("2"), recipes: [{ recipeVersionId: r.shownVersion.id, targetYield: { kind: "pieces", value: "3" } }] })).status).toBe(422);
  });

  it("AC-17 / fixture C through the API: two own recipes share one package and the pantry once", async () => {
    const a = new Client(ctx.app);
    await ctx.account(a);
    const mk = async (title: string) =>
      (
        await a.req("POST", "/recipes", {
          title,
          description: null,
          yield: { raw: "2 persone", kind: "servings", value: "2" },
          times: { prepMinutes: null, cookMinutes: null, restMinutes: null, activeMinutes: null, totalMinutes: null, totalIsDerived: false },
          difficulty: "easy",
          categories: [],
          occasions: [],
          attributes: [],
          ingredients: parseIngredientsText("200 g di pasta corta"),
          steps: [],
        })
      ).json as RecipeDetail;
    const r1 = await mk("Pasta uno");
    const r2 = await mk("Pasta due");
    const pasta = await ingredientId(a, "pasta corta");
    const priced = (
      await a.req("POST", "/price-observations/manual", {
        newContext: { storeName: "Negozio di prova" },
        newProduct: { ingredientId: pasta, name: "Pasta corta", packageQuantity: { value: "500", unit: "g" } },
        priceCents: 120,
        observedOn: today,
      })
    ).json as ManualPriceResult;
    const pantry = await newPantry(a);
    await a.req("POST", `/pantries/${pantry.id}/lots`, { ingredientId: pasta, quantityState: "known", quantity: { value: "50", unit: "g" } });
    const q = (
      await a.req("POST", "/quotes", {
        recipes: [{ recipeVersionId: r1.shownVersion.id }, { recipeVersionId: r2.shownVersion.id }],
        salesContextId: priced.context.id,
        pantryId: pantry.id,
        budget: { amountCents: 200 },
      })
    ).json as Quote;
    expect(q.dataMode).toBe("manual");
    const req = q.requirements[0]!;
    expect([req.required, req.allocated, req.missing]).toEqual(["400", "50", "350"]);
    expect(q.costs.missingPurchase.totalCents).toBe(120);
    expect(q.costs.missingPurchase.quality).toBe("manual");
    expect(q.costs.missingPurchase.freshness).toBe("fresh");
    expect(q.purchaseLines.find((l) => l.metric === "missing_purchase")!.leftover).toEqual({ value: "150", unit: "g" });
    expect(q.budget!.status).toBe("within");
  });

  it("AC-52: a store without prices still answers 200-class with an empty coverage, never 500", async () => {
    const a = new Client(ctx.app);
    await ctx.account(a);
    const r = await carbonara(a);
    const store = (await a.req("POST", "/sales-contexts/manual", { storeName: "Senza prezzi" })).json as SalesContext;
    const res = await a.req("POST", "/quotes", { recipes: [{ recipeVersionId: r.shownVersion.id }], salesContextId: store.id, budget: { amountCents: 1000 } });
    expect(res.status).toBe(201);
    const q = res.json as Quote;
    expect(q.costs.fullPurchase).toMatchObject({ totalCents: null, knownSubtotalCents: 0, coverage: "none" });
    expect(q.budget!.status).toBe("unknown");
    // Demo products never become candidates outside a demo context (AC-53).
    expect(q.unresolvedRequirements.filter((u) => u.metric === "full_purchase").every((u) => u.reason !== "missing_price" && u.reason !== "not_in_store")).toBe(true);
  });
});

describe("demo data never leaks into real results (AC-53)", () => {
  let prod: Awaited<ReturnType<typeof createTestContext>>;
  beforeAll(async () => {
    prod = await createTestContext({ demoMode: false, catalog: true });
  });
  afterAll(async () => {
    await prod.dispose();
  });

  it("refuses demo contexts and demo products when DEMO_MODE is false", async () => {
    const a = await prod.account();
    const r = await recipeBySlugTitle(a, "carbonara");
    expect((await a.req("POST", "/quotes", { recipes: [{ recipeVersionId: r.shownVersion.id }], salesContextId: DEMO_IDS.contextAlfa })).status).toBe(404);
    expect((await a.req("GET", `/products?contextId=${DEMO_IDS.contextAlfa}`)).status).toBe(404);
    const store = (await a.req("POST", "/sales-contexts/manual", { storeName: "Vero" })).json as SalesContext;
    expect((await a.req("GET", `/products?contextId=${store.id}&q=Spaghetti`)).json.items).toEqual([]);
    const q = (await a.req("POST", "/quotes", { recipes: [{ recipeVersionId: r.shownVersion.id }], salesContextId: store.id })).json as Quote;
    expect(q.dataMode).toBe("manual");
    expect(q.purchaseLines).toEqual([]);
  });
});
