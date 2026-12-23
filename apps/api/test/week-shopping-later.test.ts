import type { Meal, PantryDetail, PantrySummary, Quantity, Recalculation, RecipeDetail, ShoppingList } from "@boh/contracts";
import { schema as s } from "@boh/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { runRetention } from "../src/jobs/retention.ts";
import { writeSelections } from "../src/lists/service.ts";
import { type Client, createTestContext } from "./harness.ts";
import { apply, calendarOf, changesOf, get, houseOf, input, put, recipe, refresh, row, shop } from "./week.ts";

/**
 * A list of the week as the days go by (docs/algoritmi/calendario.md §8.3; docs/decisions.md,
 * «Calendario, passo 6»): what was bought and is in the pantry, meals already eaten, people who
 * come and go, the version of before that writes the same rows, two things at once. It is Sunday
 * 20 December 2026 unless a test moves the clock.
 */

const SUNDAY = new Date("2026-12-20T10:00:00.000Z");
let clock = SUNDAY;
let ctx: Awaited<ReturnType<typeof createTestContext>>;
beforeAll(async () => {
  ctx = await createTestContext({ now: () => clock });
});
beforeEach(() => {
  clock = SUNDAY;
});
afterAll(async () => {
  await ctx.dispose();
});

const MON = "2026-12-21";
const TUE = "2026-12-22";
const WED = "2026-12-23";
const THU = "2026-12-24";
const SAT = "2026-12-26";
const TUESDAY = new Date("2026-12-22T10:00:00.000Z");

