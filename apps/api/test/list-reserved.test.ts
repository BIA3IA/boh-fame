import type { CalendarSummary, ListPantryChange, ListPrices, PantrySummary, Recalculation, ShoppingList, StoreComparison } from "@boh/contracts";
import { DEMO_IDS, schema as s } from "@boh/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Client, createTestContext } from "./harness.ts";
import { apply, calendarOf, get, houseOf, input, put, recipe, refresh, row, shop } from "./week.ts";

/** The pantry of the meals before the shopping (docs/algoritmi/spesa.md §4.4). It is always Sunday 20 December 2026 here. */
const NOW = new Date("2026-12-20T10:00:00.000Z");
let spaghetti: string;
let ctx: Awaited<ReturnType<typeof createTestContext>>;
beforeAll(async () => {
  ctx = await createTestContext({ now: () => NOW });
  const found = await (await ctx.account()).req("GET", "/ingredients/suggest?q=spaghetti");
  spaghetti = (found.json.items as Array<{ id: string; name: string }>).find((i) => i.name === "spaghetti")!.id;
});
afterAll(async () => ctx?.dispose());

const [SUN, MON, WED, THU, SAT] = ["2026-12-20", "2026-12-21", "2026-12-23", "2026-12-24", "2026-12-26"] as const;
const g = (value: string) => ({ value, unit: "g" });

const pantryOf = async (c: Client, path = "/pantries") => (await c.req("POST", path, { name: "Dispensa" })).json as PantrySummary;
async function stock(c: Client, pantryId: string, grams: string) {
  const res = await c.req("POST", `/pantries/${pantryId}/lots`, { ingredientId: spaghetti, quantityState: "known", quantity: g(grams) });
  expect(res.status, JSON.stringify(res.json)).toBeLessThan(300);
}
const pasta = (c: Client) => recipe(c, input("Pasta della settimana", 2, "200 g di spaghetti"), "public");
async function uses(c: Client, cal: CalendarSummary, pantryId: string) {
  const res = await c.req("PATCH", `/calendars/${cal.id}`, { pantryId, expectedVersion: cal.version });
  expect(res.status, JSON.stringify(res.json)).toBe(200);
}
const missing = (l: ShoppingList) => row(l, "spaghetti")?.content!.missing ?? null;
const kept = (l: ShoppingList) => (row(l, "spaghetti")?.content!.reserved ?? []).map((r) => [r.mealId, r.quantity.value]);

/** 500 g at home; pasta for 2 (200 g) on Monday and Wednesday, for 4 (400 g) on Thursday. */
async function week() {
  const c = await ctx.account();
  const cal = await calendarOf(c, "me");
  const pantry = await pantryOf(c);
  const r = await pasta(c);
  await stock(c, pantry.id, "500");
  const mon = await put(c, cal.id, MON, "dinner", r, 2);
  const wed = await put(c, cal.id, WED, "dinner", r, 2);
  const thu = await put(c, cal.id, THU, "dinner", r, 4);
  return { c, cal, pantry, r, mon, wed, thu };
}
const body = (l: ShoppingList, pantryId: string | null, over: object = {}) => ({
  recipes: l.selections.map((x) => ({ ...x.input, mealId: x.meal?.id ?? null })),
  pantryId,
  salesContextId: l.context.salesContextId,
  ...over,
});
/** As if the pantry had last been touched before any list here was computed: the server's clock is the real one. */
const untouched = (pantryId: string) => ctx.db.update(s.pantries).set({ updatedAt: new Date("2026-12-19T10:00:00.000Z") }).where(eq(s.pantries.id, pantryId));
async function recalculate(c: Client, l: ShoppingList, b: object) {
  const res = await c.req("POST", `/shopping-lists/${l.id}/recalculate`, b);
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  return apply(c, l, res.json as Recalculation);
}

