import type { PantrySummary, RecipeDetail, ShoppingItem, ShoppingList, TodayRecommendations, WheelFillResponse } from "@boh/contracts";
import { DEMO_IDS, schema as s } from "@boh/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client, createTestContext } from "./harness.ts";
import { houseOf, input, recipe } from "./week.ts";

/**
 * Step 7 of docs/algoritmi/frigo.md §10: the pantry's food close to its date pushes the ideas
 * (§8.1), and what the pantry may have is asked in the list, one tap (§8.2; spesa.md §4.3).
 */

let ctx: Awaited<ReturnType<typeof createTestContext>>;
const NOW = new Date("2026-12-22T10:00:00Z");
beforeAll(async () => {
  // No sample recipes: the draws of the day have only the ones made here to pick from.
  ctx = await createTestContext({ now: () => NOW });
});
afterAll(async () => {
  await ctx.dispose();
});

const NOBODY = "00000000-0000-4000-8000-000000000001";
async function ingredientId(c: Client, name: string): Promise<string> {
  const res = await c.req("GET", `/ingredients/suggest?q=${encodeURIComponent(name)}`);
  const hit = (res.json.items as Array<{ id: string; name: string }>).find((i) => i.name === name);
  if (!hit) throw new Error(`ingrediente ${name} non trovato`);
  return hit.id;
}
const pantryOf = async (c: Client, path = "/pantries") => (await c.req("POST", path, { name: "Casa" })).json as PantrySummary;
async function addLot(c: Client, pantryId: string, name: string, quantity: { value: string; unit: string } | null, more: Record<string, unknown> = {}) {
  const id = await ingredientId(c, name);
  const res = await c.req("POST", `/pantries/${pantryId}/lots`, { ingredientId: id, quantityState: quantity ? "known" : "present_unknown", quantity, ...more });
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  return id;
}
async function listOf(c: Client, r: RecipeDetail, pantryId: string | null, more: Record<string, unknown> = {}): Promise<ShoppingList> {
  const res = await c.req("POST", "/shopping-lists", { recipes: [{ recipeVersionId: r.shownVersion.id }], pantryId, ...more });
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  return res.json as ShoppingList;
}
const read = async (c: Client, id: string) => (await c.req("GET", `/shopping-lists/${id}`)).json as ShoppingList;
const rowOf = (l: ShoppingList, name: string): ShoppingItem => {
  const row = l.items.find((i) => i.content?.name === name);
  if (!row) throw new Error(`riga ${name} non trovata in ${l.items.map((i) => i.name).join(", ")}`);
  return row;
};
const answer = (c: Client, list: ShoppingList, item: ShoppingItem, pantryAnswer: string) => c.req("PATCH", `/shopping-lists/${list.id}/items/${item.id}`, { pantryAnswer, expectedVersion: item.version });