const g = (value: string): Quantity => ({ value, unit: "g" });
let seq = 0;
const op = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`;

const pantryOf = async (c: Client, name = "Casa") => (await c.req("POST", "/pantries", { name })).json as PantrySummary;
const tick = (c: Client, list: ShoppingList, name: string) => c.req("PUT", `/shopping-lists/${list.id}/items/${row(list, name).id}/check`, { checked: true });
async function store(c: Client, list: ShoppingList, name: string, pantryId: string, quantity: Quantity | null) {
  const res = await c.req("POST", `/shopping-lists/${list.id}/purchases`, { operationId: op(), pantryId, lines: [{ itemId: row(list, name).id, quantity }] });
  expect(res.status, JSON.stringify(res.json)).toBe(201);
}
const previewOf = async (c: Client, id: string) => {
  const res = await c.req("POST", `/shopping-lists/${id}/recalculate-from-calendar`);
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  return res.json as Recalculation;
};
/** The rows that would change; those already bought that stay are said apart. */
const news = (p: Recalculation) => p.changes.filter((x) => x.kind !== "unchanged_checked");
/** The editor sends the list as it is, for a recalculation with nothing changed. */
const same = (l: ShoppingList) => ({ recipes: l.selections.map((x) => ({ ...x.input, mealId: x.meal?.id ?? null })), pantryId: l.context.pantryId, salesContextId: null });

/** 200 g of spaghetti for two on Monday, in a list with a pantry. */
async function monday(options: { pantry?: boolean } = {}) {
  const c = await ctx.account();
  const cal = await calendarOf(c, "me");
  const pasta = await recipe(c, input("Pasta in bianco", 2, "200 g di spaghetti"));
  const pantry = await pantryOf(c);
  const mon = await put(c, cal.id, MON, "dinner", pasta, 2);
  const list = await shop(c, cal.id, { from: MON, to: SAT, pantryId: options.pantry === false ? null : pantry.id });
  return { c, cal, pasta, pantry, mon, list };
}

describe("what was bought is counted once (spec §15.3)", () => {
  it.each([
    [2, "200"],
    [3, "300"],
  ])("bought and in the pantry: a new meal for %i asks for all of its %s g", async (people, more) => {
    const w = await monday();
    await tick(w.c, w.list, "spaghetti");
    await store(w.c, w.list, "spaghetti", w.pantry.id, g("200"));
    await put(w.c, w.cal.id, WED, "dinner", w.pasta, people);
    const { preview, list } = await refresh(w.c, w.list.id);
    expect(preview.changes).toMatchObject([{ kind: "top_up", after: g(more) }]);
    expect(row(list, "spaghetti")).toMatchObject({ checked: true, topUp: g(more), addedToPantry: null });

    // Asked again with nothing new, the answer is the same.
    const again = (await w.c.req("POST", `/shopping-lists/${list.id}/recalculate`, same(list))).json as Recalculation;
    const still = await apply(w.c, list, again);
    expect(row(still, "spaghetti").topUp).toEqual(g(more));

    // The top-up goes in too: from there a third meal is all to buy.
    await store(w.c, still, "spaghetti", w.pantry.id, g(more));
    await put(w.c, w.cal.id, THU, "dinner", w.pasta, 4);
    expect(row((await refresh(w.c, list.id)).list, "spaghetti").topUp).toEqual(g("400"));
  });

  it("bought less than the list said: what counts is what went in", async () => {
    const w = await monday();
    await tick(w.c, w.list, "spaghetti");
    await store(w.c, w.list, "spaghetti", w.pantry.id, g("150"));
    await put(w.c, w.cal.id, WED, "dinner", w.pasta, 2);
    expect(row((await refresh(w.c, w.list.id)).list, "spaghetti").topUp).toEqual(g("250"));
  });

  it("ticked and not yet in the pantry: it is still at home, so only the growth is missing", async () => {
    const w = await monday();
    await tick(w.c, w.list, "spaghetti");
    await put(w.c, w.cal.id, WED, "dinner", w.pasta, 3);
    const { list } = await refresh(w.c, w.list.id);
    expect(row(list, "spaghetti")).toMatchObject({ topUp: g("300"), boughtInPantry: false });
    // Once all of it goes in, nothing is missing any more, and the row is still needed.
    await store(w.c, list, "spaghetti", w.pantry.id, g("500"));
    const again = (await w.c.req("POST", `/shopping-lists/${list.id}/recalculate`, same(list))).json as Recalculation;
    expect(row(await apply(w.c, list, again), "spaghetti")).toMatchObject({ state: "needed", checked: true });
  });

  it("put in a pantry the list does not use: it counts for what it is", async () => {
    const w = await monday({ pantry: false });
    await tick(w.c, w.list, "spaghetti");
    await store(w.c, w.list, "spaghetti", w.pantry.id, g("150"));
    await put(w.c, w.cal.id, WED, "dinner", w.pasta, 2);
    const { list } = await refresh(w.c, w.list.id);
    expect(row(list, "spaghetti").topUp).toEqual(g("250"));
    // The top-up goes there too: both count.
    await store(w.c, list, "spaghetti", w.pantry.id, g("250"));
    await put(w.c, w.cal.id, THU, "dinner", w.pasta, 2);
    expect(row((await refresh(w.c, w.list.id)).list, "spaghetti").topUp).toEqual(g("200"));
  });

  it.each([["the pantry of the list", true], ["another pantry", false]])("an unknown amount in %s is never zero and never a number: to check", async (_where, pantry) => {
    const w = await monday({ pantry });
    await tick(w.c, w.list, "spaghetti");
    await store(w.c, w.list, "spaghetti", w.pantry.id, null);
    await put(w.c, w.cal.id, WED, "dinner", w.pasta, 2);
    const { preview, list } = await refresh(w.c, w.list.id);
    expect(preview.changes).toMatchObject([{ kind: "to_check", after: null }]);
    expect(row(list, "spaghetti")).toMatchObject({ checked: true, topUp: null });
    expect(row(list, "spaghetti").addedToPantry).not.toBeNull();
  });

  it("nobody knows whether it is enough: the row says so, until someone looks or the answer is known", async () => {
    const w = await monday({ pantry: false });
    await tick(w.c, w.list, "spaghetti");
    await store(w.c, w.list, "spaghetti", w.pantry.id, null);
    await put(w.c, w.cal.id, THU, "dinner", w.pasta, 6);
    // «Fai la spesa» on an open list has no preview: the row is the only place to say it.
    const list = await shop(w.c, w.cal.id, { from: THU, to: THU, listId: w.list.id }, 200);
    expect(row(list, "spaghetti")).toMatchObject({ checked: true, topUp: null, toCheck: true });
    // «Basta così»: the row stays bought, and the same question doesn't come back.
    const spaghetti = row(list, "spaghetti");
    const done = await w.c.req("PATCH", `/shopping-lists/${list.id}/items/${spaghetti.id}`, { expectedVersion: spaghetti.version, enough: true });
    expect([done.status, done.json.checked, done.json.toCheck]).toEqual([200, true, false]);
    const again = (await w.c.req("POST", `/shopping-lists/${list.id}/recalculate`, same(list))).json as Recalculation;
    expect(news(again)).toEqual([]);
    const quiet = await apply(w.c, await get(w.c, list.id), again);
    expect(row(quiet, "spaghetti").toCheck).toBe(false);
    // More to cook: it does.
    await put(w.c, w.cal.id, SAT, "dinner", w.pasta, 2);
    expect(row((await refresh(w.c, list.id)).list, "spaghetti").toCheck).toBe(true);
    // A tick is an answer too.
    await w.c.req("PUT", `/shopping-lists/${list.id}/items/${spaghetti.id}/check`, { checked: false });
    expect(row(await get(w.c, list.id), "spaghetti").toCheck).toBe(false);
  });

  it.each([["a lot taken away", true], ["the list no longer uses the pantry", false]])("«Basta così», then the pantry has less (%s): it asks again", async (_what, lotGone) => {
    const w = await monday({ pantry: false });
    await tick(w.c, w.list, "spaghetti");
    const other = await pantryOf(w.c, "Mare");
    await store(w.c, w.list, "spaghetti", other.id, null);
    const { lots: away } = (await w.c.req("GET", `/pantries/${other.id}`)).json as PantryDetail;
    const lot = await w.c.req("POST", `/pantries/${w.pantry.id}/lots`, { ingredientId: away[0]!.ingredient.id, quantityState: "known", quantity: g("700") });
    expect(lot.status, JSON.stringify(lot.json)).toBe(201);
    await put(w.c, w.cal.id, WED, "dinner", w.pasta, 6);
    let list = (await refresh(w.c, w.list.id)).list;
    const again = async (pantryId: string | null) => {
      const preview = (await w.c.req("POST", `/shopping-lists/${list.id}/recalculate`, { ...same(list), pantryId })).json as Recalculation;
      list = await apply(w.c, list, preview);
      return row(list, "spaghetti");
    };
    // 800 g to cook, 700 in the pantry, and some at the seaside.
    const asked = await again(w.pantry.id);
    expect(asked.toCheck).toBe(true);
    expect((await w.c.req("PATCH", `/shopping-lists/${list.id}/items/${asked.id}`, { expectedVersion: asked.version, enough: true })).status).toBe(200);
    list = await get(w.c, list.id);
    expect((await again(w.pantry.id)).toCheck).toBe(false);
    if (lotGone) {
      const { lots } = (await w.c.req("GET", `/pantries/${w.pantry.id}`)).json as PantryDetail;
      expect((await w.c.req("DELETE", `/pantries/${w.pantry.id}/lots/${lots[0]!.id}`)).status).toBe(204);
    }
    expect((await again(lotGone ? w.pantry.id : null)).toCheck).toBe(true);
  });

  it.each([["800 g di spaghetti\nspaghetti q.b."], ["spaghetti q.b."]])("«Basta così» with a q.b. in it (%j), then the lot is thrown away: it asks again", async (ingredients) => {
    const w = await monday();
    await tick(w.c, w.list, "spaghetti");
    await store(w.c, w.list, "spaghetti", w.pantry.id, g("1000"));
    await put(w.c, w.cal.id, WED, "dinner", await recipe(w.c, input("Pasta a occhio", 2, ingredients)), 2);
    const asked = row((await refresh(w.c, w.list.id)).list, "spaghetti");
    expect(asked).toMatchObject({ checked: true, toCheck: true });
    expect((await w.c.req("PATCH", `/shopping-lists/${w.list.id}/items/${asked.id}`, { expectedVersion: asked.version, enough: true })).status).toBe(200);
    const again = async () => {
      const list = await get(w.c, w.list.id);
      return row(await apply(w.c, list, (await w.c.req("POST", `/shopping-lists/${list.id}/recalculate`, same(list))).json as Recalculation), "spaghetti");
    };
    expect((await again()).toCheck).toBe(false);
    const { lots } = (await w.c.req("GET", `/pantries/${w.pantry.id}`)).json as PantryDetail;
    expect((await w.c.req("DELETE", `/pantries/${w.pantry.id}/lots/${lots[0]!.id}`)).status).toBe(204);
    expect((await again()).toCheck).toBe(true);
  });

  it("salt and oil: bought with no amount, once the pantry has none left it is to check", async () => {
    const w = await monday();
    await put(w.c, w.cal.id, WED, "dinner", await recipe(w.c, input("Uova al sale", 2, "sale fino q.b.")), 2);
    const salted = (await refresh(w.c, w.list.id)).list;
    await tick(w.c, salted, "sale fino");
    await store(w.c, salted, "sale fino", w.pantry.id, g("1000"));
    const again = async () => {
      const now = await get(w.c, w.list.id);
      return row(await apply(w.c, now, (await w.c.req("POST", `/shopping-lists/${now.id}/recalculate`, same(now))).json as Recalculation), "sale fino");
    };
    expect((await again()).toCheck).toBe(false);
    const { lots } = (await w.c.req("GET", `/pantries/${w.pantry.id}`)).json as PantryDetail;
    expect((await w.c.req("DELETE", `/pantries/${w.pantry.id}/lots/${lots.find((l) => l.ingredient.name.startsWith("sale"))!.id}`)).status).toBe(204);
    expect((await again()).toCheck).toBe(true);
  });

  it("a meal with no amount does not hide what is missing for sure", async () => {
    const w = await monday({ pantry: false });
    await tick(w.c, w.list, "spaghetti");
    await put(w.c, w.cal.id, WED, "dinner", w.pasta, 6);
    await put(w.c, w.cal.id, THU, "dinner", await recipe(w.c, input("Pasta a occhio", 2, "spaghetti")), 2);
    expect(row((await refresh(w.c, w.list.id)).list, "spaghetti")).toMatchObject({ checked: true, topUp: g("600"), toCheck: true });
  });

  it("a meal with no amount on a row bought by weight and never put away: to check", async () => {
    const w = await monday({ pantry: false });
    await tick(w.c, w.list, "spaghetti");
    await put(w.c, w.cal.id, WED, "dinner", await recipe(w.c, input("Pasta a occhio", 2, "spaghetti")), 2);
    const { preview, list } = await refresh(w.c, w.list.id);
    expect(preview.changes).toMatchObject([{ kind: "to_check", after: null }]);
    expect(row(list, "spaghetti")).toMatchObject({ checked: true, toCheck: true });
  });

  it("a purchase corrected in the pantry: the pantry says what is there", async () => {
    const w = await monday();
    await tick(w.c, w.list, "spaghetti");
    await store(w.c, w.list, "spaghetti", w.pantry.id, g("200"));
    const [lot] = ((await w.c.req("GET", `/pantries/${w.pantry.id}`)).json as PantryDetail).lots;
    expect((await w.c.req("DELETE", `/pantries/${w.pantry.id}/lots/${lot!.id}`)).status).toBe(204);
    await put(w.c, w.cal.id, WED, "dinner", w.pasta, 2);
    expect(row((await refresh(w.c, w.list.id)).list, "spaghetti").topUp).toEqual(g("400"));
  });

  it("a row the pantry now covers stays bought, with its price: it is not «non più necessario»", async () => {
    const w = await monday();
    await tick(w.c, w.list, "spaghetti");
    await store(w.c, w.list, "spaghetti", w.pantry.id, g("500"));
    await put(w.c, w.cal.id, WED, "dinner", await recipe(w.c, input("Riso", 2, "160 g di riso carnaroli")), 2);
    const { preview, list } = await refresh(w.c, w.list.id);
    expect(news(preview).map((x) => x.kind)).toEqual(["add"]);
    expect(row(list, "spaghetti")).toMatchObject({ state: "needed", checked: true, topUp: null });
  });
});

describe("something to top up, and then nothing (spesa.md §8.1)", () => {
  it("the top-up went in the pantry too: «da integrare» goes, and the purchase is not proposed again", async () => {
    const w = await monday();
    await tick(w.c, w.list, "spaghetti");
    await store(w.c, w.list, "spaghetti", w.pantry.id, g("200"));
    await put(w.c, w.cal.id, WED, "dinner", w.pasta, 2);
    const { list } = await refresh(w.c, w.list.id);
    await store(w.c, list, "spaghetti", w.pantry.id, g("200"));
    const preview = (await w.c.req("POST", `/shopping-lists/${list.id}/recalculate`, same(list))).json as Recalculation;
    expect(preview.changes).toMatchObject([{ kind: "top_up_done", before: g("200"), after: null }]);
    const after = row(await apply(w.c, list, preview), "spaghetti");
    expect(after).toMatchObject({ topUp: null, checked: true, state: "needed" });
    expect(after.addedToPantry).not.toBeNull();
  });

  it.each([["in the pantry", true], ["never in the pantry", false]])("the meal it was for is taken away, with the first purchase %s", async (_where, stored) => {
    const w = await monday();
    await tick(w.c, w.list, "spaghetti");
    if (stored) await store(w.c, w.list, "spaghetti", w.pantry.id, g("200"));
    const wed = await put(w.c, w.cal.id, WED, "dinner", w.pasta, 2);
    expect(row((await refresh(w.c, w.list.id)).list, "spaghetti").topUp).toEqual(g("200"));
    expect((await w.c.req("DELETE", `/meals/${wed.id}?expectedVersion=0`)).status).toBe(204);
    const { preview, list } = await refresh(w.c, w.list.id);
    expect(preview.changes).toMatchObject([{ kind: "top_up_done" }]);
    expect(row(list, "spaghetti").topUp).toBeNull();
    // Bought once, and it says where it is: the first purchase can't go in twice.
    expect(row(list, "spaghetti").addedToPantry === null).toBe(!stored);
  });
});

describe("bought and never put in a pantry, as the days go by", () => {
  it.each([["added after Monday went by", TUESDAY], ["added before", SUNDAY]])("the meals gone by ate it: one %s is all to buy", async (_when, at) => {
    const w = await monday({ pantry: false });
    await put(w.c, w.cal.id, WED, "dinner", w.pasta, 2);
    const { list } = await refresh(w.c, w.list.id);
    await tick(w.c, list, "spaghetti");
    clock = at;
    await put(w.c, w.cal.id, THU, "dinner", w.pasta, 2);
    clock = TUESDAY;
    const { preview, list: after } = await refresh(w.c, w.list.id);
    expect(preview.changes).toMatchObject([{ kind: "top_up", after: g("200") }]);
    expect(row(after, "spaghetti").topUp).toEqual(g("200"));
  });

  it.each([
    ["more people than when it was bought", async (w: Awaited<ReturnType<typeof monday>>) => w.c.req("PATCH", `/meals/${w.mon.id}`, { expectedVersion: w.mon.version, servings: 4 })],
    ["another recipe, with twice as much", async (w: Awaited<ReturnType<typeof monday>>) => w.c.req("PATCH", `/meals/${w.mon.id}`, { expectedVersion: w.mon.version, recipeId: (await recipe(w.c, input("Pasta doppia", 2, "400 g di spaghetti"))).id })],
  ])("a meal gone by ate what the calendar says now: %s", async (_what, change) => {
    const w = await monday({ pantry: false });
    await put(w.c, w.cal.id, WED, "dinner", w.pasta, 2);
    const { list } = await refresh(w.c, w.list.id);
    await tick(w.c, list, "spaghetti");
    const res = await change(w);
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    clock = TUESDAY;
    const again = (await w.c.req("POST", `/shopping-lists/${list.id}/recalculate`, same(list))).json as Recalculation;
    expect(again.changes).toMatchObject([{ kind: "top_up", after: g("200") }]);
    await put(w.c, w.cal.id, THU, "dinner", w.pasta, 2);
    const { list: after } = await refresh(w.c, w.list.id);
    expect(row(after, "spaghetti").topUp).toEqual(g("400"));
    // The list still says what it was made for.
    expect(after.selections[0]).toMatchObject({ title: "Pasta in bianco", meal: { id: w.mon.id }, input: { targetYield: null } });
  });

  it("also one that went by before the list took it", async () => {
    const w = await monday({ pantry: false });
    const { list } = { list: w.list };
    await put(w.c, w.cal.id, THU, "dinner", w.pasta, 2);
    await tick(w.c, (await refresh(w.c, list.id)).list, "spaghetti");
    await put(w.c, w.cal.id, TUE, "dinner", w.pasta, 2);
    clock = new Date("2026-12-23T10:00:00.000Z");
    await put(w.c, w.cal.id, SAT, "dinner", w.pasta, 2);
    // Bought 400, eaten 400; Thursday and Saturday need 400.
    expect(row((await refresh(w.c, list.id)).list, "spaghetti").topUp).toEqual(g("400"));
  });

  it("what was bought after a meal went by is not charged with it", async () => {
    const w = await monday({ pantry: false });
    await put(w.c, w.cal.id, WED, "dinner", w.pasta, 2);
    await refresh(w.c, w.list.id);
    clock = TUESDAY;
    // Not bought yet: from Tuesday the row is for Wednesday alone.
    const list = await apply(w.c, await get(w.c, w.list.id), (await w.c.req("POST", `/shopping-lists/${w.list.id}/recalculate`, same(await get(w.c, w.list.id)))).json as Recalculation);
    expect(row(list, "spaghetti").content!.missing).toEqual(g("200"));
    await tick(w.c, list, "spaghetti");
    await put(w.c, w.cal.id, THU, "dinner", w.pasta, 2);
    expect(row((await refresh(w.c, w.list.id)).list, "spaghetti").topUp).toEqual(g("200"));
  });

  it("purchases in two pantries that are not the list's: both count", async () => {
    const w = await monday();
    const [garage, sea] = [await pantryOf(w.c, "Garage"), await pantryOf(w.c, "Mare")];
    await tick(w.c, w.list, "spaghetti");
    await store(w.c, w.list, "spaghetti", garage.id, g("200"));
    await put(w.c, w.cal.id, WED, "dinner", w.pasta, 2);
    const { list } = await refresh(w.c, w.list.id);
    expect(row(list, "spaghetti").topUp).toEqual(g("200"));
    await store(w.c, list, "spaghetti", sea.id, g("200"));
    await put(w.c, w.cal.id, THU, "dinner", w.pasta, 2);
    // Need 600, bought 400.
    expect(row((await refresh(w.c, w.list.id)).list, "spaghetti").topUp).toEqual(g("200"));
  });
});

describe("meals already past", () => {
  /** Monday and Wednesday, all bought and in the pantry; on Tuesday Monday's 200 g are gone. */
  async function tuesday() {
    const w = await monday();
    await put(w.c, w.cal.id, WED, "dinner", w.pasta, 2);
    const { list } = await refresh(w.c, w.list.id);
    await tick(w.c, list, "spaghetti");
    await store(w.c, list, "spaghetti", w.pantry.id, g("400"));
    clock = TUESDAY;
    const cooked = await w.c.req("POST", `/pantries/${w.pantry.id}/inventory-events`, { operationId: op(), type: "consumption", adjustments: [{ ingredientId: row(list, "spaghetti").content!.ingredientId, quantity: g("200") }] });
    expect(cooked.status, JSON.stringify(cooked.json)).toBe(201);
    return { ...w, list: await get(w.c, list.id) };
  }

  it("are not bought again once the pantry went down", async () => {
    const w = await tuesday();
    await put(w.c, w.cal.id, THU, "dinner", w.pasta, 2);
    const { list } = await refresh(w.c, w.list.id);
    // Wednesday and Thursday need 400 g, 200 are there.
    expect(row(list, "spaghetti").topUp).toEqual(g("200"));
    // Monday stays in the list, as history.
    expect(list.selections.map((x) => x.meal!.date)).toEqual([MON, WED, THU]);
  });

  it("change nothing by themselves", async () => {
    const w = await tuesday();
    const res = (await w.c.req("POST", `/shopping-lists/${w.list.id}/recalculate`, same(w.list))).json as Recalculation;
    expect(news(res)).toEqual([]);
    // Nor when someone writes how many they were.
    expect((await w.c.req("PATCH", `/meals/${w.mon.id}`, { expectedVersion: 0, servings: 4 })).status).toBe(200);
    expect(await changesOf(w.c, w.list.id)).toEqual([]);
  });

  /** Monday's ragù needs passata (not bought) and minced meat (bought, with its price); Thursday is new. */
  async function leftBehind() {
    const c = await ctx.account();
    const cal = await calendarOf(c, "me");
    const ragu = await recipe(c, input("Ragù", 2, "300 g di pomodori pelati\n150 g di guanciale"));
    const riso = await recipe(c, input("Riso", 2, "160 g di riso carnaroli"));
    await put(c, cal.id, MON, "dinner", ragu, 2);
    const list = await shop(c, cal.id, { from: MON, to: WED });
    await c.req("POST", `/shopping-lists/${list.id}/items`, { name: "Tovaglioli" });
    const meat = row(list, "guanciale");
    await tick(c, list, "guanciale");
    await c.req("PATCH", `/shopping-lists/${list.id}/items/${meat.id}`, { expectedVersion: meat.version, paidCents: 420 });
    clock = TUESDAY;
    return { c, cal, riso, list };
  }

  it("a row only they needed is proposed to go, in the preview; what was bought, prices and rows by hand stay", async () => {
    const w = await leftBehind();
    await put(w.c, w.cal.id, WED, "dinner", w.riso, 2);
    const preview = await previewOf(w.c, w.list.id);
    expect(news(preview).map((x) => [x.kind, x.name])).toEqual([
      ["add", "riso carnaroli"],
      ["remove", "pomodori pelati"],
    ]);
    // Until one says so, it is there.
    expect(row(await get(w.c, w.list.id), "pelati")).toBeTruthy();
    const after = await apply(w.c, await get(w.c, w.list.id), preview);
    expect(row(after, "pelati")).toBeUndefined();
    expect(row(after, "guanciale")).toMatchObject({ state: "needed", checked: true, paidCents: 420, topUp: null });
    expect(row(after, "tovaglioli")).toBeTruthy();
    expect(after.selections.map((x) => x.title)).toEqual(["Ragù", "Riso"]);
  });

  it("adding days gives a row shared with a meal gone by the right amount at once", async () => {
    const w = await monday({ pantry: false });
    await put(w.c, w.cal.id, WED, "dinner", w.pasta, 2);
    const { list } = await refresh(w.c, w.list.id);
    expect(row(list, "spaghetti").content!.required).toEqual(g("400"));
    clock = TUESDAY;
    await put(w.c, w.cal.id, THU, "dinner", await recipe(w.c, input("Riso", 2, "160 g di riso carnaroli")), 2);
    const after = await shop(w.c, w.cal.id, { from: THU, to: THU, listId: list.id }, 200);
    expect(row(after, "spaghetti").content!.required).toEqual(g("200"));
  });

  it("adding days, which has no preview, takes nothing away", async () => {
    const w = await leftBehind();
    await put(w.c, w.cal.id, THU, "dinner", w.riso, 2);
    const after = await shop(w.c, w.cal.id, { from: THU, to: THU, listId: w.list.id }, 200);
    expect(row(after, "pelati").content!.required).toEqual(g("300"));
    expect(row(after, "riso")).toBeTruthy();
    expect(row(after, "guanciale")).toMatchObject({ state: "needed", checked: true, paidCents: 420 });
  });
});

describe("the people of a meal, and «Annulla»", () => {
  it("guests and absences change the amounts of a meal that follows the table", async () => {
    const w = await houseOf(await ctx.account(), await ctx.account());
    const pasta = await recipe(w.bianca, input("Pasta di casa", 2, "200 g di spaghetti"), "public");
    const meal = await put(w.bianca, w.cal.id, MON, "dinner", pasta);
    expect(meal).toMatchObject({ servings: 2, followTable: true });
    const list = await shop(w.bianca, w.cal.id, { from: MON, to: MON });

    expect((await w.bianca.req("POST", `/meals/${meal.id}/guests`, { name: "Marta" })).status).toBe(201);
    expect(await changesOf(w.giulia, list.id)).toMatchObject([{ kind: "servings", before: 2, after: 3 }]);
    expect(row((await refresh(w.giulia, list.id)).list, "spaghetti").content!.required).toEqual(g("300"));

    expect((await w.giulia.req("PUT", `/meals/${meal.id}/table/me`, { present: false })).status).toBe(200);
    const guest = ((await w.bianca.req("GET", `/calendars/${w.cal.id}/days?from=${MON}&to=${MON}`)).json.days[0].meals[0] as Meal).table!.guests[0]!;
    expect((await w.bianca.req("DELETE", `/meals/${meal.id}/guests/${guest.id}`)).status).toBeLessThan(300);
    expect(await changesOf(w.bianca, list.id)).toMatchObject([{ kind: "servings", before: 3, after: 1 }]);
    expect(row((await refresh(w.bianca, list.id)).list, "spaghetti").content!.required).toEqual(g("100"));
  });

  it("a meal deleted and brought back: no news before the update, «un pasto nuovo» after it, never twice", async () => {
    const w = await monday();
    const wed = await put(w.c, w.cal.id, WED, "dinner", w.pasta, 2);
    await refresh(w.c, w.list.id);
    const remove = async (version: number) => expect((await w.c.req("DELETE", `/meals/${wed.id}?expectedVersion=${version}`)).status).toBe(204);
    const undo = async () => expect((await w.c.req("POST", `/meals/${wed.id}/restore`)).status).toBe(200);
    await remove(0);
    expect((await changesOf(w.c, w.list.id)).map((x) => x.kind)).toEqual(["removed"]);
    await undo();
    expect(await changesOf(w.c, w.list.id)).toEqual([]);

    const { version } = (await w.c.req("GET", `/calendars/${w.cal.id}/days?from=${WED}&to=${WED}`)).json.days[0].meals[0] as Meal;
    await remove(version);
    expect(row((await refresh(w.c, w.list.id)).list, "spaghetti").content!.required).toEqual(g("200"));
    await undo();
    expect((await changesOf(w.c, w.list.id)).map((x) => x.kind)).toEqual(["added"]);
    expect(row((await refresh(w.c, w.list.id)).list, "spaghetti").content!.required).toEqual(g("400"));
  });
});

describe("the version of before writes the list, then this one comes back (docs/deploy.md)", () => {
  /** What the old recalculation does: the same recipes, written without the columns it doesn't know. */
  async function oldRecalculation(listId: string) {
    const rows = await ctx.db.select().from(s.listRecipeSelections).where(eq(s.listRecipeSelections.listId, listId));
    await ctx.db.execute(sql`delete from list_recipe_selections where list_id = ${listId}`);
    for (const r of rows)
      await ctx.db.execute(sql`insert into list_recipe_selections (list_id, position, recipe_id, recipe_version_id, title, input) values (${listId}, ${r.position}, ${r.recipeId}, ${r.recipeVersionId}, ${r.title}, ${JSON.stringify(r.input)}::jsonb)`);
    await ctx.db.execute(sql`update shopping_lists set version = version + 1 where id = ${listId}`);
  }

  it("finds the meals again when there is one way only", async () => {
    const w = await monday();
    const riso = await recipe(w.c, input("Riso", 2, "160 g di riso carnaroli"));
    const wed = await put(w.c, w.cal.id, WED, "dinner", riso, 3);
    await refresh(w.c, w.list.id);
    await oldRecalculation(w.list.id);
    const list = await get(w.c, w.list.id);
    expect(list.calendar!.changes).toEqual([]);
    expect(list.selections.map((x) => x.meal?.id)).toEqual([w.mon.id, wed.id]);
    // For other people it can't be the one of the list: it is new.
    const thu = await put(w.c, w.cal.id, THU, "dinner", w.pasta, 3);
    const { list: after } = await refresh(w.c, w.list.id);
    expect(after.selections.map((x) => x.meal?.id)).toEqual([w.mon.id, wed.id, thu.id]);
    expect(row(after, "spaghetti").content!.required).toEqual(g("500"));
    expect(row(after, "riso").content!.required).toEqual(g("240"));
  });

  it("asks when it can't tell, and never adds a meal twice by itself", async () => {
    const w = await monday();
    await oldRecalculation(w.list.id);
    const thu = await put(w.c, w.cal.id, THU, "dinner", w.pasta, 2);
    // Two meals of the same recipe, one recipe in the list: which one is it for?
    const changes = await changesOf(w.c, w.list.id);
    expect(changes).toMatchObject([
      { kind: "unclear", meal: { id: w.mon.id } },
      { kind: "unclear", meal: { id: thu.id } },
    ]);
    const ask = (body?: unknown) => w.c.req("POST", `/shopping-lists/${w.list.id}/recalculate-from-calendar`, body);
    expect((await ask()).status).toBe(422);
    // More meals than recipes: it can't be.
    expect((await ask({ listedMealIds: [w.mon.id, thu.id] })).status).toBe(422);
    // «Fai la spesa» does not add them either: the list has to be asked first.
    expect((await w.c.req("GET", `/calendars/${w.cal.id}/shopping-list/preview?from=${MON}&to=${THU}&listId=${w.list.id}`)).json.mealCount).toBe(0);

    const answered = await ask({ listedMealIds: [w.mon.id] });
    expect(answered.status, JSON.stringify(answered.json)).toBe(201);
    const after = await apply(w.c, await get(w.c, w.list.id), answered.json as Recalculation);
    expect(after.selections.map((x) => x.meal?.id)).toEqual([w.mon.id, thu.id]);
    expect(row(after, "spaghetti").content!.required).toEqual(g("400"));
    expect(after.calendar!.changes).toEqual([]);
  });

  it("the answer about one recipe doesn't double the others, found again by themselves", async () => {
    const w = await monday();
    const riso = await recipe(w.c, input("Riso", 2, "160 g di riso carnaroli"));
    const wed = await put(w.c, w.cal.id, WED, "dinner", riso, 3);
    await refresh(w.c, w.list.id);
    await oldRecalculation(w.list.id);
    const thu = await put(w.c, w.cal.id, THU, "dinner", w.pasta, 2);
    const unclear = (await changesOf(w.c, w.list.id)).filter((x) => x.kind === "unclear").map((x) => x.meal.id);
    expect(unclear).toEqual([w.mon.id, thu.id]);
    const answered = await w.c.req("POST", `/shopping-lists/${w.list.id}/recalculate-from-calendar`, { listedMealIds: [w.mon.id] });
    expect(answered.status, JSON.stringify(answered.json)).toBe(201);
    const after = await apply(w.c, await get(w.c, w.list.id), answered.json as Recalculation);
    expect(after.selections.map((x) => x.meal?.id).sort()).toEqual([w.mon.id, wed.id, thu.id].sort());
    expect(row(after, "riso").content!.required).toEqual(g("240"));
    expect(row(after, "spaghetti").content!.required).toEqual(g("400"));
    expect(after.calendar!.changes).toEqual([]);
  });

  it("one meal on purpose in two lists, both written by the old version: each still updates", async () => {
    const w = await monday();
    const other = await shop(w.c, w.cal.id, { from: MON, to: SAT, includeListedMealIds: [w.mon.id] });
    await oldRecalculation(w.list.id);
    await oldRecalculation(other.id);
    // Both find it again; the first to be written takes it, and the other keeps its recipe on its own.
    for (const id of [w.list.id, other.id]) expect((await get(w.c, id)).selections[0]!.meal?.id).toBe(w.mon.id);
    for (const id of [w.list.id, other.id]) {
      const list = await get(w.c, id);
      const preview = (await w.c.req("POST", `/shopping-lists/${id}/recalculate`, same(list))).json as Recalculation;
      const after = await apply(w.c, list, preview);
      expect(after.selections.map((x) => x.meal?.id)).toEqual([id === w.list.id ? w.mon.id : undefined]);
      expect(row(after, "spaghetti").content!.required).toEqual(g("200"));
    }
  });

  it("an answer another list could give too: the preview it makes can be applied", async () => {
    const w = await monday();
    const wed = await put(w.c, w.cal.id, WED, "dinner", w.pasta, 2);
    const other = await shop(w.c, w.cal.id, { from: WED, to: WED });
    await oldRecalculation(w.list.id);
    await oldRecalculation(other.id);
    expect((await changesOf(w.c, w.list.id)).map((x) => x.meal.id)).toEqual([w.mon.id, wed.id]);
    const answered = await w.c.req("POST", `/shopping-lists/${w.list.id}/recalculate-from-calendar`, { listedMealIds: [wed.id] });
    expect(answered.status, JSON.stringify(answered.json)).toBe(201);
    const after = await apply(w.c, await get(w.c, w.list.id), answered.json as Recalculation);
    expect(after.selections.map((x) => x.meal?.id)).toContain(wed.id);
  });

  it("the meals of a list that lost them are not bought again by another list", async () => {
    const w = await monday();
    await oldRecalculation(w.list.id);
    const days = `/calendars/${w.cal.id}/shopping-list/preview?from=${MON}&to=${SAT}`;
    expect((await w.c.req("GET", days)).json).toMatchObject({ mealCount: 0, alreadyListed: [{ meal: { id: w.mon.id }, lists: [{ id: w.list.id }] }] });
    expect((await w.c.req("GET", days)).json.alreadyListed[0].unsure).toBeUndefined();
    // Two meals, one recipe: it may be either, and the preview says so.
    const thu = await put(w.c, w.cal.id, THU, "dinner", w.pasta, 2);
    const unsure = (await w.c.req("GET", days)).json;
    expect(unsure.mealCount).toBe(0);
    expect(unsure.alreadyListed).toMatchObject([w.mon, thu].map((m) => ({ meal: { id: m.id }, lists: [{ id: w.list.id }], unsure: true })));
    expect((await w.c.req("POST", `/calendars/${w.cal.id}/shopping-list`, { from: MON, to: SAT })).status).toBe(422);
    const other = await shop(w.c, w.cal.id, { from: MON, to: SAT, includeListedMealIds: [thu.id] });
    expect(other.selections.map((x) => x.meal?.id)).toEqual([thu.id]);
    // Now Thursday is taken, so the first list knows its own.
    expect((await get(w.c, w.list.id)).selections.map((x) => x.meal?.id)).toEqual([w.mon.id]);
  });

  it("the meal has another recipe now: the old one stays without a meal, and the list says so once", async () => {
    const w = await monday();
    await oldRecalculation(w.list.id);
    const riso = await recipe(w.c, input("Riso", 2, "160 g di riso carnaroli"));
    const changed = await w.c.req("PATCH", `/meals/${w.mon.id}`, { expectedVersion: 0, recipeId: riso.id });
    expect(changed.status, JSON.stringify(changed.json)).toBe(200);
    expect(await changesOf(w.c, w.list.id)).toMatchObject([{ kind: "added", meal: { id: w.mon.id } }, { kind: "alone", meal: { title: "Pasta in bianco" } }]);
    const { list } = await refresh(w.c, w.list.id);
    expect(list.selections.map((x) => [x.title, x.meal?.id ?? null])).toEqual([["Pasta in bianco", null], ["Riso", w.mon.id]]);
    expect(list.calendar!.changes).toEqual([]);
  });

  it("a recipe added by hand is not mistaken for a new meal of the same recipe", async () => {
    const w = await monday();
    const riso = await recipe(w.c, input("Riso", 2, "160 g di riso carnaroli"));
    const byHand = { ...same(w.list), recipes: [...same(w.list).recipes, { recipeVersionId: riso.shownVersion.id, mealId: null }] };
    const list = await apply(w.c, w.list, (await w.c.req("POST", `/shopping-lists/${w.list.id}/recalculate`, byHand)).json as Recalculation);
    await put(w.c, w.cal.id, THU, "dinner", riso, 2);
    expect(await changesOf(w.c, list.id)).toMatchObject([{ kind: "added", meal: { title: "Riso" } }]);
    expect(row((await refresh(w.c, list.id)).list, "riso").content!.required).toEqual(g("320"));
  });

  it("a personal list the old version took into the house shows nothing of the personal calendar", async () => {
    const w = await houseOf(await ctx.account(), await ctx.account());
    const mine = await calendarOf(w.bianca, "me");
    const pasta = await recipe(w.bianca, input("Pasta di casa", 2, "200 g di spaghetti"), "public");
    const meal = await put(w.bianca, mine.id, MON, "dinner", pasta, 2);
    await put(w.bianca, mine.id, TUE, "dinner", "cena segreta");
    const list = await shop(w.bianca, mine.id, { from: MON, to: SAT });
    // The old «Porta in casa»: the owner changes, the columns it doesn't know stay.
    await ctx.db.execute(sql`update shopping_lists set owner_principal_id = null, house_id = ${w.house.id}, version = version + 1 where id = ${list.id}`);
    await put(w.bianca, mine.id, WED, "dinner", pasta, 6);

    for (const c of [w.giulia, w.bianca]) {
      const seen = await get(c, list.id);
      expect(seen).toMatchObject({ calendar: null, freeEntries: [] });
      expect(seen.selections.map((x) => x.meal)).toEqual([null]);
      // Without the row's own timestamps: on the real 23/12/2026 they contain WED too.
      const shown = JSON.stringify(seen, (key, value: unknown) => (key.endsWith("At") ? undefined : value));
      for (const secret of ["cena segreta", meal.id, mine.id, WED]) expect(shown).not.toContain(secret);
      expect((await c.req("POST", `/shopping-lists/${list.id}/recalculate-from-calendar`)).status).toBe(422);
    }
    // A list of the house like any other: it recalculates, and takes the meals of the house calendar.
    const now = await get(w.giulia, list.id);
    const again = await apply(w.giulia, now, (await w.giulia.req("POST", `/shopping-lists/${list.id}/recalculate`, same(now))).json as Recalculation);
    expect(again.calendar).toBeNull();
    const [stored] = await ctx.db.select().from(s.shoppingLists).where(eq(s.shoppingLists.id, list.id));
    expect(stored).toMatchObject({ calendarId: null, planDays: [], freeEntries: [] });
  });

  it("…and can take the meals of the house, before any recalculation", async () => {
    const w = await houseOf(await ctx.account(), await ctx.account());
    const mine = await calendarOf(w.bianca, "me");
    const pasta = await recipe(w.bianca, input("Pasta di casa", 2, "200 g di spaghetti"), "public");
    await put(w.bianca, mine.id, MON, "dinner", pasta, 2);
    await put(w.bianca, mine.id, TUE, "dinner", "cena segreta");
    const list = await shop(w.bianca, mine.id, { from: MON, to: SAT });
    await ctx.db.execute(sql`update shopping_lists set owner_principal_id = null, house_id = ${w.house.id}, version = version + 1 where id = ${list.id}`);
    const thu = await put(w.giulia, w.cal.id, THU, "dinner", pasta, 2);
    const after = await shop(w.giulia, w.cal.id, { from: THU, to: THU, listId: list.id }, 200);
    expect(after.calendar).toMatchObject({ id: w.cal.id, days: [THU] });
    expect(after.freeEntries).toEqual([]);
    expect(after.selections.map((x) => x.meal?.id ?? null)).toEqual([null, thu.id]);
  });
});

describe("two things at once", () => {
  /** Resolves once some query of this database waits for a lock. */
  async function someoneWaits() {
    for (let i = 0; i < 100; i++) {
      const [r] = await ctx.db.execute<{ n: number }>(sql`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`);
      if (r!.n > 0) return;
      await new Promise((done) => setTimeout(done, 20));
    }
    throw new Error("nessuna query in attesa");
  }

  it("the nightly cleanup takes the meals in the order a list does", async () => {
    const w = await monday();
    const [first, second] = [w.mon.id, (await put(w.c, w.cal.id, WED, "dinner", w.pasta, 2)).id].sort();
    // The later one is the first in the table, so a scan would lock it first.
    await ctx.db.execute(sql`update meals set deleted_at = '2026-12-01' where id = ${second!}`);
    await ctx.db.execute(sql`update meals set deleted_at = '2026-12-01' where id = ${first!}`);
    let cleaning: Promise<unknown> | undefined;
    await ctx.db.transaction(async (tx) => {
      await tx.execute(sql`select id from meals where id = ${first!} for key share`);
      cleaning = runRetention(ctx.db, { SESSION_IDLE_DAYS: 30, ACCOUNT_IDLE_DAYS: 365 }, SUNDAY);
      cleaning.catch(() => {});
      await someoneWaits();
      // Waiting for the first, it holds nothing after it.
      expect(await tx.execute(sql`select id from meals where id = ${second!} for key share nowait`)).toHaveLength(1);
    });
    await cleaning;
    expect(await ctx.db.select().from(s.meals).where(eq(s.meals.calendarId, w.cal.id))).toEqual([]);
  });

  it("a meal deleted for good while its list is written: they queue, no deadlock", async () => {
    const w = await monday();
    const [sel] = await ctx.db.select().from(s.listRecipeSelections).where(eq(s.listRecipeSelections.listId, w.list.id));
    let writing: Promise<void> | undefined;
    await ctx.db.transaction(async (tx) => {
      // What the nightly cleanup does: the meal's row first, then «set null» on the recipes of the lists.
      await tx.execute(sql`select id from meals where id = ${w.mon.id} for update`);
      writing = ctx.db.transaction(async (other) => {
        await writeSelections(other, w.list.id, { selections: [{ position: 0, recipeId: sel!.recipeId, recipeVersionId: sel!.recipeVersionId, title: sel!.title, input: sel!.input as never, meal: { id: w.mon.id, version: 0, servings: 2 } }] } as never);
      });
      writing.catch(() => {});
      await someoneWaits();
      await tx.delete(s.meals).where(eq(s.meals.id, w.mon.id));
    });
    await writing;
    const [after] = await ctx.db.select().from(s.listRecipeSelections).where(eq(s.listRecipeSelections.listId, w.list.id));
    expect(after).toMatchObject({ mealId: null, mealVersion: 0 });
  });

  it("a tick on its way while the list is written: it is waited for, and what was bought is topped up", async () => {
    const w = await monday({ pantry: false });
    await put(w.c, w.cal.id, WED, "dinner", w.pasta, 2);
    const spaghetti = row(w.list, "spaghetti").id;
    let adding!: Promise<ShoppingList>;
    await ctx.db.transaction(async (tx) => {
      await tx.update(s.shoppingItems).set({ checked: true }).where(eq(s.shoppingItems.id, spaghetti));
      adding = shop(w.c, w.cal.id, { from: MON, to: SAT, listId: w.list.id }, 200);
      await new Promise((done) => setTimeout(done, 700));
    });
    expect(row(await adding, "spaghetti")).toMatchObject({ checked: true, topUp: g("200") });
  });

  it("adding meals while the pantry changes: 409, and the list stays as it was", async () => {
    const w = await monday();
    await put(w.c, w.cal.id, WED, "dinner", w.pasta, 2);
    let adding: ReturnType<Client["req"]> | undefined;
    await ctx.db.transaction(async (tx) => {
      // The request has done its sums and waits for the calendar.
      await tx.execute(sql`select id from calendars where id = ${w.cal.id} for update`);
      adding = w.c.req("POST", `/calendars/${w.cal.id}/shopping-list`, { from: WED, to: WED, listId: w.list.id });
      await someoneWaits();
      await ctx.db.execute(sql`update pantries set version = version + 1 where id = ${w.pantry.id}`);
    });
    const res = await adding!;
    expect([res.status, res.json.error.code]).toEqual([409, "VERSION_CONFLICT"]);
    expect(res.json.error.message).toContain("dispensa");
    expect((await get(w.c, w.list.id)).version).toBe(w.list.version);
  });
});

describe("near midnight in Rome", () => {
  it.each([
    // 00:30 of Wednesday 15 July, still the 14th in UTC and at any hour west of Rome.
    ["summer", "2026-07-14T22:30:00.000Z", "2026-07-14", "2026-07-15", "2026-07-16", "Spesa di mercoledì"],
    // 23:30 of Tuesday 14 July: the 15th has not come yet.
    ["summer, before midnight", "2026-07-14T21:30:00.000Z", "2026-07-13", "2026-07-14", "2026-07-15", "Spesa di martedì"],
    // 00:30 of Monday 21 December, one hour from UTC and not two.
    ["winter", "2026-12-20T23:30:00.000Z", "2026-12-20", "2026-12-21", "2026-12-22", "Spesa di lunedì"],
    ["winter, before midnight", "2026-12-20T22:30:00.000Z", "2026-12-19", "2026-12-20", "2026-12-21", "Spesa di domenica"],
  ])("%s: today is the day in Rome", async (_name, instant, yesterday, today, tomorrow, name) => {
    clock = new Date(instant);
    const c = await ctx.account();
    const cal = await calendarOf(c, "me");
    const pasta: RecipeDetail = await recipe(c, input("Pasta in bianco", 2, "200 g di spaghetti"));
    await put(c, cal.id, yesterday, "dinner", pasta, 2);
    await put(c, cal.id, today, "dinner", pasta, 2);
    await put(c, cal.id, tomorrow, "dinner", pasta, 2);
    expect((await c.req("POST", `/calendars/${cal.id}/shopping-list`, { from: yesterday, to: today })).status).toBe(422);
    const list = await shop(c, cal.id, { from: today, to: tomorrow });
    expect(list).toMatchObject({ name, calendar: { days: [today, tomorrow], changes: [] } });
    expect(row(list, "spaghetti").content!.required).toEqual(g("400"));
    const [stored] = await ctx.db.execute<{ d: string }>(sql`select array_to_string(plan_days, ',') as d from shopping_lists where id = ${list.id}`);
    expect(stored!.d).toBe(`${today},${tomorrow}`);
    // An hour later, or the day after: today's dinner counts until midnight in Rome, then it is past.
    const before = (await c.req("POST", `/shopping-lists/${list.id}/recalculate`, same(list))).json as Recalculation;
    expect(before.changes).toEqual([]);
    clock = new Date(clock.getTime() + 24 * 3_600_000);
    const after = (await c.req("POST", `/shopping-lists/${list.id}/recalculate`, same(list))).json as Recalculation;
    expect(after.changes).toMatchObject([{ kind: "update", before: g("400"), after: g("200") }]);
  });
});
