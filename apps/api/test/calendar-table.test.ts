import type { CalendarDays, CalendarSummary, HouseDetail, HouseInviteCreated, Meal, RecipeDetail, RecipeInput } from "@boh/contracts";
import { addDays, parseIngredientsText, parseStepsText, zonedDate } from "@boh/domain";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runRetention } from "../src/jobs/retention.ts";
import { Client, createTestContext } from "./harness.ts";

/**
 * Step 3 of docs/algoritmi/calendario.md §14: «A tavola», «Non ci sono» and the guests (§6,
 * condivisione.md §7.1, §7.3). Who is at the table, people that follow it, «Non ci sono» as an
 * idempotent value that never conflicts, guests whose needs only their writer sees, the warning
 * with the two-person rule, no one else's constraints in any JSON, and the cleanup of guests'
 * needs. The access matrix of the new routes is in houses-access.test.ts.
 */

let ctx: Awaited<ReturnType<typeof createTestContext>>;
let guancialeId: string;
let corianderId: string;
beforeAll(async () => {
  ctx = await createTestContext({ catalog: true });
  const c = new Client(ctx.app);
  const find = async (q: string) => ((await c.req("GET", `/ingredients/suggest?q=${encodeURIComponent(q)}`)).json.items as Array<{ id: string; name: string }>).find((i) => i.name === q)!.id;
  guancialeId = await find("guanciale");
  corianderId = await find("coriandolo");
});
afterAll(async () => {
  await ctx.dispose();
});

const today = () => zonedDate(new Date());
const day = (n: number) => addDays(today(), n);

/** A recipe with eggs: «uova» is an allergen of the fourteen. */
function eggs(title: string): RecipeInput {
  return {
    title,
    description: null,
    yield: { raw: "4 persone", kind: "servings", value: "4" },
    times: { prepMinutes: 10, cookMinutes: 20, restMinutes: null, activeMinutes: null, totalMinutes: 30, totalIsDerived: false },
    difficulty: "easy",
    categories: [],
    occasions: [],
    attributes: [],
    ingredients: parseIngredientsText("320 g di spaghetti\n4 uova\n150 g di guanciale"),
    steps: parseStepsText("Cuocete la pasta."),
  };
}

async function calendars(c: Client): Promise<CalendarSummary[]> {
  return (await c.req("GET", "/calendars")).json.items as CalendarSummary[];
}

async function daysOf(c: Client, calendarId: string, from = day(-3), to = day(6)): Promise<CalendarDays> {
  const res = await c.req("GET", `/calendars/${calendarId}/days?from=${from}&to=${to}`);
  expect(res.status, JSON.stringify(res.json)).toBe(200);
  return res.json as CalendarDays;
}

/** Casa Milano: Bianca (admin), Giulia and, if asked, Marco. */
async function house(withMarco = true) {
  const bianca = await ctx.account();
  const giulia = await ctx.account();
  const marco = await ctx.account();
  const h = (await bianca.req("POST", "/houses", { name: "Casa Milano", displayName: "Bianca" })).json as HouseDetail;
  const { token } = (await bianca.req("POST", `/houses/${h.id}/invites`, { maxUses: 5 })).json as HouseInviteCreated;
  const g = (await giulia.req("POST", "/houses/join", { token, displayName: "Giulia" })).json as HouseDetail;
  const m = withMarco ? ((await marco.req("POST", "/houses/join", { token, displayName: "Marco" })).json as HouseDetail) : null;
  const cal = (await calendars(bianca)).find((c) => c.owner.kind === "house")!;
  // A recipe with eggs and guanciale, Bianca's, shared with the house.
  const r = (await bianca.req("POST", "/recipes", eggs("Carbonara di casa"))).json as RecipeDetail;
  expect((await bianca.req("PUT", `/houses/${h.id}/recipe-shares/${r.id}`)).status).toBe(200);
  return { bianca, giulia, marco, house: h, token, cal, recipeId: r.id, ids: { bianca: h.me.memberId, giulia: g.me.memberId, marco: m?.me.memberId ?? null } };
}
type House = Awaited<ReturnType<typeof house>>;

