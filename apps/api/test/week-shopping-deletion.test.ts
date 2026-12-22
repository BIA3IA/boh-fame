import type { PantrySummary, ShoppingList } from "@boh/contracts";
import { schema as s } from "@boh/db";
import { eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runRetention } from "../src/jobs/retention.ts";
import { type Client, createTestContext } from "./harness.ts";
import { apply, calendarOf, get, houseOf, input, put, recipe, refresh, row, shop } from "./week.ts";

/**
 * A list of the week when what it points to goes for good: the account, the house, the meals.
 * `calendar_id` and `meal_id` are «set null» and add to the owner, the pantry, the recipe: one
 * deletion can touch the same row more than once, and Postgres then checks all its foreign keys
 * again, also towards rows already gone (23503).
 */

const NOW = new Date("2026-12-20T10:00:00.000Z");
let ctx: Awaited<ReturnType<typeof createTestContext>>;
beforeAll(async () => {
  ctx = await createTestContext({ now: () => NOW });
});
afterAll(async () => {
  await ctx.dispose();
});

const MON = "2026-12-21";
const TUE = "2026-12-22";
const WED = "2026-12-23";
const SAT = "2026-12-26";
let seq = 0;
const op = () => `00000000-0000-4000-9000-${String(++seq).padStart(12, "0")}`;

const eraseMe = async (c: Client) => {
  const res = await c.req("DELETE", "/me/data", { confirm: true });
  expect(res.status, JSON.stringify(res.json)).toBe(204);
};
const idOf = async (c: Client) => (await c.req("GET", "/me")).json.principalId as string;

/**
 * A list of the week that points to everything: private recipes on two days, one twice, a free
 * text, a day taken away, a row by hand, a purchase in the pantry it uses and one in another.
 */
async function fullList(c: Client, calendarId: string, houseId?: string) {
  const pasta = await recipe(c, input("Pasta in bianco", 2, "200 g di spaghetti"));
  const rice = await recipe(c, input("Riso in bianco", 2, "160 g di riso"));
  if (houseId) for (const r of [pasta, rice]) expect((await c.req("PUT", `/houses/${houseId}/recipe-shares/${r.id}`)).status).toBeLessThan(300);
  const pantriesPath = houseId ? `/houses/${houseId}/pantries` : "/pantries";
  const pantry = (await c.req("POST", pantriesPath, { name: "Dispensa" })).json as PantrySummary;
  const other = (await c.req("POST", pantriesPath, { name: "Garage" })).json as PantrySummary;
  const meals = [await put(c, calendarId, MON, "dinner", pasta, 2), await put(c, calendarId, TUE, "dinner", rice, 2), await put(c, calendarId, WED, "dinner", pasta, 2), await put(c, calendarId, WED, "lunch", "Pizza da asporto")];
  const made = await shop(c, calendarId, { from: MON, to: SAT, pantryId: pantry.id });
  expect((await c.req("POST", `/shopping-lists/${made.id}/items`, { name: "Sapone" })).status).toBe(201);
  for (const [name, into] of [["spaghetti", pantry], ["riso", other]] as const) {
    expect((await c.req("PUT", `/shopping-lists/${made.id}/items/${row(made, name).id}/check`, { checked: true })).status).toBe(200);
    const res = await c.req("POST", `/shopping-lists/${made.id}/purchases`, { operationId: op(), pantryId: into.id, lines: [{ itemId: row(made, name).id, quantity: { value: "200", unit: "g" } }] });
    expect(res.status, JSON.stringify(res.json)).toBe(201);
  }
  // Tuesday goes, and the list follows.
  expect((await c.req("DELETE", `/meals/${meals[1]!.id}?expectedVersion=${meals[1]!.version}`)).status).toBeLessThan(300);
  const { list } = await refresh(c, made.id);
  expect(list.selections.filter((x) => x.meal)).toHaveLength(2);
  return { list, pantries: [pantry.id, other.id], recipes: [pasta.id, rice.id], meals: meals.map((m) => m.id) };
}
type Full = Awaited<ReturnType<typeof fullList>>;

const linksOf = async (listId: string) => ({
  list: (await ctx.db.select().from(s.shoppingLists).where(eq(s.shoppingLists.id, listId)))[0],
  selections: await ctx.db.select().from(s.listRecipeSelections).where(eq(s.listRecipeSelections.listId, listId)).orderBy(s.listRecipeSelections.position),
  items: await ctx.db.select().from(s.shoppingItems).where(eq(s.shoppingItems.listId, listId)),
});
/** What is left in the database of all a list pointed to, and of the list. */
async function left(f: Full, calendarId: string) {
  const { list, selections, items } = await linksOf(f.list.id);
  return {
    list: list ? 1 : 0,
    selections: selections.length,
    items: items.length,
    calendars: (await ctx.db.select().from(s.calendars).where(eq(s.calendars.id, calendarId))).length,
    meals: (await ctx.db.select().from(s.meals).where(inArray(s.meals.id, f.meals))).length,
    recipes: (await ctx.db.select().from(s.recipes).where(inArray(s.recipes.id, f.recipes))).length,
    pantries: (await ctx.db.select().from(s.pantries).where(inArray(s.pantries.id, f.pantries))).length,
    lots: (await ctx.db.select().from(s.pantryLots).where(inArray(s.pantryLots.pantryId, f.pantries))).length,
    events: (await ctx.db.select().from(s.inventoryEvents).where(sql`operation_id like ${`list:${f.list.id}:%`}`)).length,
  };
}
const NOTHING = { list: 0, selections: 0, items: 0, calendars: 0, meals: 0, recipes: 0, pantries: 0, lots: 0, events: 0 };

