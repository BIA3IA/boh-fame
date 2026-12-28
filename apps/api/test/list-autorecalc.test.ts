import type { Meal, PantrySummary, RecipeDetail, ShoppingList, ShoppingListSummary } from "@boh/contracts";
import { DEMO_IDS, schema as s } from "@boh/db";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Client, createTestContext } from "./harness.ts";
import { calendarOf, input, put, recipe, row, shop } from "./week.ts";

/**
 * «Fai che le liste si ricalcolino da sole» (the owner's decision of 24/12/2026, docs/decisions.md):
 * an open list is computed again when it is read after something it is made from changed, and
 * what people did on it stays. Synthetic recipes only.
 */
let clock = new Date("2026-12-24T10:00:00Z");
let ctx: Awaited<ReturnType<typeof createTestContext>>;
beforeAll(async () => {
  ctx = await createTestContext({ now: () => clock, autoRecalc: true });
});
afterAll(async () => ctx?.dispose());

/** Reads a minute later: changes close together are taken together (`AUTO_GAP_MS`). */
async function read(c: Client, id: string): Promise<ShoppingList> {
  clock = new Date(clock.getTime() + 60_000);
  const res = await c.req("GET", `/shopping-lists/${id}`);
  expect(res.status, JSON.stringify(res.json)).toBe(200);
  return res.json as ShoppingList;
}
const req = (l: ShoppingList, name: string) => row(l, name)?.content?.required ?? null;
const ok = (res: { status: number; json: unknown }) => expect(res.status, JSON.stringify(res.json)).toBeLessThan(300);
const listRow = async (id: string) => (await ctx.db.select().from(s.shoppingLists).where(eq(s.shoppingLists.id, id)))[0]!;

async function weekList(c: Client, dishes: Array<[string, RecipeDetail, number]>) {
  const cal = await calendarOf(c, "me");
  const meals: Meal[] = [];
  for (const [day, r, people] of dishes) meals.push(await put(c, cal.id, day, "dinner", r, people));
  const days = dishes.map(([d]) => d).sort();
  const list = await shop(c, cal.id, { from: days[0], to: days.at(-1) });
  return { cal, meals, list };
}

describe("nothing changed: nothing is computed, nothing moves", () => {
  it("a new list read twice keeps its version and says nothing; the next day it is computed quietly", async () => {
    const c = await ctx.account();
    const r = await recipe(c, input("Ceci in umido", 2, "200 g di ceci"));
    const { list } = await weekList(c, [["2026-12-28", r, 2]]);
    const first = await read(c, list.id);
    expect(first.version).toBe(list.version);
    expect(first.autoChange ?? null).toBeNull();
    const stamp = ((await listRow(list.id)).autoRecalc as { stamp: string }).stamp;
    const quotes = async () => (await ctx.db.execute<{ n: number }>(sql`select count(*)::int as n from quotes`))[0]!.n;
    const before = await quotes();
    const second = await read(c, list.id);
    expect(second.version).toBe(list.version);
    expect(second.context.computedAt).toBe(first.context.computedAt);
    expect(((await listRow(list.id)).autoRecalc as { stamp: string }).stamp).toBe(stamp);
    expect(await quotes()).toBe(before);
    // The day is in the stamp: computed again, nothing to show, the version stays.
    clock = new Date(clock.getTime() + 24 * 3600_000);
    expect((await read(c, list.id)).version).toBe(list.version);
    expect(((await listRow(list.id)).autoRecalc as { stamp: string }).stamp).not.toBe(stamp);
  });

  it("in the middle of the shopping, a change that changes no row bumps nothing: ticked rows keep their version", async () => {
    const c = await ctx.account();
    const r = await recipe(c, input("Riso e lenticchie", 2, "200 g di riso\n100 g di carote"));
    const { list } = await weekList(c, [["2026-12-28", r, 2]]);
    const riso = row(list, "riso");
    ok(await c.req("PUT", `/shopping-lists/${list.id}/items/${riso.id}/check`, { checked: true }));
    const ticked = await read(c, list.id);
    const rowVersion = ticked.items.find((i) => i.id === riso.id)!.version;
    clock = new Date(clock.getTime() + 24 * 3600_000);
    const after = await read(c, list.id);
    expect(after.version).toBe(ticked.version);
    expect(after.items.find((i) => i.id === riso.id)!.version).toBe(rowVersion);
    expect(after.autoChange ?? null).toBeNull();
  });

  it("a department chosen by hand stays when the row changes", async () => {
    const c = await ctx.account();
    const r = await recipe(c, input("Riso al limone", 2, "200 g di riso"));
    const { list } = await weekList(c, [["2026-12-28", r, 2]]);
    const riso = row(list, "riso");
    const moved = riso.department === "surgelati" ? "dispensa" : "surgelati";
    ok(await c.req("PATCH", `/shopping-lists/${list.id}/items/${riso.id}`, { expectedVersion: riso.version, department: moved }));
    ok(await c.req("POST", `/recipes/${r.id}/versions`, { expectedVersion: r.version, recipe: input("Riso al limone", 2, "300 g di riso") }));
    const after = await read(c, list.id);
    expect(req(after, "riso")).toEqual({ value: "300", unit: "g" });
    expect(row(after, "riso").department).toBe(moved);
  });
});

