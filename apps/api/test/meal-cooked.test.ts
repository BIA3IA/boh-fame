import type { CalendarDays, CalendarSummary, ConsumptionPreview, CookingRecordResult, Meal, PantryDetail, PantrySummary, RecipeDetail } from "@boh/contracts";
import { schema as s } from "@boh/db";
import { eq, like, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { runRetention } from "../src/jobs/retention.ts";
import { type Client, createTestContext } from "./harness.ts";
import { calendarOf, get, houseOf, input, put, recipe, refresh, row, shop } from "./week.ts";

/**
 * Step 7 of docs/algoritmi/calendario.md §14: «Ho cucinato» on a calendar meal. Two people, or two
 * tabs, make the pantry drop once; cooked, not cooked and cooked again are two events; which pantry
 * the calendar uses, and what happens to it when someone leaves the house; «L'hai cucinato?».
 */

const NOW = new Date("2026-12-20T10:00:00.000Z");
const at = (date: string) => new Date(`${date}T10:00:00.000Z`);
const FRI = "2026-12-18";
const SAT = "2026-12-19";
const SUN = "2026-12-20";
const MON = "2026-12-21";
const TUE = "2026-12-22";
let clock = NOW;
let ctx: Awaited<ReturnType<typeof createTestContext>>;
let spaghettiId: string;
beforeAll(async () => {
  ctx = await createTestContext({ catalog: true, now: () => clock });
  const c = await ctx.account();
  spaghettiId = ((await c.req("GET", "/ingredients/suggest?q=spaghetti")).json.items as Array<{ id: string; name: string }>).find((i) => i.name === "spaghetti")!.id;
});
afterEach(() => {
  clock = NOW;
});
afterAll(async () => {
  await ctx.dispose();
});

const g = (value: number) => ({ value: String(value), unit: "g" as const });
const pasta = () => input("Pasta in bianco", 2, "200 g di spaghetti");

async function pantry(c: Client, path: string, grams = 1000, name = "Dispensa") {
  const p = (await c.req("POST", path, { name })).json as PantrySummary;
  expect((await c.req("POST", `/pantries/${p.id}/lots`, { ingredientId: spaghettiId, quantityState: "known", quantity: g(grams) })).status).toBe(201);
  return p;
}
const gramsIn = async (c: Client, id: string) => ((await c.req("GET", `/pantries/${id}`)).json as PantryDetail).lots.reduce((n, l) => n + Number(l.quantity?.value ?? 0), 0);

/** Casa Milano, with 1 kg of spaghetti and today's dinner: a pasta of Bianca shared with the house. */
async function home(date = SUN) {
  const h = await houseOf(await ctx.account(), await ctx.account());
  const r = await recipe(h.bianca, pasta());
  expect((await h.bianca.req("PUT", `/houses/${h.house.id}/recipe-shares/${r.id}`)).status).toBe(200);
  const p = await pantry(h.bianca, `/houses/${h.house.id}/pantries`);
  const meal = await put(h.bianca, h.cal.id, date, "dinner", r);
  return { ...h, recipe: r, pantry: p, meal };
}
type Home = Awaited<ReturnType<typeof home>>;

interface On { meal: Meal; recipe: { shownVersion: { id: string } }; pantry: PantrySummary | null }
const body = (w: On, over: Record<string, unknown> = {}) => ({
  operationId: crypto.randomUUID(),
  recipeVersionId: w.recipe.shownVersion.id,
  mealId: w.meal.id,
  servings: 2,
  feedback: null,
  note: null,
  consumption: w.pantry ? { pantryId: w.pantry.id, adjustments: [{ ingredientId: spaghettiId, quantity: g(200) }] } : null,
  ...over,
});
async function cook(c: Client, w: On, over: Record<string, unknown> = {}, status = 201) {
  const res = await c.req("POST", "/cooking-records", body(w, over));
  expect(res.status, JSON.stringify(res.json)).toBe(status);
  return res.json as CookingRecordResult;
}
const daysOf = async (c: Client, calendarId: string) => (await c.req("GET", `/calendars/${calendarId}/days?from=2026-12-14&to=2026-12-27`)).json as CalendarDays;
const read = async (c: Client, calendarId: string, id: string) => (await daysOf(c, calendarId)).days.flatMap((d) => d.meals).find((m) => m.id === id)!;
const uncook = async (c: Client, calendarId: string, id: string) => c.req("DELETE", `/meals/${id}/cooked?expectedVersion=${(await read(c, calendarId, id)).version}`);
const eventsOf = async (mealId: string) => (await ctx.db.select().from(s.inventoryEvents).where(like(s.inventoryEvents.operationId, `meal:${mealId}:%`))).map((e) => e.operationId).sort();
const history = async (c: Client) => (await c.req("GET", "/cooking-records")).json.items as CookingRecordResult["record"][];
const code = (res: { status: number; json: any }) => [res.status, res.json?.error?.code];
const calendar = async (c: Client, kind: "me" | "house" = "house") => (await calendarOf(c, kind)) as CalendarSummary;

describe("one cooking, one pantry event (§9.1)", () => {
  it("two people: the pantry drops once, the second one gets only their history line", async () => {
    const w = await home();
    const answers = await Promise.all([w.bianca, w.giulia].map((c) => c.req("POST", "/cooking-records", body(w))));
    expect(answers.map((a) => a.status)).toEqual([201, 201]);
    const [first, second] = (answers.map((a) => a.json) as CookingRecordResult[]).sort((a, b) => Number(a.alreadyCooked !== null) - Number(b.alreadyCooked !== null));
    expect(first!.alreadyCooked).toBeNull();
    expect(second!.alreadyCooked).toMatchObject({ byMe: false, name: expect.stringMatching(/Bianca|Giulia/) });
    expect([first!.record.consumption !== null, second!.record.consumption]).toEqual([true, null]);
    expect(await gramsIn(w.giulia, w.pantry.id)).toBe(800);
    expect(await eventsOf(w.meal.id)).toEqual([`meal:${w.meal.id}:1`]);
    for (const c of [w.bianca, w.giulia]) {
      expect(await history(c)).toMatchObject([{ title: "Pasta in bianco", calendar: { houseName: "Casa Milano" } }]);
      expect((await read(c, w.cal.id, w.meal.id)).cooked).toMatchObject({ at: NOW.toISOString(), inMyHistory: true, by: { name: second!.alreadyCooked!.name } });
    }
  });

  it("two tabs of one person: one history line, one event, and the answer of the first", async () => {
    const w = await home();
    const answers = await Promise.all([1, 2].map(() => w.bianca.req("POST", "/cooking-records", body(w))));
    expect(answers.map((a) => a.status).sort()).toEqual([200, 201]);
    expect(answers[0]!.json.record.id).toBe(answers[1]!.json.record.id);
    expect(answers.find((a) => a.status === 200)!.json).toMatchObject({ replayed: true, alreadyCooked: { byMe: true } });
    expect(await history(w.bianca)).toHaveLength(1);
    expect(await gramsIn(w.bianca, w.pantry.id)).toBe(800);
  });

  it("the same request again changes nothing, and still says who had marked it", async () => {
    const w = await home();
    await cook(w.bianca, w);
    const sent = body(w);
    expect((await w.giulia.req("POST", "/cooking-records", sent)).json).toMatchObject({ replayed: false, alreadyCooked: { byMe: false, name: "Bianca" } });
    const again = await w.giulia.req("POST", "/cooking-records", sent);
    expect([again.status, again.json.replayed, again.json.alreadyCooked]).toEqual([200, true, { byMe: false, name: "Bianca" }]);
    expect(code(await w.giulia.req("POST", "/cooking-records", { ...sent, servings: 3 }))).toEqual([409, "IDEMPOTENCY_CONFLICT"]);
    expect(await gramsIn(w.giulia, w.pantry.id)).toBe(800);
  });

  it("cooked, not cooked, cooked again: two events, no conflict, and the pantry does not come back by itself", async () => {
    const w = await home();
    await cook(w.bianca, w);
    const undone = await uncook(w.giulia, w.cal.id, w.meal.id);
    expect([undone.status, undone.json.cooked]).toEqual([200, null]);
    expect(await gramsIn(w.bianca, w.pantry.id)).toBe(800);
    expect(await history(w.bianca)).toHaveLength(1);
    clock = new Date(NOW.getTime() + 60_000);
    expect((await cook(w.bianca, w)).alreadyCooked).toBeNull();
    expect(await gramsIn(w.bianca, w.pantry.id)).toBe(600);
    expect(await eventsOf(w.meal.id)).toEqual([`meal:${w.meal.id}:1`, `meal:${w.meal.id}:2`]);
    expect(await history(w.bianca)).toHaveLength(2);
  });

  it("a confirmation sent again after the meal was taken back is refused, and a new one cooks it", async () => {
    const w = await home();
    const sent = body(w);
    expect((await w.bianca.req("POST", "/cooking-records", sent)).status).toBe(201);
    expect((await uncook(w.giulia, w.cal.id, w.meal.id)).status).toBe(200);
    clock = new Date(NOW.getTime() + 60_000);
    expect(code(await w.bianca.req("POST", "/cooking-records", sent))).toEqual([409, "IDEMPOTENCY_CONFLICT"]);
    expect((await read(w.bianca, w.cal.id, w.meal.id)).cooked).toBeNull();
    expect(await gramsIn(w.bianca, w.pantry.id)).toBe(800);
    await cook(w.giulia, w);
    // Cooked again by someone else, the first confirmation is still of the time before.
    expect(code(await w.bianca.req("POST", "/cooking-records", sent))).toEqual([409, "IDEMPOTENCY_CONFLICT"]);
    expect(await gramsIn(w.bianca, w.pantry.id)).toBe(600);
  });

  it("whoever comes second with a clock a little behind still has the meal in their history, once", async () => {
    const w = await home();
    await cook(w.bianca, w);
    clock = new Date(NOW.getTime() - 50);
    await cook(w.giulia, w);
    expect((await read(w.giulia, w.cal.id, w.meal.id)).cooked).toMatchObject({ inMyHistory: true });
    expect((await cook(w.giulia, w, {}, 200)).replayed).toBe(true);
    expect(await history(w.giulia)).toHaveLength(1);
  });

  it("«Non scalare niente» counts as a cooking too: whoever comes next takes nothing", async () => {
    const w = await home();
    const res = await cook(w.bianca, w, { consumption: null });
    expect(res).toMatchObject({ pantry: null, record: { consumption: null } });
    expect((await cook(w.giulia, w)).alreadyCooked).toEqual({ byMe: false, name: "Bianca" });
    expect(await gramsIn(w.bianca, w.pantry.id)).toBe(1000);
    await uncook(w.bianca, w.cal.id, w.meal.id);
    clock = new Date(NOW.getTime() + 60_000);
    await cook(w.bianca, w);
    expect(await eventsOf(w.meal.id)).toEqual([`meal:${w.meal.id}:2`]);
  });

  it("«Segna come non cucinato»: twice is fine, an old version is not", async () => {
    const w = await home();
    await cook(w.bianca, w);
    const old = await w.giulia.req("DELETE", `/meals/${w.meal.id}/cooked?expectedVersion=${w.meal.version}`);
    expect(code(old)).toEqual([409, "VERSION_CONFLICT"]);
    expect(old.json.error.details.meal.cooked.by.name).toBe("Bianca");
    expect((await uncook(w.giulia, w.cal.id, w.meal.id)).status).toBe(200);
    expect((await w.giulia.req("DELETE", `/meals/${w.meal.id}/cooked?expectedVersion=0`)).status).toBe(200);
    expect((await w.giulia.req("DELETE", `/meals/${w.meal.id}/cooked`)).status).toBe(422);
  });
});

describe("what can be marked, and when", () => {
  it("from seven days before today to tomorrow", async () => {
    const w = await home(MON);
    clock = at(SAT);
    expect(code(await w.bianca.req("POST", "/cooking-records", body(w)))).toEqual([422, "DATE_OUT_OF_RANGE"]);
    clock = at("2026-12-29");
    expect(code(await w.bianca.req("POST", "/cooking-records", body(w)))).toEqual([422, "DATE_OUT_OF_RANGE"]);
    clock = at("2026-12-28");
    await cook(w.bianca, w);
    const { version } = (await w.bianca.req("GET", `/calendars/${w.cal.id}/days?from=${MON}&to=${MON}`)).json.days[0].meals[0];
    clock = at("2026-12-29");
    expect(code(await w.bianca.req("DELETE", `/meals/${w.meal.id}/cooked?expectedVersion=${version}`))).toEqual([422, "DATE_OUT_OF_RANGE"]);
    clock = NOW;
    expect(await gramsIn(w.bianca, w.pantry.id)).toBe(800);
  });

  it("not a free text, not a meal to decide, not a recipe that is gone or another one", async () => {
    const w = await home();
    const free = await put(w.bianca, w.cal.id, SUN, "lunch", "Pizza");
    expect(code(await w.bianca.req("POST", "/cooking-records", body(w, { mealId: free.id })))).toEqual([422, "VALIDATION_FAILED"]);
    const open = (await w.bianca.req("POST", `/calendars/${w.cal.id}/meals`, { kind: "undecided", date: SUN, slot: "snack", options: [{ kind: "recipe", recipeId: w.recipe.id }] })).json as Meal;
    expect(code(await w.bianca.req("POST", "/cooking-records", body(w, { mealId: open.id })))).toEqual([409, "MEAL_UNDECIDED"]);
    const other = await recipe(w.bianca, input("Riso", 2, "160 g di riso"));
    const wrong = await w.bianca.req("POST", "/cooking-records", body({ ...w, recipe: other }));
    expect(code(wrong)).toEqual([409, "VERSION_CONFLICT"]);
    expect(wrong.json.error.details.meal.id).toBe(w.meal.id);
    expect((await w.bianca.req("DELETE", `/houses/${w.house.id}/recipe-shares/${w.recipe.id}`)).status).toBe(204);
    expect(code(await w.giulia.req("POST", "/cooking-records", body(w)))).toEqual([422, "RECIPE_UNAVAILABLE"]);
    expect(await gramsIn(w.bianca, w.pantry.id)).toBe(1000);
    expect(await history(w.giulia)).toEqual([]);
  });

  it("a cooked meal keeps what, when and for how many; note, order and deleting stay", async () => {
    const w = await home();
    const later = await put(w.bianca, w.cal.id, MON, "dinner", w.recipe);
    await cook(w.bianca, w);
    const { version } = await read(w.bianca, w.cal.id, w.meal.id);
    for (const change of [{ date: MON }, { slot: "lunch" }, { servings: 4 }, { followTable: true }]) {
      expect(code(await w.giulia.req("PATCH", `/meals/${w.meal.id}`, { expectedVersion: version, ...change })), JSON.stringify(change)).toEqual([409, "MEAL_COOKED"]);
    }
    expect(code(await w.giulia.req("POST", "/meals/swap", { first: { id: w.meal.id, expectedVersion: version }, second: { id: later.id, expectedVersion: later.version } }))).toEqual([409, "MEAL_COOKED"]);
    expect(code(await w.giulia.req("POST", `/meals/${w.meal.id}/alternatives`, { expectedVersion: version, option: { kind: "free", text: "Pizza" } }))).toEqual([409, "MEAL_COOKED"]);
    expect(code(await w.giulia.req("POST", `/meals/${w.meal.id}/skip`))).toEqual([409, "MEAL_COOKED"]);
    expect((await w.giulia.req("PATCH", `/meals/${w.meal.id}`, { expectedVersion: version, note: "Era buona" })).status).toBe(200);
    // Who is not there tonight no longer changes for how many it was cooked.
    expect((await w.giulia.req("PUT", `/meals/${w.meal.id}/table/me`, { present: false })).json.servings).toBe(2);
    // A copy is a meal still to cook.
    expect((await w.giulia.req("POST", `/meals/${w.meal.id}/copy`, { date: TUE, slot: "dinner" })).json).toMatchObject({ cooked: null, skipped: false });
    const now = await read(w.giulia, w.cal.id, w.meal.id);
    expect((await w.giulia.req("DELETE", `/meals/${w.meal.id}?expectedVersion=${now.version}`)).status).toBe(204);
    expect((await w.giulia.req("POST", `/meals/${w.meal.id}/restore`)).json.cooked.by.name).toBe("Bianca");
  });

  it("stays on the version that was cooked when its author edits the recipe", async () => {
    const w = await home();
    const later = await put(w.bianca, w.cal.id, MON, "dinner", w.recipe);
    await cook(w.bianca, w);
    const edited = await w.bianca.req("POST", `/recipes/${w.recipe.id}/versions`, { recipe: input("Pasta al burro", 2, "200 g di spaghetti"), expectedVersion: w.recipe.version });
    expect(edited.status, JSON.stringify(edited.json)).toBeLessThan(300);
    expect((await read(w.giulia, w.cal.id, w.meal.id)).title).toBe("Pasta in bianco");
    expect((await read(w.giulia, w.cal.id, later.id)).title).toBe("Pasta al burro");
    // Who comes second ate that one, whatever version their page sends.
    const now = (await w.giulia.req("GET", `/recipes/${w.recipe.id}`)).json as RecipeDetail;
    expect(now.shownVersion.id).not.toBe(w.recipe.shownVersion.id);
    expect((await cook(w.giulia, w, { recipeVersionId: now.shownVersion.id })).record.title).toBe("Pasta in bianco");
  });
});

describe("the calendar's pantry (§9.2)", () => {
  it("the only one there is, until there are two; then the one chosen", async () => {
    const w = await home();
    expect((await calendar(w.giulia)).pantry).toMatchObject({ id: w.pantry.id, houseId: w.house.id, houseName: "Casa Milano", chosen: false });
    const garage = await pantry(w.bianca, `/houses/${w.house.id}/pantries`, 500, "Garage");
    const two = await calendar(w.giulia);
    expect([two.pantry, two.pantryNotice]).toEqual([null, null]);
    const set = await w.giulia.req("PATCH", `/calendars/${w.cal.id}`, { expectedVersion: two.version, pantryId: garage.id });
    expect(set.json.pantry).toMatchObject({ id: garage.id, chosen: true });
    expect((await calendar(w.bianca)).pantry).toMatchObject({ id: garage.id });
    const back = await w.giulia.req("PATCH", `/calendars/${w.cal.id}`, { expectedVersion: set.json.version, pantryId: null });
    expect([back.status, back.json.pantry]).toEqual([200, null]);
  });

  it("a house calendar never takes one's own pantry, nor shows it; the personal one takes both", async () => {
    const w = await home();
    const own = await pantry(w.giulia, "/pantries", 400, "Dispensa segreta");
    const adjustments = [{ ingredientId: spaghettiId, quantity: g(100) }];
    expect(code(await w.giulia.req("PATCH", `/calendars/${w.cal.id}`, { expectedVersion: 0, pantryId: own.id }))).toEqual([422, "VALIDATION_FAILED"]);
    expect(code(await w.bianca.req("PATCH", `/calendars/${w.cal.id}`, { expectedVersion: 0, pantryId: own.id }))).toEqual([404, "NOT_FOUND"]);
    expect(code(await w.giulia.req("POST", "/cooking-records", body(w, { consumption: { pantryId: own.id, adjustments } })))).toEqual([422, "VALIDATION_FAILED"]);
    expect(code(await w.bianca.req("POST", "/cooking-records", body(w, { consumption: { pantryId: own.id, adjustments } })))).toEqual([404, "NOT_FOUND"]);
    const asked = { mealId: w.meal.id, recipe: { recipeVersionId: w.recipe.shownVersion.id }, pantryId: own.id };
    expect((await w.giulia.req("POST", "/cooking-records/preview", asked)).status).toBe(422);
    const preview = (await w.giulia.req("POST", "/cooking-records/preview", { ...asked, pantryId: w.pantry.id })).json as ConsumptionPreview;
    expect(preview.items.find((i) => i.ingredientId === spaghettiId)!.fromPantry).toEqual(g(200));
    expect((await read(w.giulia, w.cal.id, w.meal.id)).cooked).toBeNull();

    const mine = await calendar(w.giulia, "me");
    expect(mine.pantry).toMatchObject({ id: own.id, houseId: null, chosen: false });
    for (const p of [w.pantry, own]) {
      const { version } = await calendar(w.giulia, "me");
      expect((await w.giulia.req("PATCH", `/calendars/${mine.id}`, { expectedVersion: version, pantryId: p.id })).json.pantry.id).toBe(p.id);
    }
    expect(JSON.stringify([await daysOf(w.bianca, w.cal.id), (await w.bianca.req("GET", "/calendars")).json])).not.toContain("segreta");
  });

  it("leaving the house: the personal calendar loses it and asks for another; the house keeps its own", async () => {
    const w = await home();
    await pantry(w.giulia, "/pantries", 400, "La mia");
    const mine = await calendar(w.giulia, "me");
    await w.giulia.req("PATCH", `/calendars/${mine.id}`, { expectedVersion: mine.version, pantryId: w.pantry.id });
    const house = await calendar(w.bianca);
    await w.bianca.req("PATCH", `/calendars/${w.cal.id}`, { expectedVersion: house.version, pantryId: w.pantry.id });
    expect((await w.giulia.req("POST", `/houses/${w.house.id}/leave`, {})).status).toBe(200);
    // Not quietly the only one left: it says so, until one is chosen.
    const after = await calendar(w.giulia, "me");
    expect([after.pantry, after.pantryNotice]).toEqual([null, "left_house"]);
    expect((await calendar(w.bianca)).pantry).toMatchObject({ id: w.pantry.id });
    const chosen = await w.giulia.req("PATCH", `/calendars/${mine.id}`, { expectedVersion: after.version, pantryId: null });
    expect(chosen.json).toMatchObject({ pantry: { name: "La mia", chosen: false }, pantryNotice: null });
  });

  it("removed from the house, or the house goes: the same", async () => {
    for (const how of ["removed", "deleted"] as const) {
      const w = await home();
      const mine = await calendar(w.giulia, "me");
      await w.giulia.req("PATCH", `/calendars/${mine.id}`, { expectedVersion: mine.version, pantryId: w.pantry.id });
      if (how === "removed") {
        const { members } = (await w.bianca.req("GET", `/houses/${w.house.id}`)).json as { members: Array<{ id: string; displayName: string }> };
        expect((await w.bianca.req("DELETE", `/houses/${w.house.id}/members/${members.find((m) => m.displayName === "Giulia")!.id}`)).status).toBe(200);
      } else expect((await w.bianca.req("DELETE", `/houses/${w.house.id}`)).status).toBe(204);
      expect(await calendar(w.giulia, "me"), how).toMatchObject({ pantry: null, pantryNotice: "left_house" });
    }
  });

  it("a pantry deleted: back to the only one left, with no notice", async () => {
    const w = await home();
    const garage = await pantry(w.bianca, `/houses/${w.house.id}/pantries`, 500, "Garage");
    const { version } = await calendar(w.bianca);
    await w.bianca.req("PATCH", `/calendars/${w.cal.id}`, { expectedVersion: version, pantryId: garage.id });
    await cook(w.bianca, { ...w, pantry: garage });
    expect((await w.bianca.req("DELETE", `/pantries/${garage.id}`)).status).toBe(204);
    expect(await calendar(w.bianca)).toMatchObject({ pantry: { id: w.pantry.id, chosen: false }, pantryNotice: null });
    expect((await read(w.bianca, w.cal.id, w.meal.id)).cooked!.by!.name).toBe("Bianca");
  });
});

describe("«L'hai cucinato?» (§9.3)", () => {
  /** Meals of the days before today, put there when they could be. */
  async function past() {
    clock = at(FRI);
    const w = await home(FRI);
    const sat = await put(w.bianca, w.cal.id, SAT, "dinner", w.recipe);
    await put(w.bianca, w.cal.id, SAT, "lunch", "Pizza");
    await put(w.bianca, w.cal.id, SUN, "dinner", w.recipe);
    clock = NOW;
    return { ...w, sat };
  }
  const asked = async (c: Client, w: Home) => (await daysOf(c, w.cal.id)).toConfirm!.map((m) => m.date);

  it("asks about the recipes of the last seven days, the latest first, whatever days are on screen", async () => {
    const w = await past();
    expect(await asked(w.giulia, w)).toEqual([SAT, FRI]);
    const elsewhere = (await w.giulia.req("GET", `/calendars/${w.cal.id}/days?from=${MON}&to=${TUE}`)).json as CalendarDays;
    expect(elsewhere.toConfirm![0]).toEqual({ mealId: w.sat.id, date: SAT, slot: "dinner", title: "Pasta in bianco" });
    await cook(w.bianca, { ...w, meal: w.sat });
    expect(await asked(w.giulia, w)).toEqual([FRI]);
    clock = at("2026-12-26");
    expect(((await w.giulia.req("GET", `/calendars/${w.cal.id}/days?from=${MON}&to=${TUE}`)).json as CalendarDays).toConfirm!.map((m) => m.date)).toEqual([SUN]);
  });

  it("«No» is for everyone, doing it twice changes nothing, and «Non era saltato» asks again", async () => {
    const w = await past();
    const first = await w.giulia.req("POST", `/meals/${w.sat.id}/skip`);
    expect([first.status, first.json.skipped]).toEqual([200, true]);
    const again = await w.bianca.req("POST", `/meals/${w.sat.id}/skip`);
    expect([again.status, again.json.version]).toEqual([200, first.json.version]);
    expect(await asked(w.bianca, w)).toEqual([FRI]);
    expect((await w.bianca.req("DELETE", `/meals/${w.sat.id}/skip`)).json.skipped).toBe(false);
    expect(await asked(w.bianca, w)).toEqual([SAT, FRI]);
  });

  it("cooking a skipped meal, or moving it to another day, takes «Saltato» away", async () => {
    const w = await past();
    for (const m of [w.meal, w.sat]) expect((await w.giulia.req("POST", `/meals/${m.id}/skip`)).status).toBe(200);
    await cook(w.bianca, w);
    expect(await read(w.bianca, w.cal.id, w.meal.id)).toMatchObject({ skipped: false, cooked: { by: { name: "Bianca" } } });
    const { version } = await read(w.bianca, w.cal.id, w.sat.id);
    expect((await w.bianca.req("PATCH", `/meals/${w.sat.id}`, { expectedVersion: version, date: MON })).json).toMatchObject({ skipped: false, date: MON });
  });

  it("only a recipe, not before its day", async () => {
    const w = await home(MON);
    expect(code(await w.bianca.req("POST", `/meals/${w.meal.id}/skip`))).toEqual([422, "DATE_OUT_OF_RANGE"]);
    const free = await put(w.bianca, w.cal.id, SUN, "lunch", "Pizza");
    expect(code(await w.bianca.req("POST", `/meals/${free.id}/skip`))).toEqual([422, "VALIDATION_FAILED"]);
  });
});

describe("«Fai la spesa» and the meals already cooked", () => {
  it("a cooked meal is not bought for, and the list says why", async () => {
    const w = await home(MON);
    const later = await put(w.bianca, w.cal.id, TUE, "dinner", w.recipe);
    const list = await shop(w.bianca, w.cal.id, { from: MON, to: TUE, pantryId: null });
    expect(row(list, "spaghetti").content!.required).toEqual(g(400));
    await cook(w.bianca, w, { consumption: null });
    // Like a meal gone by, it changes nothing by itself: the list is updated when something else does.
    expect((await get(w.bianca, list.id)).calendar!.changes).toEqual([]);
    await put(w.bianca, w.cal.id, TUE, "lunch", await recipe(w.bianca, input("Riso in bianco", 2, "160 g di riso"), "public"));
    const { list: after } = await refresh(w.bianca, list.id);
    expect(row(after, "spaghetti").content!.required).toEqual(g(200));
    expect(after.selections.map((x) => x.meal?.id)).toContain(later.id);
    const fresh = await shop(w.giulia, w.cal.id, { from: MON, to: TUE, pantryId: null, includeListedMealIds: [w.meal.id, later.id] });
    expect(row(fresh, "spaghetti").content!.required).toEqual(g(200));
    expect((await get(w.giulia, fresh.id)).selections.map((x) => x.meal?.id)).toEqual([later.id]);
  });
});

describe("privacy, export, and who goes", () => {
  it("someone else's meal is 404, cooked or not; nothing is written", async () => {
    const w = await home();
    const stranger = await ctx.account();
    const own = await recipe(stranger, pasta());
    for (const mealId of [w.meal.id, "00000000-0000-4000-8000-00000000abcd"]) {
      expect((await stranger.req("POST", "/cooking-records", body({ ...w, recipe: own, pantry: null }, { mealId }))).status).toBe(404);
      const asked = { mealId, recipe: { recipeVersionId: own.shownVersion.id }, pantryId: (await pantry(stranger, "/pantries")).id };
      expect((await stranger.req("POST", "/cooking-records/preview", asked)).status).toBe(404);
    }
    expect(await history(stranger)).toEqual([]);
    expect((await read(w.bianca, w.cal.id, w.meal.id)).cooked).toBeNull();
  });

  it("the history of who left stays theirs, without the house's name; feedback and note are never the house's", async () => {
    const w = await home();
    await cook(w.giulia, w, { feedback: "again", note: "Nota segretissima" });
    expect(JSON.stringify(await daysOf(w.bianca, w.cal.id))).not.toContain("segretissima");
    const exported = (await w.giulia.req("GET", "/me/export")).json;
    expect(JSON.stringify(exported)).toContain(w.meal.id);
    expect((await w.giulia.req("POST", `/houses/${w.house.id}/leave`, {})).status).toBe(200);
    expect(await history(w.giulia)).toMatchObject([{ title: "Pasta in bianco", calendar: null, note: "Nota segretissima" }]);
    expect((await read(w.bianca, w.cal.id, w.meal.id)).cooked!.by).toMatchObject({ name: "Giulia", inHouse: false });
  });

  it.each(["DELETE /me/data", "the nightly cleanup"])("%s of who cooked: the house keeps the meal, cooked by nobody it can name", async (how) => {
    const w = await home();
    const principalId = (await w.giulia.req("GET", "/me")).json.principalId as string;
    const mine = await calendar(w.giulia, "me");
    const own = await pantry(w.giulia, "/pantries");
    await w.giulia.req("PATCH", `/calendars/${mine.id}`, { expectedVersion: mine.version, pantryId: own.id });
    const r = await recipe(w.giulia, pasta());
    const alone = { meal: await put(w.giulia, mine.id, SUN, "dinner", r), recipe: r, pantry: own };
    await cook(w.giulia, alone);
    await cook(w.giulia, w);
    if (how === "the nightly cleanup") {
      await ctx.db.execute(sql`update principals set expires_at = '2020-01-01', last_active_at = '2020-01-01' where id = ${principalId}`);
      expect((await runRetention(ctx.db, ctx.config, NOW)).accounts).toBeGreaterThanOrEqual(1);
    } else expect((await w.giulia.req("DELETE", "/me/data", { confirm: true })).status).toBe(204);
    expect((await read(w.bianca, w.cal.id, w.meal.id)).cooked).toMatchObject({ at: NOW.toISOString(), by: { name: null } });
    expect(await ctx.db.select().from(s.cookingRecords).where(eq(s.cookingRecords.ownerPrincipalId, principalId))).toEqual([]);
    expect(await ctx.db.select().from(s.meals).where(eq(s.meals.id, alone.meal.id))).toEqual([]);
    // Marked by nobody one can name, it is still cooked: the pantry doesn't drop again.
    expect((await cook(w.bianca, w)).alreadyCooked).toEqual({ byMe: false, name: null });
    expect(await gramsIn(w.bianca, w.pantry.id)).toBe(800);
  });

  it("who wrote the recipe goes: the cooked meal keeps its title, and the house can go too", async () => {
    const w = await home();
    await cook(w.giulia, w);
    expect((await w.bianca.req("DELETE", `/recipes/${w.recipe.id}`)).status).toBe(204);
    expect(await read(w.giulia, w.cal.id, w.meal.id)).toMatchObject({ title: "Pasta in bianco", cooked: { by: { name: "Giulia" } } });
    expect((await w.bianca.req("DELETE", `/houses/${w.house.id}`)).status).toBe(204);
    expect(await history(w.giulia)).toMatchObject([{ title: "Pasta in bianco", calendar: null }]);
  });
});