const long = "2020-01-01T00:00:00.000Z";
const idle = (id: string) => ctx.db.execute(sql`update principals set expires_at = ${long}::timestamptz, last_active_at = ${long}::timestamptz where id = ${id}`);
const clean = (now = NOW) => runRetention(ctx.db, ctx.config, now);

/** The two ways an account goes. */
const BOTH: Array<[string, (c: Client) => Promise<void>]> = [
  ["DELETE /me/data", eraseMe],
  [
    "the nightly cleanup of an idle account",
    async (c) => {
      await idle(await idOf(c));
      expect((await clean()).accounts).toBeGreaterThanOrEqual(1);
    },
  ],
];

describe("the account goes", () => {
  it.each(BOTH)("%s: its list of the week goes with all it points to", async (_how, go) => {
    const c = await ctx.account();
    const cal = await calendarOf(c, "me");
    const f = await fullList(c, cal.id);
    const before = await left(f, cal.id);
    for (const [what, n] of Object.entries(before)) expect(n, what).toBeGreaterThan(0);
    await go(c);
    expect(await left(f, cal.id)).toEqual(NOTHING);
  });

  it.each(BOTH)("%s of who made the list of a house: it stays to the house, bought rows and meals included", async (_how, go) => {
    const h = await houseOf(await ctx.account(), await ctx.account());
    const f = await fullList(h.giulia, h.cal.id, h.house.id);
    const before = await get(h.bianca, f.list.id);
    await go(h.giulia);

    const { list, selections } = await linksOf(f.list.id);
    expect(list).toMatchObject({ houseId: h.house.id, calendarId: h.cal.id, createdByPrincipalId: null, pantryId: f.pantries[0] });
    // The private recipe went with its author; the meal and the title stay.
    expect(selections.map((x) => [x.recipeId, x.recipeVersionId, x.mealId !== null, x.title])).toEqual(before.selections.map((x) => [null, null, x.meal !== null, x.title]));
    const after = await get(h.bianca, f.list.id);
    expect(after.items.map((i) => [i.id, i.checked, i.addedToPantry !== null])).toEqual(before.items.map((i) => [i.id, i.checked, i.addedToPantry !== null]));
    expect(after.items.find((i) => i.origin === "manual")!.addedBy).toEqual({ name: null, inHouse: false });
    // It can still be brought up to date, by who is left.
    await put(h.bianca, h.cal.id, SAT, "dinner", await recipe(h.bianca, input("Farro", 2, "200 g di farro"), "public"), 2);
    const { list: updated } = await refresh(h.bianca, f.list.id);
    expect(updated.items.map((i) => i.name)).toEqual(expect.arrayContaining(["Sapone", "farro"]));
  });

  it.each(BOTH)("%s of who put the shopping of the house in their own pantry: the row stays bought", async (_how, go) => {
    const h = await houseOf(await ctx.account(), await ctx.account());
    const own = (await h.giulia.req("POST", "/pantries", { name: "La mia" })).json as PantrySummary;
    const mine = await calendarOf(h.giulia, "me");
    await put(h.giulia, mine.id, MON, "dinner", await recipe(h.giulia, input("Farro", 2, "200 g di farro")), 2);
    const list = await shop(h.giulia, mine.id, { from: MON, to: SAT, pantryId: own.id });
    const item = row(list, "farro");
    await h.giulia.req("PUT", `/shopping-lists/${list.id}/items/${item.id}/check`, { checked: true });
    expect((await h.giulia.req("POST", `/shopping-lists/${list.id}/purchases`, { operationId: op(), pantryId: own.id, lines: [{ itemId: item.id, quantity: { value: "200", unit: "g" } }] })).status).toBe(201);
    // Only what anyone can do: the list goes to the house after the purchase.
    expect((await h.giulia.req("POST", `/shopping-lists/${list.id}/move-to-house`, { houseId: h.house.id })).status).toBe(200);
    await go(h.giulia);
    const after = await get(h.bianca, list.id);
    expect(row(after, "farro")).toMatchObject({ checked: true, checkedBy: { name: null, inHouse: false } });
    expect((await linksOf(list.id)).items[0]).toMatchObject({ addedToPantryEventId: null, addedToPantryByPrincipalId: null });
  });

  it.each(BOTH)("%s: a list the version of before took into the house, still on the personal calendar, stays without it", async (_how, go) => {
    const h = await houseOf(await ctx.account(), await ctx.account());
    const cal = await calendarOf(h.giulia, "me");
    const f = await fullList(h.giulia, cal.id);
    // Calendar, author, pantry, recipes and meals all go in one deletion, and the row stays.
    await ctx.db.update(s.shoppingLists).set({ ownerPrincipalId: null, houseId: h.house.id, createdByPrincipalId: await idOf(h.giulia) }).where(eq(s.shoppingLists.id, f.list.id));
    await go(h.giulia);
    const { list, selections, items } = await linksOf(f.list.id);
    expect(list).toMatchObject({ houseId: h.house.id, calendarId: null, pantryId: null, createdByPrincipalId: null });
    expect(selections.map((x) => [x.recipeId, x.mealId])).toEqual(selections.map(() => [null, null]));
    expect(items.every((i) => i.addedToPantryEventId === null && i.addedToPantryByPrincipalId === null && i.checkedByPrincipalId === null)).toBe(true);
    expect((await h.bianca.req("GET", `/shopping-lists/${f.list.id}`)).status).toBe(200);
  });
});