describe("each cause of change brings the list up to date when read", () => {
  it("a new version of the recipe: its doses, at the same people", async () => {
    const c = await ctx.account();
    const r = await recipe(c, input("Lenticchie semplici", 2, "200 g di lenticchie"));
    const { list: made } = await weekList(c, [["2026-12-28", r, 4]]);
    expect(req(made, "lenticchie")).toEqual({ value: "400", unit: "g" });
    // A title written on the page is the person's: computing the list again never touches it.
    ok(await c.req("PATCH", `/shopping-lists/${made.id}`, { name: "Spesa di fine anno", expectedVersion: made.version }));
    const list = await read(c, made.id);
    ok(await c.req("POST", `/recipes/${r.id}/versions`, { expectedVersion: r.version, recipe: input("Lenticchie semplici", 2, "300 g di lenticchie") }));
    const after = await read(c, list.id);
    expect(req(after, "lenticchie")).toEqual({ value: "600", unit: "g" });
    expect(after.version).toBe(list.version + 1);
    expect(after.autoChange?.change).toMatchObject({ changed: 1, recipes: true });
    expect(after.selections[0]!.input.targetYield).toEqual(list.selections[0]!.input.targetYield);
    expect(after.name).toBe("Spesa di fine anno");
    const [summary] = (await c.req("GET", "/shopping-lists")).json.items as ShoppingListSummary[];
    expect(summary).toMatchObject({ name: "Spesa di fine anno", days: { from: "2026-12-28", to: "2026-12-28" } });
  });

  it("the yield written again in place (as the cleaning of #209 did)", async () => {
    const c = await ctx.account();
    const r = await recipe(c, input("Riso e piselli", 4, "400 g di riso"));
    const { list } = await weekList(c, [["2026-12-28", r, 2]]);
    expect(req(list, "riso")).toEqual({ value: "200", unit: "g" });
    await ctx.db.update(s.recipeVersions).set({ yieldRaw: "400", yieldKind: "unknown", yieldValue: null }).where(eq(s.recipeVersions.id, r.shownVersion.id));
    expect(req(await read(c, list.id), "riso")).toEqual({ value: "400", unit: "g" });
  });

  it("a line recognised again as another food (the 04:30 relink)", async () => {
    const c = await ctx.account();
    const r = await recipe(c, input("Pasta e ceci", 2, "200 g di ceci\n100 g di pasta"));
    const { list } = await weekList(c, [["2026-12-28", r, 2]]);
    const lenticchie = (await ctx.db.select({ id: s.ingredients.id }).from(s.ingredients).where(eq(s.ingredients.key, "lenticchie-secche")))[0];
    expect(lenticchie).toBeDefined();
    await ctx.db.update(s.recipeIngredients).set({ ingredientId: lenticchie!.id }).where(and(eq(s.recipeIngredients.recipeVersionId, r.shownVersion.id), eq(s.recipeIngredients.name, "ceci")));
    const after = await read(c, list.id);
    expect(after.items.some((i) => i.content?.ingredientId === lenticchie!.id && i.state === "needed")).toBe(true);
    const ch = after.autoChange!.change;
    expect(ch.added + ch.changed + ch.removed).toBeGreaterThanOrEqual(1);
  });

  it("a new price at the list's store", async () => {
    const c = await ctx.account();
    const r = await recipe(c, input("Spaghetti al pomodoro", 2, "200 g di spaghetti"));
    const made = await c.req("POST", "/shopping-lists", { recipes: [{ recipeVersionId: r.shownVersion.id }], salesContextId: DEMO_IDS.contextBeta });
    ok(made);
    const list = made.json as ShoppingList;
    const item = row(list, "spaghetti");
    const productId = item.content?.product?.productId;
    expect(productId, JSON.stringify(item.content)).toBeTruthy();
    const old = item.content!.product!.estimatedCostCents;
    const [obs] = await ctx.db.select().from(s.priceObservations).where(and(eq(s.priceObservations.productId, productId!), eq(s.priceObservations.contextId, DEMO_IDS.contextBeta))).limit(1);
    const { id: _id, createdAt: _c, ...rest } = obs!;
    // The seed dates its prices from the real clock, which may be ahead of the one of these tests.
    const newer = new Date(Math.max(clock.getTime() - 1000, obs!.observedAt.getTime() + 1000));
    await ctx.db.insert(s.priceObservations).values({ ...rest, priceCents: obs!.priceCents * 3, observedAt: newer, fetchedAt: clock });
    const after = await read(c, list.id);
    expect(row(after, "spaghetti").content!.product!.estimatedCostCents).toBeGreaterThan(old);
    expect(after.autoChange?.change.changed).toBeGreaterThanOrEqual(1);
  });

  it("the price of what is bought instead of the food, then the food itself on the shelf", async () => {
    const c = await ctx.account();
    const [context] = await ctx.db.select().from(s.salesContexts).where(eq(s.salesContexts.id, DEMO_IDS.contextBeta));
    const sold = { usableQuantity: "400", usableUnit: "g" as const, providerId: context!.providerId };
    const sell = async (key: string, name: string, priceCents: number) => {
      const [food] = await ctx.db.select({ id: s.ingredients.id }).from(s.ingredients).where(eq(s.ingredients.key, key));
      const [product] = await ctx.db.insert(s.products).values({ ...sold, name, packageLabel: "400 g", scope: "public" }).returning({ id: s.products.id });
      const productId = product!.id;
      await ctx.db.insert(s.productMatches).values({ productId, ingredientId: food!.id, scope: "public" });
      const price = (cents: number) =>
        ctx.db.insert(s.priceObservations).values({ ...sold, productId, contextId: DEMO_IDS.contextBeta, priceCents: cents, observedAt: new Date(clock.getTime() - 1000), observedAtPrecision: "instant", sourceType: "demo" });
      await price(priceCents);
      return { productId, price };
    };
    const burgers = await sell("hamburger", "Hamburger finti", 539);
    const r = await recipe(c, input("Polpette finte", 2, "400 g di macinato di manzo"));
    const made = await c.req("POST", "/shopping-lists", { recipes: [{ recipeVersionId: r.shownVersion.id }], salesContextId: DEMO_IDS.contextBeta });
    ok(made);
    const list = made.json as ShoppingList;
    const [bought] = (await read(c, list.id)).items;
    expect(bought!.content!.product).toMatchObject({ productId: burgers.productId, estimatedCostCents: 539, substitutes: [{ name: "hamburger di manzo" }] });
    clock = new Date(clock.getTime() + 60_000);
    await burgers.price(639);
    expect((await read(c, list.id)).items[0]!.content!.product).toMatchObject({ productId: burgers.productId, estimatedCostCents: 639 });
    const mince = await sell("macinato-manzo", "Macinato finto", 990);
    const after = (await read(c, list.id)).items[0]!;
    expect(after.content!.product).toMatchObject({ productId: mince.productId, estimatedCostCents: 990 });
    expect(after.content!.product).not.toHaveProperty("substitutes");
  });

  it("calendar: a meal added on its days, one taken away, people changed", async () => {
    const c = await ctx.account();
    const ceci = await recipe(c, input("Hummus", 2, "200 g di ceci"));
    const riso = await recipe(c, input("Riso in bianco", 2, "200 g di riso"));
    const zucca = await recipe(c, input("Vellutata di zucca", 2, "400 g di zucca"));
    const { cal, meals, list } = await weekList(c, [["2026-12-28", ceci, 2], ["2026-12-29", riso, 2]]);
    await put(c, cal.id, "2026-12-29", "lunch", zucca, 2);
    ok(await c.req("DELETE", `/meals/${meals[1]!.id}?expectedVersion=${meals[1]!.version}`));
    ok(await c.req("PATCH", `/meals/${meals[0]!.id}`, { expectedVersion: meals[0]!.version, servings: 4 }));
    const after = await read(c, list.id);
    expect(req(after, "zucca")).toEqual({ value: "400", unit: "g" });
    expect(row(after, "riso")).toBeUndefined();
    expect(req(after, "ceci")).toEqual({ value: "400", unit: "g" });
    expect(after.calendar?.changes ?? []).toEqual([]);
    expect(after.autoChange?.change).toMatchObject({ added: 1, removed: 1, changed: 1, recipes: true, names: { added: ["zucca"], removed: ["riso"], changed: ["ceci"], more: [] } });
  });

  it("calendar: a meal moved out of the list's days goes, one moved in comes", async () => {
    const c = await ctx.account();
    const ceci = await recipe(c, input("Ceci al forno", 2, "200 g di ceci"));
    const riso = await recipe(c, input("Riso giallo", 2, "200 g di riso"));
    const { cal, meals, list } = await weekList(c, [["2026-12-28", ceci, 2], ["2026-12-29", ceci, 2]]);
    const outside = await put(c, cal.id, "2027-01-05", "dinner", riso, 2);
    ok(await c.req("PATCH", `/meals/${meals[1]!.id}`, { expectedVersion: meals[1]!.version, date: "2027-01-06" }));
    ok(await c.req("PATCH", `/meals/${outside.id}`, { expectedVersion: outside.version, date: "2026-12-29" }));
    const after = await read(c, list.id);
    expect(req(after, "ceci")).toEqual({ value: "200", unit: "g" });
    expect(req(after, "riso")).toEqual({ value: "200", unit: "g" });
  });

  it("the pantry it counts", async () => {
    const c = await ctx.account();
    const pantry = (await c.req("POST", "/pantries", { name: "Casa" })).json as PantrySummary;
    const r = await recipe(c, input("Pasta corta", 2, "300 g di pasta"));
    const made = await c.req("POST", "/shopping-lists", { recipes: [{ recipeVersionId: r.shownVersion.id }], pantryId: pantry.id });
    ok(made);
    const list = made.json as ShoppingList;
    ok(await c.req("POST", `/pantries/${pantry.id}/lots`, { ingredientId: row(list, "pasta").content!.ingredientId, quantityState: "known", quantity: { value: "100", unit: "g" } }));
    const after = await read(c, list.id);
    expect(row(after, "pasta").content!.missing).toMatchObject({ value: "200", unit: "g" });
  });
});