async function addRecipe(w: House, c: Client, date = day(1), servings: number | null = null) {
  const res = await c.req("POST", `/calendars/${w.cal.id}/meals`, { kind: "recipe", date, slot: "dinner", recipeId: w.recipeId, servings });
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  return res.json as Meal;
}

const read = async (c: Client, id: string, calendarId: string, date: string) =>
  (await daysOf(c, calendarId, date, date)).days[0]!.meals.find((m) => m.id === id)!;
const names = (people: Array<{ name: string }>) => people.map((p) => p.name);

describe("who is at the table, and people that follow it (§3.3, §6)", () => {
  it("starts with everyone in the house, and a meal without a number follows the table", async () => {
    const w = await house();
    const meal = await addRecipe(w, w.giulia);
    expect(meal).toMatchObject({ servings: 3, followTable: true });
    expect(names(meal.table!.present)).toEqual(["Bianca", "Giulia", "Marco"]);
    expect(meal.table!.present.find((p) => p.name === "Giulia")!.me).toBe(true);
    expect(meal.table).toMatchObject({ absent: [], guests: [], size: 3 });
    // A number by hand doesn't follow.
    const byHand = await addRecipe(w, w.giulia, day(2), 5);
    expect(byHand).toMatchObject({ servings: 5, followTable: false });
    // The personal calendar has no table.
    const mine = (await calendars(w.giulia)).find((c) => c.owner.kind === "me")!;
    const own = (await w.giulia.req("POST", `/calendars/${mine.id}/meals`, { kind: "free", date: day(1), slot: "lunch", text: "da mamma" })).json as Meal;
    expect(own.table).toBeNull();
    expect(own.warning).toBeNull();
  });

  it("changes by hand detach the people; «Segui chi è a tavola» attaches them again", async () => {
    const w = await house();
    const meal = await addRecipe(w, w.bianca);
    const hand = await w.bianca.req("PATCH", `/meals/${meal.id}`, { expectedVersion: 0, servings: 6 });
    expect(hand.json).toMatchObject({ servings: 6, followTable: false });
    await w.giulia.req("PUT", `/meals/${meal.id}/table/me`, { present: false });
    expect((await read(w.bianca, meal.id, w.cal.id, day(1))).servings).toBe(6);
    const back = await w.bianca.req("PATCH", `/meals/${meal.id}`, { expectedVersion: 1, followTable: true });
    expect(back.json).toMatchObject({ servings: 2, followTable: true, version: 2 });
    // Both at once, or on a free meal, or in the personal calendar: 422.
    expect((await w.bianca.req("PATCH", `/meals/${meal.id}`, { expectedVersion: 2, servings: 3, followTable: true })).status).toBe(422);
    const free = (await w.bianca.req("POST", `/calendars/${w.cal.id}/meals`, { kind: "free", date: day(1), slot: "lunch", text: "pizza fuori" })).json as Meal;
    expect((await w.bianca.req("PATCH", `/meals/${free.id}`, { expectedVersion: 0, followTable: true })).status).toBe(422);
    const mine = (await calendars(w.bianca)).find((c) => c.owner.kind === "me")!;
    const own = (await w.bianca.req("POST", `/calendars/${mine.id}/meals`, { kind: "recipe", date: day(1), slot: "dinner", recipeId: w.recipeId })).json as Meal;
    expect((await w.bianca.req("PATCH", `/meals/${own.id}`, { expectedVersion: 0, followTable: true })).status).toBe(422);
  });

  it("counts who joins from today, and who leaves up to their last day; a meal already past doesn't change", async () => {
    const w = await house(false);
    // Bianca and Giulia have lived there for a week.
    await ctx.db.execute(sql`update house_members set joined_at = joined_at - interval '7 days' where house_id = ${w.house.id}`);
    const past = await addRecipe(w, w.bianca, day(-1));
    const now = await addRecipe(w, w.bianca, day(0));
    const next = await addRecipe(w, w.bianca, day(3));
    expect([past.servings, now.servings, next.servings]).toEqual([2, 2, 2]);
    expect((await w.marco.req("POST", "/houses/join", { token: w.token, displayName: "Marco" })).status).toBe(200);
    const after = async () => Promise.all([past, now, next].map((m) => read(w.bianca, m.id, w.cal.id, m.date)));
    expect((await after()).map((m) => m.servings)).toEqual([2, 3, 3]);
    // Marco isn't at yesterday's table: he joined today.
    expect(names((await after())[0]!.table!.present)).toEqual(["Bianca", "Giulia"]);
    expect((await w.marco.req("POST", `/houses/${w.house.id}/leave`, {})).status).toBe(200);
    // Today he still counts, «(non è più in casa)»; from tomorrow on he doesn't.
    const left = await after();
    expect(left.map((m) => m.servings)).toEqual([2, 3, 2]);
    expect(left[1]!.table!.present.find((p) => p.name === "Marco")).toMatchObject({ inHouse: false });
    // Deleting the account takes Giulia off every open table at once.
    expect((await w.giulia.req("DELETE", "/me/data", { confirm: true })).status).toBe(204);
    expect((await after()).map((m) => m.servings)).toEqual([2, 2, 1]);
  });
});