describe("the house goes", () => {
  it("its list goes with calendar and pantries; private recipes and one's own list stay", async () => {
    const h = await houseOf(await ctx.account(), await ctx.account());
    const f = await fullList(h.giulia, h.cal.id, h.house.id);
    const mine = await calendarOf(h.giulia, "me");
    await put(h.giulia, mine.id, MON, "dinner", await recipe(h.giulia, input("Farro", 2, "200 g di farro")), 2);
    // One's own list, on a pantry of the house.
    const own = await shop(h.giulia, mine.id, { from: MON, to: SAT, pantryId: f.pantries[0] });
    const item = row(own, "farro");
    await h.giulia.req("PUT", `/shopping-lists/${own.id}/items/${item.id}/check`, { checked: true });
    expect((await h.giulia.req("POST", `/shopping-lists/${own.id}/purchases`, { operationId: op(), pantryId: f.pantries[0], lines: [{ itemId: item.id, quantity: { value: "200", unit: "g" } }] })).status).toBe(201);

    const res = await h.bianca.req("DELETE", `/houses/${h.house.id}`);
    expect(res.status, JSON.stringify(res.json)).toBe(204);
    expect(await left(f, h.cal.id)).toEqual({ ...NOTHING, recipes: 2 });
    const kept = await get(h.giulia, own.id);
    expect(kept.context.pantryId).toBeNull();
    expect(row(kept, "farro")).toMatchObject({ checked: true });
    expect((await linksOf(own.id)).selections[0]!.mealId).not.toBeNull();
  });

  it("with nobody left, the nightly cleanup takes house and list", async () => {
    const h = await houseOf(await ctx.account(), await ctx.account());
    const f = await fullList(h.giulia, h.cal.id, h.house.id);
    await idle(await idOf(h.bianca));
    await idle(await idOf(h.giulia));
    expect((await clean()).houses).toBeGreaterThanOrEqual(1);
    expect(await left(f, h.cal.id)).toEqual(NOTHING);
  });
});

describe("the meals go for good", () => {
  it.each([
    ["deleted days ago", NOW, async (f: Full) => void (await ctx.db.execute(sql`update meals set deleted_at = '2026-12-01' where id in ${f.meals}`))],
    ["thirteen months old", new Date("2028-03-01T10:00:00.000Z"), async () => {}],
  ])("%s: the list stays, and its recipes are of a meal taken away, not by hand", async (_why, now, age) => {
    const c = await ctx.account();
    const cal = await calendarOf(c, "me");
    const f = await fullList(c, cal.id);
    await age(f);
    const before = await linksOf(f.list.id);
    // Not the account: it is only the meals' turn.
    await ctx.db.execute(sql`update principals set expires_at = '2030-01-01', last_active_at = '2028-02-28'`);
    await ctx.db.execute(sql`update sessions set expires_at = '2030-01-01'`);
    expect((await clean(now)).meals).toBeGreaterThanOrEqual(f.meals.length);

    const after = await linksOf(f.list.id);
    expect(after.list).toEqual(before.list);
    expect(after.items).toEqual(before.items);
    expect(after.selections).toEqual(before.selections.map((x) => ({ ...x, mealId: null })));
    expect(after.selections.every((x) => x.mealVersion !== null && x.recipeId !== null)).toBe(true);
    expect((await left(f, cal.id)).meals).toBe(0);
    const list = (await c.req("GET", `/shopping-lists/${f.list.id}`)).json as ShoppingList;
    expect(list.calendar!.changes.map((x) => x.kind)).toEqual(["removed", "removed"]);
    const preview = await c.req("POST", `/shopping-lists/${f.list.id}/recalculate-from-calendar`);
    expect(preview.status, JSON.stringify(preview.json)).toBe(201);
    expect((await apply(c, list, preview.json)).selections).toEqual([]);
  });
});