describe("what is at home and already for a meal before the shopping", () => {
  it("is not counted twice: the list says how much, and for which meals", async () => {
    const w = await week();
    const list = await shop(w.c, w.cal.id, { from: THU, to: SAT, pantryId: w.pantry.id });
    // 500 at home, 400 for Monday and Wednesday: 100 left of the 400 of Thursday.
    expect(missing(list)).toEqual(g("300"));
    expect(kept(list)).toEqual([[w.mon.id, "200"], [w.wed.id, "200"]]);
    expect(list.calendar!.reserved).toEqual([
      expect.objectContaining({ id: w.mon.id, date: MON, slot: "dinner", released: false }),
      expect.objectContaining({ id: w.wed.id, date: WED, released: false }),
    ]);
    // The other pages that compute the list again agree with it.
    expect(((await w.c.req("GET", `/shopping-lists/${list.id}/pantry-change`)).json as ListPantryChange).rows).toBe(0);
    // A list from today keeps nothing: all of it is for its own meals.
    const other = await week();
    const all = await shop(other.c, other.cal.id, { from: SUN, to: SAT, pantryId: other.pantry.id });
    expect(missing(all)).toEqual(g("300"));
    expect(kept(all)).toEqual([]);
    expect(all.calendar!.reserved).toEqual([]);
  });

  it("a meal told to keep nothing gives its part back, and stays so until told again", async () => {
    const w = await week();
    const made = await shop(w.c, w.cal.id, { from: THU, to: SAT, pantryId: w.pantry.id });
    const list = await recalculate(w.c, made, body(made, w.pantry.id, { releasedMealIds: [w.mon.id] }));
    expect(missing(list)).toEqual(g("100"));
    expect(kept(list)).toEqual([[w.wed.id, "200"]]);
    expect(list.calendar!.reserved!.map((m) => [m.id, m.released])).toEqual([[w.mon.id, true], [w.wed.id, false]]);
    // A page of before does not send it: nothing changes. Nor does «Aggiorna la lista».
    const same = await recalculate(w.c, list, body(list, w.pantry.id));
    expect(missing(same)).toEqual(g("100"));
    await put(w.c, w.cal.id, SAT, "dinner", w.r, 2);
    const { list: longer } = await refresh(w.c, list.id);
    expect(missing(longer)).toEqual(g("300"));
    const back = await recalculate(w.c, longer, body(longer, w.pantry.id, { releasedMealIds: [] }));
    expect(missing(back)).toEqual(g("500"));
    expect(kept(back)).toHaveLength(2);
  });

  it("a meal skipped, cooked, changed or taken away stops keeping it; one with the list on another pantry never does", async () => {
    const w = await week();
    const list = await shop(w.c, w.cal.id, { from: THU, to: SAT, pantryId: w.pantry.id });
    // Nobody touches the pantry: it is the calendar that moves.
    await untouched(w.pantry.id);
    await ctx.db.update(s.meals).set({ skippedAt: NOW }).where(eq(s.meals.id, w.mon.id));
    const live = await get(w.c, list.id);
    // The row waits for the next count; its meal is no longer among those of the calendar.
    expect(live.calendar!.reserved!.map((m) => m.id)).toEqual([w.wed.id]);
    expect(((await w.c.req("GET", `/shopping-lists/${list.id}/pantry-change`)).json as ListPantryChange).rows).toBe(1);
    const next = await recalculate(w.c, live, body(live, w.pantry.id));
    expect(missing(next)).toEqual(g("100"));
    // Cooked by hand, nothing taken from the pantry: 500 are there for Thursday's 400, and no row is left.
    await ctx.db.update(s.meals).set({ cookedAt: NOW }).where(eq(s.meals.id, w.wed.id));
    expect(((await w.c.req("GET", `/shopping-lists/${list.id}/pantry-change`)).json as ListPantryChange).rows).toBe(1);

    const second = await pantryOf(w.c);
    await stock(w.c, second.id, "300");
    // The calendar still uses the first one, chosen now that there are two.
    await uses(w.c, w.cal, w.pantry.id);
    const elsewhere = await recalculate(w.c, next, body(next, second.id));
    expect(missing(elsewhere)).toEqual(g("100"));
    expect(kept(elsewhere)).toEqual([]);
  });

  it("what was bought for the list is not for the meals before it", async () => {
    const c = await ctx.account();
    const cal = await calendarOf(c, "me");
    const pantry = await pantryOf(c);
    const r = await pasta(c);
    const wed = await put(c, cal.id, WED, "dinner", r, 2);
    await put(c, cal.id, THU, "dinner", r, 4);
    const list = await shop(c, cal.id, { from: THU, to: SAT, pantryId: pantry.id });
    expect(missing(list)).toEqual(g("400"));
    const bought = await c.req("POST", `/shopping-lists/${list.id}/purchases`, { operationId: "spesa-di-giovedi", pantryId: pantry.id, lines: [{ itemId: row(list, "spaghetti").id, quantity: g("400"), expiresOn: null }] });
    expect(bought.status, JSON.stringify(bought.json)).toBeLessThan(300);
    expect(((await c.req("GET", `/shopping-lists/${list.id}/pantry-change`)).json as ListPantryChange).rows).toBe(0);
    // 100 more at home: Wednesday takes those, and nothing of Thursday's.
    await stock(c, pantry.id, "100");
    const live = await get(c, list.id);
    const next = await recalculate(c, live, body(live, pantry.id));
    expect(row(next, "spaghetti").topUp).toBeNull();
    // With more to buy, the bought row says why, and the meal can be told to keep nothing.
    await put(c, cal.id, SAT, "dinner", r, 2);
    const { list: more } = await refresh(c, list.id);
    expect(row(more, "spaghetti").topUp).toEqual(g("200"));
    expect(kept(more)).toEqual([[wed.id, "100"]]);
    expect(more.calendar!.reserved!.map((m) => m.id)).toEqual([wed.id]);
  });

  it("two pantries and none chosen for the calendar: the one of the list", async () => {
    const w = await week();
    await pantryOf(w.c);
    const list = await shop(w.c, w.cal.id, { from: THU, to: SAT, pantryId: w.pantry.id });
    expect(missing(list)).toEqual(g("300"));
    expect(kept(list)).toHaveLength(2);
  });

  it("with a store: its prices and the comparison count the same need", async () => {
    const w = await week();
    const list = await shop(w.c, w.cal.id, { from: THU, to: SAT, pantryId: w.pantry.id, salesContextId: DEMO_IDS.contextBeta });
    expect(missing(list)).toEqual(g("300"));
    expect(((await w.c.req("GET", `/shopping-lists/${list.id}/prices`)).json as ListPrices).changes).toEqual([]);
    const compared = (await w.c.req("GET", `/shopping-lists/${list.id}/stores`)).json as StoreComparison;
    expect(compared.stores.find((x) => x.current)!.estimatedCents).toBe(row(list, "spaghetti").content!.product!.costCents);
  });
});