describe("a meal already eaten, and coming back to the house (§3.3, §6)", () => {
  it("changes its people when its own table changes, though joining and leaving don't touch it", async () => {
    const w = await house(false);
    await ctx.db.execute(sql`update house_members set joined_at = joined_at - interval '7 days' where house_id = ${w.house.id}`);
    const past = await addRecipe(w, w.bianca, day(-1));
    expect(past.servings).toBe(2);
    // Yesterday Giulia wasn't there after all, and Luca came: still in the write window.
    expect((await w.giulia.req("PUT", `/meals/${past.id}/table/me`, { present: false })).json).toMatchObject({ servings: 1, followTable: true });
    expect((await w.bianca.req("POST", `/meals/${past.id}/guests`, { name: "Luca" })).json).toMatchObject({ servings: 2 });
    // A copy into the past starts with everyone at the table and no guests.
    const next = await addRecipe(w, w.bianca, day(2));
    await w.bianca.req("POST", `/meals/${next.id}/guests`, { name: "Sara" });
    const copy = await w.bianca.req("POST", `/meals/${next.id}/copy`, { date: day(-2), slot: "lunch" });
    expect(copy.json).toMatchObject({ servings: 2, followTable: true });
    expect(copy.json.table.size).toBe(2);
  });

  it("forgets the «Non ci sono» after the day one leaves, so coming back is joining anew", async () => {
    const w = await house(false);
    const friday = await addRecipe(w, w.bianca, day(3));
    await w.giulia.req("PUT", `/meals/${friday.id}/table/me`, { present: false });
    expect((await read(w.bianca, friday.id, w.cal.id, day(3))).servings).toBe(1);
    expect((await w.giulia.req("POST", `/houses/${w.house.id}/leave`, {})).status).toBe(200);
    expect((await w.giulia.req("POST", "/houses/join", { token: w.token, displayName: "Giulia" })).status).toBe(200);
    const back = await read(w.bianca, friday.id, w.cal.id, day(3));
    expect(back.servings).toBe(2);
    expect(names(back.table!.present)).toEqual(["Bianca", "Giulia"]);
    expect(back.table!.absent).toEqual([]);
  });
});