describe("what people did stays", () => {
  it("ticks, a row by hand, a note, the name; a ticked row that needs more stays ticked with only the difference", async () => {
    const c = await ctx.account();
    const r = await recipe(c, input("Ceci e riso", 2, "200 g di ceci\n200 g di riso\n100 g di zucca"));
    const { cal, meals, list } = await weekList(c, [["2026-12-28", r, 2]]);
    const ceci = row(list, "ceci");
    const zucca = row(list, "zucca");
    ok(await c.req("PUT", `/shopping-lists/${list.id}/items/${ceci.id}/check`, { checked: true }));
    ok(await c.req("PATCH", `/shopping-lists/${list.id}/items/${row(list, "riso").id}`, { expectedVersion: row(list, "riso").version, note: "quello integrale" }));
    ok(await c.req("POST", `/shopping-lists/${list.id}/items`, { name: "Carta da forno" }));
    const named = await c.req("PATCH", `/shopping-lists/${list.id}`, { expectedVersion: (await read(c, list.id)).version, name: "Spesa di Natale" });
    ok(named);
    ok(await c.req("PUT", `/shopping-lists/${list.id}/items/${zucca.id}/check`, { checked: true }));
    ok(await c.req("PATCH", `/meals/${meals[0]!.id}`, { expectedVersion: meals[0]!.version, servings: 4 }));
    void cal;
    const after = await read(c, list.id);
    expect(after.name).toBe("Spesa di Natale");
    const ceciNow = after.items.find((i) => i.id === ceci.id)!;
    expect(ceciNow.checked).toBe(true);
    expect(ceciNow.topUp).toEqual({ value: "200", unit: "g" });
    expect(after.items.find((i) => i.id === zucca.id)!.checked).toBe(true);
    expect(row(after, "riso").note).toBe("quello integrale");
    expect(req(after, "riso")).toEqual({ value: "400", unit: "g" });
    expect(after.items.some((i) => i.name === "Carta da forno")).toBe(true);
    expect(after.autoChange?.change.more).toBe(2);
    // Rows keep their place: none of those already there moved.
    const before = list.items.map((i) => i.id);
    expect(after.items.map((i) => i.id).filter((id) => before.includes(id))).toEqual(before.filter((id) => after.items.some((i) => i.id === id)));
  });

  it("a ticked row whose meal goes is never taken away: «non più necessario»", async () => {
    const c = await ctx.account();
    const r = await recipe(c, input("Zuppa di farro", 2, "200 g di farro"));
    const { meals, list } = await weekList(c, [["2026-12-28", r, 2]]);
    const farro = row(list, "farro");
    ok(await c.req("PUT", `/shopping-lists/${list.id}/items/${farro.id}/check`, { checked: true }));
    ok(await c.req("DELETE", `/meals/${meals[0]!.id}?expectedVersion=${meals[0]!.version}`));
    const after = await read(c, list.id);
    const now = after.items.find((i) => i.id === farro.id)!;
    expect(now.checked).toBe(true);
    expect(now.state).toBe("not_needed");
  });
});