describe("«Da usare presto» in the ideas (frigo.md §8.1)", () => {
  const today = (c: Client, q = "") => c.req("GET", `/recommendations/today?limit=12${q}`);
  const reasons = (t: TodayRecommendations) => t.picks.map((p) => p.reason).filter((r) => r?.kind === "expiry");

  it("the recipes that use it say so, only for who asks with that pantry; past its date it is never proposed", async () => {
    const a = await ctx.account();
    const p = await pantryOf(a);
    await addLot(a, p.id, "guanciale", { value: "200", unit: "g" }, { expiresOn: "2026-12-23" });
    await recipe(a, input("Spaghetti col guanciale", 2, "200 g di spaghetti\n150 g di guanciale"));
    const res = await today(a, `&pantryId=${p.id}`);
    expect(res.status).toBe(200);
    const said = reasons(res.json as TodayRecommendations);
    expect(said.length).toBeGreaterThan(0);
    expect(said[0]!.text).toMatch(/guanciale.*domani/);
    expect(reasons((await today(a)).json as TodayRecommendations)).toEqual([]);

    await ctx.db.update(s.pantryLots).set({ expiresOn: "2026-12-21" }).where(eq(s.pantryLots.pantryId, p.id));
    expect(reasons((await today(a, `&pantryId=${p.id}`)).json as TodayRecommendations)).toEqual([]);
  });

  it("allergies come first: a dish with milk doesn't come out to finish the milk", async () => {
    const a = await ctx.account();
    const p = await pantryOf(a);
    await addLot(a, p.id, "pecorino romano", { value: "200", unit: "g" }, { expiresOn: "2026-12-22" });
    await recipe(a, input("Spaghetti al pecorino", 2, "200 g di spaghetti\n100 g di pecorino romano"));
    await recipe(a, input("Riso in bianco", 2, "200 g di riso"));
    expect(reasons((await today(a, `&pantryId=${p.id}`)).json as TodayRecommendations).length).toBeGreaterThan(0);
    await a.req("PUT", "/me/dietary", { allergens: ["latte"] });
    const t = (await today(a, `&pantryId=${p.id}`)).json as TodayRecommendations;
    expect(reasons(t)).toEqual([]);
    expect(t.picks.map((x) => x.recipe.title)).toEqual(["Riso in bianco"]);
    for (const x of t.picks) expect(x.recipe.dietary?.status).toBe("compatible");
  });

  it("the wheel says it for today; another person's pantry is a 404, for both, and a guest needs an account", async () => {
    const a = await ctx.account();
    const b = await ctx.account();
    const p = await pantryOf(a);
    await addLot(a, p.id, "guanciale", { value: "200", unit: "g" }, { expiresOn: "2026-12-23" });
    await recipe(a, input("Spaghetti col guanciale", 2, "200 g di spaghetti\n150 g di guanciale"));
    const fill = (c: Client, pantryId: string) => c.req("POST", "/wheel-fill", { count: 12, seed: "x", pantryId });
    const res = await fill(a, p.id);
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    const said = (res.json as WheelFillResponse).items.filter((i) => i.onlyToday);
    expect(said.length).toBeGreaterThan(0);
    expect(said[0]!.reason).toMatch(/guanciale/);

    expect((await fill(b, p.id)).status).toBe(404);
    expect((await today(b, `&pantryId=${p.id}`)).status).toBe(404);
    expect((await today(b, `&pantryId=${NOBODY}`)).status).toBe(404);
    expect((await today(b, "&pantryId=non-un-id")).status).toBe(404);
    const guest = new Client(ctx.app);
    await guest.guest();
    expect([401, 403]).toContain((await today(guest, `&pantryId=${p.id}`)).status);
    expect([401, 403]).toContain((await fill(guest, p.id)).status);
  });
});