describe("«Non ci sono» (§6, §10)", () => {
  it("is a value: twice is once, and it never touches the meal's version", async () => {
    const w = await house();
    const meal = await addRecipe(w, w.bianca);
    for (let i = 0; i < 2; i++) {
      const res = await w.giulia.req("PUT", `/meals/${meal.id}/table/me`, { present: false });
      expect(res.status).toBe(200);
      expect(res.json).toMatchObject({ servings: 2, version: 0 });
      expect(names(res.json.table.absent)).toEqual(["Giulia"]);
    }
    // Bianca, who loaded the meal at version 0, saves her note: no conflict.
    expect((await w.bianca.req("PATCH", `/meals/${meal.id}`, { expectedVersion: 0, note: "compro io il pesce" })).status).toBe(200);
    for (let i = 0; i < 2; i++) expect((await w.giulia.req("PUT", `/meals/${meal.id}/table/me`, { present: true })).json).toMatchObject({ servings: 3, version: 1 });
  });

  it("can be said for anyone in the house, and between two people the last one wins, without errors", async () => {
    const w = await house();
    const meal = await addRecipe(w, w.bianca);
    const calls = Array.from({ length: 10 }, (_, i) => (i % 2 ? w.bianca : w.marco).req("PUT", `/meals/${meal.id}/table/${w.ids.giulia}`, { present: i % 3 === 0 }));
    const results = await Promise.all(calls);
    expect(results.map((r) => r.status)).toEqual(Array(10).fill(200));
    const now = await read(w.bianca, meal.id, w.cal.id, day(1));
    expect(now.version).toBe(0);
    expect(now.servings).toBe(now.table!.size);
    // The last word settles it.
    expect((await w.marco.req("PUT", `/meals/${meal.id}/table/${w.ids.giulia}`, { present: false })).json.servings).toBe(2);
  });

  it("answers 404 for a member of another house, a personal meal or a bad id; 422 for who wasn't in that day", async () => {
    const w = await house(false);
    const other = await house(false);
    const meal = await addRecipe(w, w.bianca, day(-1));
    expect((await w.bianca.req("PUT", `/meals/${meal.id}/table/${other.ids.giulia}`, { present: false })).status).toBe(404);
    expect((await w.bianca.req("PUT", `/meals/${meal.id}/table/non-un-id`, { present: false })).status).toBe(404);
    expect((await other.bianca.req("PUT", `/meals/${meal.id}/table/me`, { present: false })).status).toBe(404);
    const mine = (await calendars(w.bianca)).find((c) => c.owner.kind === "me")!;
    const own = (await w.bianca.req("POST", `/calendars/${mine.id}/meals`, { kind: "free", date: day(1), slot: "lunch", text: "da mamma" })).json as Meal;
    expect((await w.bianca.req("PUT", `/meals/${own.id}/table/me`, { present: false })).status).toBe(404);
    // Marco joins today: yesterday he wasn't in the house.
    const marco = (await w.marco.req("POST", "/houses/join", { token: w.token, displayName: "Marco" })).json as HouseDetail;
    expect((await w.bianca.req("PUT", `/meals/${meal.id}/table/${marco.me.memberId}`, { present: false })).status).toBe(422);
    expect((await w.bianca.req("PUT", `/meals/${meal.id}/table/me`, { present: "no" })).status).toBe(422);
  });

  it("hides the house meal from one's «Mie», and brings it back with «Ci sono»", async () => {
    const w = await house();
    const meal = await addRecipe(w, w.bianca);
    const mine = (await calendars(w.giulia)).find((c) => c.owner.kind === "me")!;
    const inMine = async () => (await daysOf(w.giulia, mine.id, day(1), day(1))).days[0]!.meals.map((m) => m.id);
    expect(await inMine()).toEqual([meal.id]);
    expect((await daysOf(w.giulia, mine.id, day(1), day(1))).days[0]!.meals[0]).toMatchObject({ readOnly: true, table: { size: 3 } });
    await w.giulia.req("PUT", `/meals/${meal.id}/table/me`, { present: false });
    expect(await inMine()).toEqual([]);
    await w.giulia.req("PUT", `/meals/${meal.id}/table/me`, { present: true });
    expect(await inMine()).toEqual([meal.id]);
  });

  it("empties when the meal moves to another day, not when it changes place in the same day; a copy starts afresh", async () => {
    const w = await house();
    const meal = await addRecipe(w, w.bianca);
    await w.giulia.req("PUT", `/meals/${meal.id}/table/me`, { present: false });
    const guest = await w.bianca.req("POST", `/meals/${meal.id}/guests`, { name: "Luca" });
    expect(guest.json.servings).toBe(3);
    const lunch = await w.bianca.req("PATCH", `/meals/${meal.id}`, { expectedVersion: 0, slot: "lunch" });
    expect(names(lunch.json.table.absent)).toEqual(["Giulia"]);
    const copy = (await w.bianca.req("POST", `/meals/${meal.id}/copy`, { date: day(2), slot: "dinner" })).json as Meal;
    expect(copy.table).toMatchObject({ absent: [], guests: [], size: 3 });
    expect(copy.servings).toBe(3);
    const moved = await w.bianca.req("PATCH", `/meals/${meal.id}`, { expectedVersion: 1, date: day(3) });
    // Everyone back at the table; the guest stays (the page asks whether he comes too).
    expect(moved.json.table).toMatchObject({ absent: [], size: 4 });
    expect(moved.json.servings).toBe(4);
    // A swap across days is a move too.
    await w.marco.req("PUT", `/meals/${copy.id}/table/me`, { present: false });
    const swapped = await w.bianca.req("POST", "/meals/swap", { first: { id: copy.id, expectedVersion: 0 }, second: { id: meal.id, expectedVersion: 2 } });
    expect(swapped.status).toBe(200);
    expect(swapped.json.first.table.absent).toEqual([]);
    expect(swapped.json.first.servings).toBe(3);
  });
});

