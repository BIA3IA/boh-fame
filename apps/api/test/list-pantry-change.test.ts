import { randomUUID } from "node:crypto";
import type { ListPantryChange, PantryDetail, PantrySummary, Recalculation, ShoppingList } from "@boh/contracts";
import { DEMO_IDS, schema as s } from "@boh/db";
import { count, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Client, createTestContext } from "./harness.ts";
import { apply, get, input, recipe, row } from "./week.ts";

/** «La dispensa è cambiata» (docs/algoritmi/spesa.md §8). */
let ctx: Awaited<ReturnType<typeof createTestContext>>;
beforeAll(async () => {
  ctx = await createTestContext();
});
afterAll(async () => ctx?.dispose());

const DISH = "200 g di spaghetti\n100 g di zucchero";
async function setUp(over: object = {}) {
  const a = await ctx.operator();
  const pantry = (await a.req("POST", "/pantries", { name: "Casa" })).json as PantrySummary;
  const r = await recipe(a, input("Cena con la dispensa", 2, DISH));
  const recipes = [{ recipeVersionId: r.shownVersion.id }];
  const made = await a.req("POST", "/shopping-lists", { recipes, pantryId: pantry.id, ...over });
  expect(made.status, JSON.stringify(made.json)).toBe(201);
  return { a, pantry, r, recipes, list: made.json as ShoppingList };
}
const food = (l: ShoppingList, name: string) => row(l, name).content!.ingredientId!;
async function add(c: Client, pantryId: string, ingredientId: string, grams: string) {
  const res = await c.req("POST", `/pantries/${pantryId}/lots`, { ingredientId, quantityState: "known", quantity: { value: grams, unit: "g" } });
  expect(res.status, JSON.stringify(res.json)).toBeLessThan(300);
  return res.json as PantryDetail;
}
async function rows(c: Client, id: string) {
  const res = await c.req("GET", `/shopping-lists/${id}/pantry-change`);
  expect(res.status, JSON.stringify(res.json)).toBe(200);
  return (res.json as ListPantryChange).rows;
}

it("rows written together are in the order of their names, the same on every list", async () => {
  const a = await ctx.operator();
  const r = await recipe(a, input("Tante verdure", 2, "200 g di zucchine\n100 g di carote\n1 melanzana\n2 patate\n1 finocchio\n100 g di spinaci"));
  const made = (await a.req("POST", "/shopping-lists", { recipes: [{ recipeVersionId: r.shownVersion.id }] })).json as ShoppingList;
  const names = (await get(a, made.id)).items.map((i) => i.name);
  expect(names).toHaveLength(6);
  expect(names).toEqual([...names].sort());
});

describe("the pantry of a list, looked at again", () => {
  it.each([["with no store", {}], ["with a store", { salesContextId: DEMO_IDS.contextBeta }]])("%s: says how many rows change, writes nothing, and is quiet once applied", async (_, over) => {
    const { a, pantry, recipes, list } = await setUp(over);
    expect(await rows(a, list.id)).toBe(0);
    await a.req("PATCH", `/pantries/${pantry.id}`, { name: "Cucina", expectedVersion: pantry.version });
    expect(await rows(a, list.id)).toBe(0);

    await add(a, pantry.id, food(list, "spaghetti"), "50");
    const quotes = async () => (await ctx.db.select({ n: count() }).from(s.quotes))[0]!.n;
    const before = await quotes();
    expect(await rows(a, list.id)).toBe(1);
    await add(a, pantry.id, food(list, "zucchero"), "500");
    expect(await rows(a, list.id)).toBe(2);
    expect(await quotes()).toBe(before);
    expect((await get(a, list.id)).version).toBe(list.version);

    const preview = await a.req("POST", `/shopping-lists/${list.id}/recalculate`, { recipes, pantryId: pantry.id, salesContextId: list.context.salesContextId });
    expect(preview.status, JSON.stringify(preview.json)).toBe(201);
    const next = await apply(a, list, preview.json as Recalculation);
    expect(row(next, "spaghetti").content!.missing).toMatchObject({ value: "150", unit: "g" });
    expect(await rows(a, list.id)).toBe(0);
  });

  it("the shopping put in the pantry is what the list asked for: nothing to say", async () => {
    const { a, pantry, list } = await setUp({ salesContextId: DEMO_IDS.contextBeta });
    const item = row(list, "spaghetti");
    const bought = await a.req("POST", `/shopping-lists/${list.id}/purchases`, { operationId: randomUUID(), pantryId: pantry.id, lines: [{ itemId: item.id, quantity: { value: "500", unit: "g" } }] });
    expect(bought.status, JSON.stringify(bought.json)).toBe(201);
    expect(await rows(a, list.id)).toBe(0);
  });

  it("cooked by hand, it does not ask to buy again what was eaten", async () => {
    const { a, pantry, r, list } = await setUp();
    await add(a, pantry.id, food(list, "spaghetti"), "200");
    expect(await rows(a, list.id)).toBe(1);
    const [me] = await ctx.db.select({ id: s.pantries.ownerPrincipalId }).from(s.pantries).where(eq(s.pantries.id, pantry.id));
    await ctx.db.insert(s.cookingRecords).values({ ownerPrincipalId: me!.id!, operationId: randomUUID(), payloadHash: "x", recipeId: r.id, title: r.title, pantryId: pantry.id });
    expect(await rows(a, list.id)).toBe(0);
  });

  it("nothing to say without a pantry or archived; only for who sees the list", async () => {
    const { a, pantry, list } = await setUp();
    await add(a, pantry.id, food(list, "spaghetti"), "50");
    expect((await (await ctx.operator()).req("GET", `/shopping-lists/${list.id}/pantry-change`)).status).toBe(404);
    await ctx.db.update(s.shoppingLists).set({ status: "archived" }).where(eq(s.shoppingLists.id, list.id));
    expect(await rows(a, list.id)).toBe(0);
    await ctx.db.update(s.shoppingLists).set({ status: "active", pantryId: null }).where(eq(s.shoppingLists.id, list.id));
    expect(await rows(a, list.id)).toBe(0);
  });
});