describe("the pantry of a house", () => {
  async function home() {
    const h = await houseOf(await ctx.account(), await ctx.account());
    const pantry = await pantryOf(h.bianca, `/houses/${h.house.id}/pantries`);
    const r = await pasta(h.bianca);
    await stock(h.bianca, pantry.id, "500");
    return { ...h, pantry, r };
  }

  it("the house's list keeps for the house's meals, and never tells what one eats alone", async () => {
    const h = await home();
    const mine = await calendarOf(h.bianca, "me");
    await uses(h.bianca, mine, h.pantry.id);
    await put(h.bianca, mine.id, MON, "lunch", h.r, 2);
    const shared = await put(h.bianca, h.cal.id, MON, "dinner", h.r, 2);
    await put(h.bianca, h.cal.id, THU, "dinner", h.r, 4);
    const list = await shop(h.bianca, h.cal.id, { from: THU, to: THU, pantryId: h.pantry.id });
    expect(kept(list)).toEqual([[shared.id, "200"]]);
    expect(missing(list)).toEqual(g("100"));
    const seen = await get(h.giulia, list.id);
    expect(seen.calendar!.reserved!.map((m) => m.id)).toEqual([shared.id]);
  });

  it("one's own list on it keeps for both", async () => {
    const h = await home();
    const mine = await calendarOf(h.bianca, "me");
    await uses(h.bianca, mine, h.pantry.id);
    const alone = await put(h.bianca, mine.id, MON, "lunch", h.r, 2);
    const shared = await put(h.giulia, h.cal.id, MON, "dinner", h.r, 2);
    await put(h.bianca, mine.id, THU, "dinner", h.r, 4);
    const list = await shop(h.bianca, mine.id, { from: THU, to: THU, pantryId: h.pantry.id });
    expect(kept(list)).toEqual([[alone.id, "200"], [shared.id, "200"]]);
    expect(missing(list)).toEqual(g("300"));
    expect(list.calendar!.reserved!.map((m) => m.id)).toEqual([alone.id, shared.id]);
    // «Porta in casa»: the others don't get even the ids of what one eats alone.
    const moved = await h.bianca.req("POST", `/shopping-lists/${list.id}/move-to-house`, { houseId: h.house.id });
    expect(moved.status, JSON.stringify(moved.json)).toBe(200);
    expect(JSON.stringify((await get(h.giulia, list.id)))).not.toContain(alone.id);
  });
});