describe("guests at the table (condivisione.md §7.3)", () => {
  it("count in the people, show their needs only to who wrote them, and go with «Togli»", async () => {
    const w = await house();
    const meal = await addRecipe(w, w.bianca);
    const add = await w.giulia.req("POST", `/meals/${meal.id}/guests`, { name: "Luca", allergens: ["glutine"], avoidedIngredientIds: [corianderId] });
    expect(add.status).toBe(201);
    expect(add.json.servings).toBe(4);
    const luca = add.json.table.guests[0];
    expect(luca).toMatchObject({ name: "Luca", mine: true, needs: { allergens: ["glutine"], avoidedIngredients: [{ id: corianderId, name: "coriandolo" }] } });
    // Bianca sees «Luca (ospite)» and nothing else.
    const seen = await read(w.bianca, meal.id, w.cal.id, day(1));
    expect(seen.table!.guests).toEqual([{ id: luca.id, name: "Luca", mine: false, needs: null }]);
    expect(JSON.stringify(seen)).not.toContain(corianderId);
    expect(JSON.stringify(seen)).not.toContain("glutine");
    // No name is fine; a version doesn't move.
    const anon = await w.bianca.req("POST", `/meals/${meal.id}/guests`, { name: "  " });
    expect(anon.json).toMatchObject({ servings: 5, version: 0 });
    expect(anon.json.table.guests[1]).toMatchObject({ name: null, mine: true, needs: null });
    expect((await w.marco.req("DELETE", `/meals/${meal.id}/guests/${luca.id}`)).status).toBe(204);
    expect((await read(w.bianca, meal.id, w.cal.id, day(1))).servings).toBe(4);
    expect((await w.marco.req("DELETE", `/meals/${meal.id}/guests/${luca.id}`)).status).toBe(404);
  });

  it("are six at most, from the list of #24, only on house meals, and one per Idempotency-Key", async () => {
    const w = await house();
    const meal = await addRecipe(w, w.bianca);
    expect((await w.bianca.req("POST", `/meals/${meal.id}/guests`, { avoidedIngredientIds: ["00000000-0000-4000-8000-00000000abcd"] })).status).toBe(422);
    expect((await w.bianca.req("POST", `/meals/${meal.id}/guests`, { allergens: ["fragole"] })).status).toBe(422);
    expect((await w.bianca.req("POST", `/meals/${meal.id}/guests`, { name: "x".repeat(41) })).status).toBe(422);
    // The same tap again after a network error: one guest.
    for (let i = 0; i < 2; i++) expect((await w.bianca.req("POST", `/meals/${meal.id}/guests`, { name: "Sara" }, { "Idempotency-Key": "ospite-sara-0001" })).status).toBe(201);
    expect((await read(w.bianca, meal.id, w.cal.id, day(1))).table!.guests).toHaveLength(1);
    for (let i = 0; i < 5; i++) expect((await w.bianca.req("POST", `/meals/${meal.id}/guests`, { name: `Ospite ${i}` })).status).toBe(201);
    const full = await w.bianca.req("POST", `/meals/${meal.id}/guests`, { name: "Settimo" });
    expect(full.status).toBe(409);
    expect(full.json.error.code).toBe("GUESTS_FULL");
    const mine = (await calendars(w.bianca)).find((c) => c.owner.kind === "me")!;
    const own = (await w.bianca.req("POST", `/calendars/${mine.id}/meals`, { kind: "free", date: day(1), slot: "lunch", text: "da mamma" })).json as Meal;
    expect((await w.bianca.req("POST", `/meals/${own.id}/guests`, { name: "Luca" })).status).toBe(404);
  });

  it("lose their needs 7 days after the meal, and at once when who wrote them is gone; the name stays", async () => {
    const w = await house();
    const old = await addRecipe(w, w.bianca, day(-7));
    const recent = await addRecipe(w, w.bianca, day(-6));
    const later = await addRecipe(w, w.bianca, day(2));
    for (const m of [old, recent]) await w.bianca.req("POST", `/meals/${m.id}/guests`, { name: "Luca", allergens: ["glutine"] });
    await w.giulia.req("POST", `/meals/${later.id}/guests`, { name: "Sara", allergens: ["uova"] });
    // A deleted meal: its guests' needs go once «Annulla» can't bring it back, not before.
    const gone = await addRecipe(w, w.bianca, day(3));
    const undoable = await addRecipe(w, w.bianca, day(4));
    for (const m of [gone, undoable]) {
      await w.bianca.req("POST", `/meals/${m.id}/guests`, { name: "Ada", allergens: ["latte"] });
      expect((await w.bianca.req("DELETE", `/meals/${m.id}?expectedVersion=0`)).status).toBe(204);
    }
    await ctx.db.execute(sql`update meals set deleted_at = now() - interval '20 minutes' where id = ${gone.id}::uuid`);
    expect((await w.giulia.req("DELETE", "/me/data", { confirm: true })).status).toBe(204);
    const counts = await runRetention(ctx.db, ctx.config, new Date());
    expect(counts.guestNeeds).toBeGreaterThanOrEqual(2);
    const rows = await ctx.db.execute<{ meal_id: string; name: string; needs: unknown; cleared: boolean }>(
      sql`select meal_id, name, needs, needs_cleared_at is not null as cleared from meal_guests where meal_id in (${old.id}::uuid, ${recent.id}::uuid, ${later.id}::uuid)`,
    );
    const by = new Map(rows.map((r) => [r.meal_id, r]));
    expect(by.get(old.id)).toMatchObject({ name: "Luca", needs: null, cleared: true });
    expect(by.get(recent.id)).toMatchObject({ name: "Luca", cleared: false });
    expect(by.get(recent.id)!.needs).not.toBeNull();
    expect(by.get(later.id)).toMatchObject({ name: "Sara", needs: null, cleared: true });
    const ada = await ctx.db.execute<{ meal_id: string; cleared: boolean }>(
      sql`select meal_id, needs_cleared_at is not null as cleared from meal_guests where meal_id in (${gone.id}::uuid, ${undoable.id}::uuid)`,
    );
    expect(Object.fromEntries(ada.map((r) => [r.meal_id, r.cleared]))).toEqual({ [gone.id]: true, [undoable.id]: false });
    // Running it again changes nothing.
    expect((await runRetention(ctx.db, ctx.config, new Date())).guestNeeds).toBe(0);
  });
});