describe("What the pantry may have, asked in the list (spesa.md §4.3)", () => {
  it("not counted and not bought until someone says; one tap each way, and the pantry stays as it is", async () => {
    const a = await ctx.account();
    const p = await pantryOf(a);
    await addLot(a, p.id, "spaghetti", null);
    const r = await recipe(a, input("Spaghetti in bianco", 2, "200 g di spaghetti\n50 g di pecorino romano"));
    const list = await listOf(a, r, p.id, { salesContextId: DEMO_IDS.contextAlfa });
    const row = rowOf(list, "spaghetti");
    expect(row.state).toBe("needed");
    expect(row.content).toMatchObject({ product: null, uncertainty: "pantry_quantity_unknown", pantryCheck: { reason: "unknown_quantity", ifBought: { missing: { value: "200", unit: "g" } } } });
    expect(list.totals.complete).toBe(false);
    const lots = () => ctx.db.select().from(s.pantryLots).where(eq(s.pantryLots.pantryId, p.id));
    const before = await lots();

    const have = await answer(a, list, row, "have");
    expect(have.status, JSON.stringify(have.json)).toBe(200);
    expect(have.json).toMatchObject({ state: "not_needed", content: { product: null, pantryCheck: { answer: "have" } } });
    expect((await read(a, list.id)).totals).toMatchObject({ complete: true, knownCents: list.totals.knownCents });

    const buy = await answer(a, list, have.json as ShoppingItem, "buy");
    expect(buy.json).toMatchObject({ state: "needed", content: { uncertainty: null, missing: { value: "200", unit: "g" }, product: { packages: 1 }, pantryCheck: { answer: "buy" } } });
    expect((await read(a, list.id)).totals.knownCents).toBeGreaterThan(list.totals.knownCents!);
    expect(await lots()).toEqual(before);
  });

  it("the same answer twice is one; a stale version, a row without a question, one in the cart and a stranger are refused", async () => {
    const a = await ctx.account();
    const p = await pantryOf(a);
    await addLot(a, p.id, "spaghetti", null);
    const r = await recipe(a, input("Spaghetti in bianco", 2, "200 g di spaghetti\n50 g di pecorino romano"));
    const list = await listOf(a, r, p.id);
    const row = rowOf(list, "spaghetti");
    const have = await answer(a, list, row, "have");
    expect(have.status).toBe(200);
    // The answer got lost and the phone sends it again.
    const again = await answer(a, list, row, "have");
    expect(again.status).toBe(200);
    expect(rowOf(await read(a, list.id), "spaghetti")).toMatchObject({ state: "not_needed", content: { pantryCheck: { answer: "have" } } });
    expect((await answer(a, list, row, "buy")).status).toBe(409);

    expect((await answer(a, list, rowOf(list, "pecorino romano"), "have")).status).toBe(422);
    expect((await answer(a, list, have.json as ShoppingItem, "forse")).status).toBe(422);
    const b = await ctx.account();
    expect((await answer(b, list, have.json as ShoppingItem, "buy")).status).toBe(404);

    const buy = (await answer(a, list, have.json as ShoppingItem, "buy")).json as ShoppingItem;
    expect((await a.req("PUT", `/shopping-lists/${list.id}/items/${row.id}/check`, { checked: true })).status).toBe(200);
    expect((await answer(a, list, buy, "have")).status).toBe(422);
    expect(rowOf(await read(a, list.id), "spaghetti")).toMatchObject({ state: "needed", checked: true, content: { pantryCheck: { answer: "buy" } } });
  });

  it("no date and older than usual asks too; touched again, or with a date, it counts", async () => {
    const a = await ctx.account();
    const p = await pantryOf(a);
    const id = await addLot(a, p.id, "latte intero", { value: "1", unit: "l" });
    const r = await recipe(a, input("Budino", 2, "500 ml di latte intero"));
    const age = (days: number) => ctx.db.update(s.pantryLots).set({ updatedAt: sql`${NOW.toISOString()}::timestamptz - make_interval(days => ${days})` }).where(eq(s.pantryLots.ingredientId, id));
    await age(400);
    const old = rowOf(await listOf(a, r, p.id), "latte intero");
    expect(old.content!.pantryCheck).toMatchObject({ reason: "past_usual_life", ifBought: { missing: { value: "500", unit: "ml" } } });
    await age(1);
    expect((await listOf(a, r, p.id)).coveredByPantry).toContain("latte intero");
    await age(400);
    await ctx.db.update(s.pantryLots).set({ expiresOn: "2026-12-30", expirySource: "user" }).where(eq(s.pantryLots.ingredientId, id));
    expect((await listOf(a, r, p.id)).coveredByPantry).toContain("latte intero");
  });

  it("a recalculation keeps the answer, and asks again when more is needed", async () => {
    const a = await ctx.account();
    const p = await pantryOf(a);
    await addLot(a, p.id, "spaghetti", null);
    const r = await recipe(a, input("Spaghetti in bianco", 2, "200 g di spaghetti"));
    const list = await listOf(a, r, p.id);
    await answer(a, list, rowOf(list, "spaghetti"), "have");
    const update = async (servings: string) => {
      const l = await read(a, list.id);
      const res = await a.req("POST", `/shopping-lists/${l.id}/recalculate`, { recipes: [{ recipeVersionId: r.shownVersion.id, targetYield: { kind: "servings", value: servings } }], pantryId: p.id });
      expect(res.status, JSON.stringify(res.json)).toBe(201);
      const applied = await a.req("POST", `/shopping-lists/${l.id}/apply-recalculation`, { recalculationId: res.json.recalculationId, expectedVersion: res.json.baseListVersion });
      expect(applied.status, JSON.stringify(applied.json)).toBe(200);
      return rowOf(applied.json as ShoppingList, "spaghetti");
    };
    expect(await update("1")).toMatchObject({ state: "not_needed", content: { pantryCheck: { answer: "have" } } });
    const more = await update("4");
    expect(more.state).toBe("needed");
    expect(more.content!.pantryCheck!.answer).toBeUndefined();
  });

  it("in a house list anybody of the house answers", async () => {
    const { bianca: a, giulia: b, house } = await houseOf(await ctx.account(), await ctx.account());
    const p = await pantryOf(a, `/houses/${house.id}/pantries`);
    await addLot(a, p.id, "spaghetti", null);
    const r = await recipe(a, input("Spaghetti di casa", 2, "200 g di spaghetti"), "public");
    const made = await a.req("POST", `/houses/${house.id}/shopping-lists`, { recipes: [{ recipeVersionId: r.shownVersion.id }], pantryId: p.id });
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    const list = made.json as ShoppingList;
    expect((await answer(b, list, rowOf(list, "spaghetti"), "have")).status).toBe(200);
    expect(rowOf(await read(a, list.id), "spaghetti").state).toBe("not_needed");
  });
});