describe("lists that are not touched", () => {
  it("an archived list stays as it was", async () => {
    const c = await ctx.account();
    const r = await recipe(c, input("Orzo e piselli", 2, "200 g di orzo"));
    const { list } = await weekList(c, [["2026-12-28", r, 2]]);
    const archived = await c.req("PATCH", `/shopping-lists/${list.id}`, { expectedVersion: list.version, status: "archived" });
    ok(archived);
    ok(await c.req("POST", `/recipes/${r.id}/versions`, { expectedVersion: r.version, recipe: input("Orzo e piselli", 2, "500 g di orzo") }));
    const after = await read(c, list.id);
    expect(req(after, "orzo")).toEqual({ value: "200", unit: "g" });
    expect(after.version).toBe((archived.json as ShoppingList).version);
    expect((await listRow(list.id)).autoRecalc).toBeNull();
  });

  it("a list already put in the pantry stays as it was, even when its pantry and recipe change", async () => {
    const c = await ctx.account();
    const pantry = (await c.req("POST", "/pantries", { name: "Dispensa spesa fatta" })).json as PantrySummary;
    const r = await recipe(c, input("Farro e fagioli", 2, "200 g di farro\n100 g di fagioli"));
    const { list } = await weekList(c, [["2026-12-28", r, 2]]);
    ok(await c.req("POST", `/shopping-lists/${list.id}/purchases`, { operationId: crypto.randomUUID(), pantryId: pantry.id, lines: [{ itemId: row(list, "farro").id, quantity: { value: "200", unit: "g" } }] }));
    const bought = await read(c, list.id);
    ok(await c.req("POST", `/recipes/${r.id}/versions`, { expectedVersion: r.version, recipe: input("Farro e fagioli", 2, "500 g di farro\n100 g di fagioli") }));
    const after = await read(c, list.id);
    expect(req(after, "farro")).toEqual({ value: "200", unit: "g" });
    expect(after.version).toBe(bought.version);
  });

  it("a computation that fails keeps the list and its time, and is not tried again until something changes", async () => {
    const c = await ctx.account();
    const r = await recipe(c, input("Polenta", 2, "200 g di farina di mais"));
    const { list } = await weekList(c, [["2026-12-28", r, 2]]);
    const first = await read(c, list.id);
    // A pantry of somebody else: the computation can't be done.
    const other = await ctx.account();
    const theirs = (await other.req("POST", "/pantries", { name: "Non mia" })).json as PantrySummary;
    await ctx.db.update(s.shoppingLists).set({ pantryId: theirs.id }).where(eq(s.shoppingLists.id, list.id));
    const after = await read(c, list.id);
    expect(after.context.computedAt).toBe(first.context.computedAt);
    expect(after.items.map((i) => i.content?.required)).toEqual(first.items.map((i) => i.content?.required));
    const state = (await listRow(list.id)).autoRecalc as { failed?: boolean; stamp: string };
    expect(state.failed).toBe(true);
    await read(c, list.id);
    expect(((await listRow(list.id)).autoRecalc as { stamp: string }).stamp).toBe(state.stamp);
  });
});

describe("at the same time", () => {
  it("two readers and a tick during the computation: one computation, no tick lost", async () => {
    const c = await ctx.account();
    const r = await recipe(c, input("Minestrone", 2, "200 g di zucca\n100 g di riso\n100 g di ceci"));
    const { meals, list } = await weekList(c, [["2026-12-28", r, 2]]);
    ok(await c.req("PATCH", `/meals/${meals[0]!.id}`, { expectedVersion: meals[0]!.version, servings: 4 }));
    clock = new Date(clock.getTime() + 60_000);
    const ticks = list.items.map((i) => c.req("PUT", `/shopping-lists/${list.id}/items/${i.id}/check`, { checked: true }));
    const reads = [c.req("GET", `/shopping-lists/${list.id}`), c.req("GET", `/shopping-lists/${list.id}`)];
    const done = await Promise.all([...ticks, ...reads]);
    for (const res of done) ok(res);
    const after = await read(c, list.id);
    expect(after.version).toBe(list.version + 1);
    for (const i of list.items) expect(after.items.find((x) => x.id === i.id)!.checked).toBe(true);
  });
});