describe("«Qualcuno a tavola non può mangiarla» and privacy (§6, §12, condivisione.md §7.1)", () => {
  /** Giulia doesn't eat eggs nor guanciale; Bianca and Marco eat everything. */
  async function allergicHouse(withMarco: boolean) {
    const w = await house(withMarco);
    expect((await w.giulia.req("PUT", "/me/dietary", { allergens: ["uova"], avoidedIngredientIds: [guancialeId] })).status).toBe(200);
    return w;
  }

  it("needs two others the reader can't see: never in a house of two", async () => {
    const w = await allergicHouse(false);
    const meal = await addRecipe(w, w.bianca);
    expect((await read(w.bianca, meal.id, w.cal.id, day(1))).warning).toBeNull();
    // Giulia sees her own detail.
    const hers = (await read(w.giulia, meal.id, w.cal.id, day(1))).warning!;
    expect(hers.you).toEqual(expect.arrayContaining(["uova"]));
    expect(hers.someone).toBe(false);
    // Bianca's own guest doesn't make two: the warning would point at Giulia.
    await w.bianca.req("POST", `/meals/${meal.id}/guests`, { name: "Luca" });
    expect((await read(w.bianca, meal.id, w.cal.id, day(1))).warning).toBeNull();
    // A guest Giulia wrote is someone Bianca can't see: now there are two.
    await w.giulia.req("POST", `/meals/${meal.id}/guests`, { name: "Sara" });
    expect((await read(w.bianca, meal.id, w.cal.id, day(1))).warning).toEqual({ you: null, yourGuests: [], someone: true });
  });

  it("follows who is at the table, at every read", async () => {
    const w = await allergicHouse(true);
    const meal = await addRecipe(w, w.bianca);
    expect((await read(w.bianca, meal.id, w.cal.id, day(1))).warning).toEqual({ you: null, yourGuests: [], someone: true });
    expect((await read(w.marco, meal.id, w.cal.id, day(1))).warning).toEqual({ you: null, yourGuests: [], someone: true });
    // Marco not at the table: only Giulia is left for Bianca, so nothing.
    await w.marco.req("PUT", `/meals/${meal.id}/table/me`, { present: false });
    expect((await read(w.bianca, meal.id, w.cal.id, day(1))).warning).toBeNull();
    await w.marco.req("PUT", `/meals/${meal.id}/table/me`, { present: true });
    // Giulia not at the table: her constraints don't count.
    await w.giulia.req("PUT", `/meals/${meal.id}/table/me`, { present: false });
    expect((await read(w.bianca, meal.id, w.cal.id, day(1))).warning).toBeNull();
    expect((await read(w.giulia, meal.id, w.cal.id, day(1))).warning).toBeNull();
    await w.giulia.req("PUT", `/meals/${meal.id}/table/me`, { present: true });
    // Bianca's own guest who can't eat eggs: she sees it, with the guest.
    const luca = (await w.bianca.req("POST", `/meals/${meal.id}/guests`, { name: "Luca", allergens: ["uova"] })).json.table.guests[0];
    expect((await read(w.bianca, meal.id, w.cal.id, day(1))).warning).toEqual({ you: null, yourGuests: [luca.id], someone: true });
    // Marco doesn't know whose guest is the problem, nor what.
    expect((await read(w.marco, meal.id, w.cal.id, day(1))).warning).toEqual({ you: null, yourGuests: [], someone: true });
  });

  /** A dinner to be decided: the recipe with eggs and guanciale, and a free text. */
  async function toDecide(w: House) {
    const res = await w.bianca.req("POST", `/calendars/${w.cal.id}/meals`, { kind: "undecided", date: day(1), slot: "dinner", options: [{ kind: "recipe", recipeId: w.recipeId }, { kind: "free", text: "pizza fuori" }] });
    expect(res.status, JSON.stringify(res.json)).toBe(201);
    return res.json as Meal;
  }

  it("each option of a meal to be decided has its own warning, with the same rule of two", async () => {
    const w = await allergicHouse(false);
    const meal = await toDecide(w);
    const warnings = async (c: Client) => {
      const m = await read(c, meal.id, w.cal.id, day(1));
      expect(m.warning).toBeNull();
      return m.vote!.options.map((o) => o.warning);
    };
    // In a house of two «qualcuno» would be Giulia: Bianca reads nothing.
    expect(await warnings(w.bianca)).toEqual([null, null]);
    const [hers, text] = await warnings(w.giulia);
    expect(hers!.you).toEqual(expect.arrayContaining(["uova"]));
    expect(hers).toMatchObject({ yourGuests: [], someone: false });
    expect(text).toBeNull();
    // A guest written by Giulia makes two; Bianca's own guest shows as hers.
    await w.giulia.req("POST", `/meals/${meal.id}/guests`, { name: "Sara" });
    expect(await warnings(w.bianca)).toEqual([{ you: null, yourGuests: [], someone: true }, null]);
    const guests = (await w.bianca.req("POST", `/meals/${meal.id}/guests`, { name: "Luca", allergens: ["uova"] })).json.table.guests as Array<{ id: string; name: string }>;
    expect(await warnings(w.bianca)).toEqual([{ you: null, yourGuests: [guests.find((g) => g.name === "Luca")!.id], someone: true }, null]);
    // Giulia away from that table: only Luca can't.
    await w.giulia.req("PUT", `/meals/${meal.id}/table/me`, { present: false });
    expect((await warnings(w.bianca))[0]).toMatchObject({ you: null, someone: false });
  });

  it("the warning of an option never says who, nor what, in any answer", async () => {
    const w = await allergicHouse(true);
    const meal = await toDecide(w);
    await w.giulia.req("POST", `/meals/${meal.id}/guests`, { name: "Sara", allergens: ["sesamo"], avoidedIngredientIds: [corianderId] });
    const mine = (await calendars(w.bianca)).find((c) => c.owner.kind === "me")!;
    const someone = { you: null, yourGuests: [], someone: true };
    for (const c of [w.bianca, w.marco]) expect((await read(c, meal.id, w.cal.id, day(1))).vote!.options[0]!.warning).toEqual(someone);
    expect((await read(w.bianca, meal.id, mine.id, day(1))).vote!.options[0]!.warning).toEqual(someone);
    const added = (await w.bianca.req("POST", `/meals/${meal.id}/options`, { option: { kind: "free", text: "sushi" } })).json;
    expect(added.meal.vote.options[0].warning).toEqual(someone);
    const bodies = [
      await daysOf(w.bianca, w.cal.id),
      await daysOf(w.bianca, mine.id),
      added,
      (await w.bianca.req("POST", `/meals/${meal.id}/decision`, { optionId: meal.vote!.options[1]!.id, expectedRound: 1 })).json,
      (await w.bianca.req("GET", `/meals/${meal.id}/options/history`)).json,
    ].map((b) => JSON.stringify(b));
    for (const body of bodies) for (const secret of [guancialeId, corianderId, "sesamo", "uova"]) expect(body).not.toContain(secret);
  });

  it("never puts anyone else's constraints in a JSON: not the week, not «Mie», not the meal", async () => {
    const w = await allergicHouse(true);
    const meal = await addRecipe(w, w.bianca);
    await w.giulia.req("POST", `/meals/${meal.id}/guests`, { name: "Sara", allergens: ["sesamo"], avoidedIngredientIds: [corianderId] });
    const mine = (await calendars(w.bianca)).find((c) => c.owner.kind === "me")!;
    const bodies = [
      JSON.stringify(await daysOf(w.bianca, w.cal.id)),
      JSON.stringify(await daysOf(w.bianca, mine.id)),
      JSON.stringify((await w.bianca.req("PATCH", `/meals/${meal.id}`, { expectedVersion: 0, note: "x" })).json),
      JSON.stringify((await w.bianca.req("PUT", `/meals/${meal.id}/table/me`, { present: true })).json),
    ];
    for (const body of bodies) {
      for (const secret of [guancialeId, corianderId, "sesamo", "uova"]) expect(body).not.toContain(secret);
    }
    // Giulia reads her own detail and her guest's needs.
    const hers = JSON.stringify(await daysOf(w.giulia, w.cal.id));
    expect(hers).toContain("sesamo");
    expect(hers).toContain(corianderId);
  });
});

describe("the people that follow the table agree with the table read", () => {
  it("after joins, absences, guests and moves, servings is the table's size", async () => {
    const w = await house();
    const a = await addRecipe(w, w.bianca, day(1));
    const b = await addRecipe(w, w.giulia, day(2));
    await w.giulia.req("PUT", `/meals/${a.id}/table/me`, { present: false });
    await w.bianca.req("POST", `/meals/${a.id}/guests`, { name: "Luca" });
    await w.bianca.req("POST", `/meals/${b.id}/guests`, {});
    await w.marco.req("PUT", `/meals/${b.id}/table/${w.ids.bianca}`, { present: false });
    await w.bianca.req("PATCH", `/meals/${a.id}`, { expectedVersion: 0, date: day(4) });
    const stranger = await ctx.account();
    const { token } = (await w.bianca.req("POST", `/houses/${w.house.id}/invites`, {})).json as HouseInviteCreated;
    await stranger.req("POST", "/houses/join", { token, displayName: "Rita" });
    const week = await daysOf(w.bianca, w.cal.id, day(0), day(6));
    const meals = week.days.flatMap((d) => d.meals);
    expect(meals).toHaveLength(2);
    for (const m of meals) expect([m.title, m.servings]).toEqual([m.title, m.table!.size]);
  });
});
