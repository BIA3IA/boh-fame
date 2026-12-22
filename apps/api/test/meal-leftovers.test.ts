import type { CalendarDays, CalendarFillPreview, CookingRecordResult, Meal, PantryDetail, PantrySummary, RecipeDetail } from "@boh/contracts";
import { schema as s } from "@boh/db";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { runRetention } from "../src/jobs/retention.ts";
import { Client, createTestContext } from "./harness.ts";
import { calendarOf, changesOf, get, houseOf, input, needs, put, recipe, refresh, shop } from "./week.ts";

/**
 * Step 9 of docs/algoritmi/calendario.md §14, «Avanzi» (§5): they buy nothing, and the meal they come
 * from buys and cooks for them too (2 + 2 is 4); eating them touches no pantry; when that meal moves
 * after them or goes, they stay, say why, and stop counting.
 */

const NOW = new Date("2026-12-21T10:00:00.000Z");
const SUN = "2026-12-20";
const MON = "2026-12-21";
const TUE = "2026-12-22";
const WED = "2026-12-23";
const UNKNOWN = "00000000-0000-4000-8000-00000000abcd";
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

const code = (res: { status: number; json: any }) => [res.status, res.json?.error?.code];
const g = (value: number) => ({ value: String(value), unit: "g" as const });
const pasta = (title = "Carbonara") => input(title, 2, "200 g di spaghetti");
const leftoversBody = (origin: Pick<Meal, "id">, over: Record<string, unknown> = {}) => ({ kind: "leftovers", date: TUE, slot: "lunch", leftoversOfMealId: origin.id, servings: 2, ...over });
async function ok<T = Meal>(res: Promise<{ status: number; json: any }>, status = 200): Promise<T> {
  const r = await res;
  expect(r.status, JSON.stringify(r.json)).toBe(status);
  return r.json as T;
}
const putLeft = (c: Client, cal: string, origin: Pick<Meal, "id">, over: Record<string, unknown> = {}) => ok(c.req("POST", `/calendars/${cal}/meals`, leftoversBody(origin, over)), 201);
const read = async (c: Client, cal: string, id: string) => ((await c.req("GET", `/calendars/${cal}/days?from=2026-12-14&to=2027-01-03`)).json as CalendarDays).days.flatMap((d) => d.meals).find((m) => m.id === id)!;
const edit = async (c: Client, cal: string, id: string, body: Record<string, unknown>) => c.req("PATCH", `/meals/${id}`, { expectedVersion: (await read(c, cal, id)).version, ...body });
const drop = async (c: Client, cal: string, id: string) => ok(c.req("DELETE", `/meals/${id}?expectedVersion=${(await read(c, cal, id)).version}`), 204);

/** One's own calendar: Monday's dinner for two, and its leftovers for two on Tuesday. */
async function mine() {
  const c = await ctx.account();
  const cal = (await calendarOf(c, "me")).id;
  const r = await recipe(c, pasta());
  const origin = await put(c, cal, MON, "dinner", r, 2);
  return { c, cal, recipe: r, origin, left: await putLeft(c, cal, origin) };
}
/** The same in Casa Milano, with 1 kg of spaghetti. */
async function home() {
  const h = await houseOf(await ctx.account(), await ctx.account());
  const r = await recipe(h.bianca, pasta());
  expect((await h.bianca.req("PUT", `/houses/${h.house.id}/recipe-shares/${r.id}`)).status).toBe(200);
  const pantry = await ok<PantrySummary>(h.bianca.req("POST", `/houses/${h.house.id}/pantries`, { name: "Dispensa" }), 201);
  await ok(h.bianca.req("POST", `/pantries/${pantry.id}/lots`, { ingredientId: spaghettiId, quantityState: "known", quantity: g(1000) }), 201);
  const origin = await put(h.bianca, h.cal.id, MON, "dinner", r);
  return { ...h, calId: h.cal.id, recipe: r, pantry, origin, left: await putLeft(h.giulia, h.cal.id, origin) };
}
const cookBody = (r: RecipeDetail, mealId: string, servings: number, pantryId: string | null, grams = 0) => ({
  operationId: crypto.randomUUID(),
  recipeVersionId: r.shownVersion.id,
  mealId,
  servings,
  feedback: null,
  note: null,
  consumption: pantryId ? { pantryId, adjustments: [{ ingredientId: spaghettiId, quantity: g(grams) }] } : null,
});

describe("writing them", () => {
  it("the leftovers say their meal, and the meal its leftovers and for how many it cooks", async () => {
    const w = await mine();
    expect(w.left).toMatchObject({ kind: "leftovers", title: "Avanzi di Carbonara", servings: 2, followTable: false, recipe: null, leftoversOf: { id: w.origin.id, date: MON, slot: "dinner", title: "Carbonara" }, leftoversProblem: null });
    expect(await read(w.c, w.cal, w.origin.id)).toMatchObject({ servings: 2, cookFor: 4, leftovers: [{ id: w.left.id, date: TUE, slot: "lunch", servings: 2 }], version: w.origin.version });
  });

  it("they are called after what their meal is now", async () => {
    const w = await mine();
    await ok(edit(w.c, w.cal, w.origin.id, { recipeId: (await recipe(w.c, pasta("Gricia"))).id }));
    expect((await read(w.c, w.cal, w.left.id)).title).toBe("Avanzi di Gricia");
  });

  it("only after the meal, at most seven days later, from a recipe that is still on", async () => {
    const w = await mine();
    const post = (o: Pick<Meal, "id">, over = {}) => w.c.req("POST", `/calendars/${w.cal}/meals`, leftoversBody(o, over));
    expect((await post(w.origin, { date: MON, slot: "dinner" })).status).toBe(422);
    expect((await post(w.origin, { date: SUN })).status).toBe(422);
    expect((await post(w.origin, { date: "2026-12-29" })).status).toBe(422);
    expect((await post(w.origin, { date: "2026-12-28", slot: "dessert" })).status).toBe(201);
    expect((await post(w.origin, { date: MON, slot: "dessert" })).status).toBe(201);
    expect((await post(await put(w.c, w.cal, MON, "lunch", "Da mamma"))).status).toBe(422);
    expect((await post(w.left, { date: WED })).status).toBe(422);
    const open = await ok(w.c.req("POST", `/calendars/${w.cal}/meals`, { kind: "undecided", date: MON, slot: "lunch", options: [] }), 201);
    expect(code(await post(open))).toEqual([409, "MEAL_UNDECIDED"]);
    await ok(w.c.req("POST", `/meals/${w.origin.id}/skip`));
    expect((await post(w.origin)).status).toBe(422);
    expect((await w.c.req("POST", `/calendars/${w.cal}/meals`, { ...leftoversBody(w.origin), servings: undefined })).status).toBe(422);
    expect((await post({ id: "non-un-id" })).status).toBe(422);
  });

  it("a meal of another calendar, or of someone else, is 404, and nothing is written", async () => {
    const w = await home();
    const own = (await calendarOf(w.bianca, "me")).id;
    const other = await mine();
    for (const [c, cal, origin] of [
      [w.bianca, own, w.origin],
      [w.bianca, w.calId, other.origin],
      [w.bianca, own, { id: UNKNOWN }],
      [other.c, w.calId, w.origin],
      [other.c, "non-un-id", other.origin],
    ] as const) {
      expect((await c.req("POST", `/calendars/${cal}/meals`, leftoversBody(origin))).status).toBe(404);
    }
    expect((await edit(w.bianca, w.calId, w.left.id, { leftoversOfMealId: other.origin.id })).status).toBe(404);
    expect((await ctx.db.select().from(s.meals).where(eq(s.meals.leftoversOfMealId, w.origin.id))).length).toBe(1);
  });

  it("the same request again, after a lost answer, writes them once", async () => {
    const w = await mine();
    const send = () => w.c.req("POST", `/calendars/${w.cal}/meals`, leftoversBody(w.origin, { date: WED }), { "Idempotency-Key": "avanzi-persi-1" });
    const [a, b] = [await ok(send(), 201), await ok(send(), 201)];
    expect(b.id).toBe(a.id);
    expect((await read(w.c, w.cal, w.origin.id)).cookFor).toBe(6);
  });

  it("two people at once: both leftovers are there, or the meal is gone first and nobody writes on it", async () => {
    const w = await home();
    await Promise.all([putLeft(w.bianca, w.calId, w.origin, { date: WED }), putLeft(w.giulia, w.calId, w.origin, { date: WED, slot: "dinner" })]);
    expect(await read(w.bianca, w.calId, w.origin.id)).toMatchObject({ cookFor: 8, leftovers: [{ date: TUE }, { slot: "lunch" }, { slot: "dinner" }] });
    const { version } = await read(w.bianca, w.calId, w.origin.id);
    const [gone, late] = await Promise.all([w.bianca.req("DELETE", `/meals/${w.origin.id}?expectedVersion=${version}`), w.giulia.req("POST", `/calendars/${w.calId}/meals`, leftoversBody(w.origin, { date: "2026-12-24" }))]);
    expect(gone.status).toBe(204);
    expect([201, 404]).toContain(late.status);
    if (late.status === 201) expect(await read(w.giulia, w.calId, late.json.id)).toMatchObject({ leftoversProblem: "gone", title: "Avanzi di Carbonara" });
  });
});

describe("when their meal changes", () => {
  it("moved after them: they stay and stop counting; moved back, they count again", async () => {
    const w = await mine();
    await ok(edit(w.c, w.cal, w.origin.id, { date: WED, slot: "dinner" }));
    expect(await read(w.c, w.cal, w.left.id)).toMatchObject({ date: TUE, servings: 2, leftoversProblem: "after", leftoversOf: { id: w.origin.id, date: WED } });
    expect(await read(w.c, w.cal, w.origin.id)).toMatchObject({ cookFor: 2, leftovers: [] });
    await ok(edit(w.c, w.cal, w.origin.id, { date: MON, slot: "dinner" }));
    expect((await read(w.c, w.cal, w.origin.id)).cookFor).toBe(4);
  });

  it("swapped with them, or too many days apart: the same", async () => {
    const w = await mine();
    const [a, b] = [await read(w.c, w.cal, w.origin.id), await read(w.c, w.cal, w.left.id)];
    expect((await w.c.req("POST", "/meals/swap", { first: { id: a.id, expectedVersion: a.version }, second: { id: b.id, expectedVersion: b.version } })).status).toBe(200);
    expect(await read(w.c, w.cal, w.left.id)).toMatchObject({ date: MON, leftoversProblem: "after" });
    await ok(edit(w.c, w.cal, w.left.id, { date: "2026-12-31", slot: "lunch" }));
    expect(await read(w.c, w.cal, w.left.id)).toMatchObject({ leftoversProblem: "too_far" });
  });

  it("deleted: they keep the last name, until it is put back", async () => {
    const w = await mine();
    await ok(edit(w.c, w.cal, w.origin.id, { recipeId: (await recipe(w.c, pasta("Gricia"))).id }));
    await drop(w.c, w.cal, w.origin.id);
    expect(await read(w.c, w.cal, w.left.id)).toMatchObject({ title: "Avanzi di Gricia", leftoversOf: null, leftoversProblem: "gone", servings: 2 });
    await ok(w.c.req("POST", `/meals/${w.origin.id}/restore`));
    expect(await read(w.c, w.cal, w.left.id)).toMatchObject({ leftoversProblem: null });
    await drop(w.c, w.cal, w.origin.id);
    // Deleted for good: the leftovers stay, without a meal behind.
    clock = new Date("2027-03-20T10:00:00.000Z");
    await runRetention(ctx.db, ctx.config, clock);
    clock = NOW;
    expect((await ctx.db.select().from(s.meals).where(eq(s.meals.id, w.origin.id))).length).toBe(0);
    expect(await read(w.c, w.cal, w.left.id)).toMatchObject({ title: "Avanzi di Gricia", leftoversProblem: "gone" });
  });

  it("skipped, or back to be decided: it says so", async () => {
    const w = await home();
    await ok(w.bianca.req("POST", `/meals/${w.origin.id}/skip`));
    expect((await read(w.bianca, w.calId, w.left.id)).leftoversProblem).toBe("skipped");
    await ok(w.bianca.req("DELETE", `/meals/${w.origin.id}/skip`));
    await ok(w.giulia.req("POST", `/meals/${w.origin.id}/alternatives`, { expectedVersion: (await read(w.giulia, w.calId, w.origin.id)).version, option: { kind: "free", text: "Pizza fuori" } }), 201);
    expect(await read(w.bianca, w.calId, w.left.id)).toMatchObject({ leftoversProblem: "undecided", title: "Avanzi di Carbonara" });
    // Nobody proposes alternatives to leftovers.
    expect((await w.giulia.req("POST", `/meals/${w.left.id}/alternatives`, { expectedVersion: (await read(w.giulia, w.calId, w.left.id)).version, option: { kind: "free", text: "Pizza fuori" } })).status).toBeGreaterThanOrEqual(400);
    expect((await read(w.bianca, w.calId, w.left.id)).kind).toBe("leftovers");
  });

  it("linked to another meal, or made a free entry", async () => {
    const w = await mine();
    const other = await put(w.c, w.cal, MON, "lunch", await recipe(w.c, pasta("Gricia")), 3);
    await drop(w.c, w.cal, w.origin.id);
    expect(await ok(edit(w.c, w.cal, w.left.id, { leftoversOfMealId: other.id }))).toMatchObject({ title: "Avanzi di Gricia", leftoversProblem: null });
    expect((await read(w.c, w.cal, other.id)).cookFor).toBe(5);
    expect((await edit(w.c, w.cal, other.id, { kind: "free" })).status).toBe(422);
    expect((await edit(w.c, w.cal, w.left.id, { kind: "free", servings: 2 })).status).toBe(422);
    expect(await ok(edit(w.c, w.cal, w.left.id, { kind: "free" }))).toMatchObject({ kind: "free", title: "Avanzi di Gricia", servings: null, leftoversProblem: null });
    expect((await read(w.c, w.cal, other.id)).cookFor).toBe(3);
  });

  it("copied: the leftovers come from the same meal; the meal is copied without its leftovers", async () => {
    const w = await mine();
    const copy = (id: string, date: string) => w.c.req("POST", `/meals/${id}/copy`, { date, slot: "dinner" });
    expect(await ok(copy(w.left.id, WED), 201)).toMatchObject({ leftoversOf: { id: w.origin.id }, servings: 2 });
    expect((await copy(w.left.id, "2026-12-30")).status).toBe(422);
    expect(await ok(copy(w.origin.id, "2026-12-26"), 201)).toMatchObject({ servings: 2, cookFor: 2, leftovers: [] });
    expect((await read(w.c, w.cal, w.origin.id)).cookFor).toBe(6);
    await drop(w.c, w.cal, w.origin.id);
    expect((await copy(w.left.id, WED)).status).toBe(422);
  });
});

describe("the shopping", () => {
  it("2 + 2 buys for 4, once, and says so; the leftovers aren't among what is not bought", async () => {
    const w = await mine();
    const list = await shop(w.c, w.cal, { from: MON, to: TUE, pantryId: null });
    expect(needs(list)).toEqual({ spaghetti: "400 g" });
    expect(list.selections).toHaveLength(1);
    expect(list.selections[0]!.meal).toMatchObject({ id: w.origin.id, split: { own: 2, leftovers: [{ date: TUE, slot: "lunch", servings: 2 }] } });
    expect(list.freeEntries).toEqual([]);
    // Tuesday's leftovers count even when the shopping stops on Monday.
    const again = await shop(w.c, w.cal, { from: MON, to: MON, pantryId: null, includeListedMealIds: [w.origin.id] });
    expect(needs(again)).toEqual({ spaghetti: "400 g" });
  });

  it("leftovers whose meal is bought in another shopping, or can't be read any more, are «Non nella spesa»", async () => {
    const w = await mine();
    await put(w.c, w.cal, TUE, "dinner", await recipe(w.c, input("Riso in bianco", 2, "160 g di riso")), 2);
    const list = await shop(w.c, w.cal, { from: TUE, to: TUE, pantryId: null });
    expect(needs(list)).toEqual({ riso: "160 g" });
    expect(list.freeEntries).toMatchObject([{ id: w.left.id, reason: "other" }]);
    await ok(w.c.req("DELETE", `/recipes/${w.recipe.id}`), 204);
    expect(await read(w.c, w.cal, w.left.id)).toMatchObject({ leftoversOf: { id: w.origin.id, cooked: false, available: false } });
    expect((await w.c.req("POST", `/calendars/${w.cal}/meals`, leftoversBody(w.origin, { date: WED }))).status).toBe(422);
  });

  it("the list is out of date when leftovers are added, changed, or no longer count", async () => {
    const w = await mine();
    const list = await shop(w.c, w.cal, { from: MON, to: TUE, pantryId: null });
    expect(await changesOf(w.c, list.id)).toEqual([]);
    await ok(edit(w.c, w.cal, w.left.id, { servings: 3 }));
    expect(await changesOf(w.c, list.id)).toHaveLength(1);
    expect((await get(w.c, list.id)).selections[0]!.meal!.split).toBeUndefined();
    expect(needs((await refresh(w.c, list.id)).list)).toEqual({ spaghetti: "500 g" });
    await drop(w.c, w.cal, w.left.id);
    expect(needs((await refresh(w.c, list.id)).list)).toEqual({ spaghetti: "200 g" });
  });

  it("leftovers without their meal buy nothing", async () => {
    const w = await mine();
    await put(w.c, w.cal, TUE, "dinner", await recipe(w.c, input("Riso in bianco", 2, "160 g di riso")), 2);
    await drop(w.c, w.cal, w.origin.id);
    const list = await shop(w.c, w.cal, { from: MON, to: TUE, pantryId: null });
    expect(needs(list)).toEqual({ riso: "160 g" });
  });
});

describe("cooking and eating", () => {
  const stock = async (c: Client, id: string) => Number(((await c.req("GET", `/pantries/${id}`)).json as PantryDetail).lots[0]!.quantity!.value);

  it("«Ho cucinato» takes for 4, once; «Mangiati» takes nothing and writes no history", async () => {
    const w = await home();
    const cookFor = (await read(w.bianca, w.calId, w.origin.id)).cookFor!;
    expect(cookFor).toBe(4);
    const body = cookBody(w.recipe, w.origin.id, cookFor, w.pantry.id, 400);
    await ok<CookingRecordResult>(w.bianca.req("POST", "/cooking-records", body), 201);
    await ok<CookingRecordResult>(w.bianca.req("POST", "/cooking-records", body), 200);
    expect(await stock(w.bianca, w.pantry.id)).toBe(600);

    clock = new Date(`${TUE}T14:00:00.000Z`);
    const [a, b] = await Promise.all([w.bianca, w.giulia].map((c) => ok(c.req("POST", `/meals/${w.left.id}/eaten`))));
    expect([a!.cooked !== null, a!.version]).toEqual([true, b!.version]);
    expect(await stock(w.bianca, w.pantry.id)).toBe(600);
    expect((await w.giulia.req("GET", "/cooking-records")).json.items).toEqual([]);
    expect((await w.bianca.req("GET", "/cooking-records")).json.items).toHaveLength(1);
    // Eaten, they were cooked for all the same.
    expect((await read(w.bianca, w.calId, w.origin.id)).cookFor).toBe(4);
  });

  it("once cooked, the people it was cooked for stay, whatever happens to the leftovers", async () => {
    const w = await home();
    await ok(w.bianca.req("POST", "/cooking-records", cookBody(w.recipe, w.origin.id, 4, null)), 201);
    await putLeft(w.bianca, w.calId, w.origin, { date: WED });
    expect(await read(w.bianca, w.calId, w.origin.id)).toMatchObject({ cookFor: 4, servings: 2 });
    const { version } = await read(w.bianca, w.calId, w.origin.id);
    await ok(w.bianca.req("DELETE", `/meals/${w.origin.id}/cooked?expectedVersion=${version}`));
    expect((await read(w.bianca, w.calId, w.origin.id)).cookFor).toBe(6);
  });

  it("leftovers added while «Ho cucinato» was open: the meal says what was confirmed, as the pantry does", async () => {
    const w = await home();
    await ok(w.bianca.req("POST", "/cooking-records", cookBody(w.recipe, w.origin.id, 2, w.pantry.id, 200)), 201);
    expect(await stock(w.bianca, w.pantry.id)).toBe(800);
    expect((await read(w.bianca, w.calId, w.origin.id)).cookFor).toBe(2);
  });

  it("eaten leftovers don't change until «Non li abbiamo mangiati»", async () => {
    const w = await mine();
    clock = new Date(`${TUE}T14:00:00.000Z`);
    const eaten = await ok(w.c.req("POST", `/meals/${w.left.id}/eaten`));
    for (const body of [{ servings: 3 }, { kind: "free" }, { date: WED }, { leftoversOfMealId: UNKNOWN }]) expect(code(await edit(w.c, w.cal, w.left.id, body))).toEqual([409, "MEAL_COOKED"]);
    expect((await w.c.req("DELETE", `/meals/${w.left.id}/cooked?expectedVersion=${eaten.version - 1}`)).status).toBe(409);
    expect((await ok(w.c.req("DELETE", `/meals/${w.left.id}/cooked?expectedVersion=${eaten.version}`))).cooked).toBeNull();
    await ok(edit(w.c, w.cal, w.left.id, { servings: 3 }));
  });

  it("only leftovers are eaten, not days ahead, and never someone else's", async () => {
    const w = await mine();
    const far = await putLeft(w.c, w.cal, w.origin, { date: "2026-12-24" });
    expect((await w.c.req("POST", `/meals/${w.origin.id}/eaten`)).status).toBe(422);
    expect((await w.c.req("POST", `/meals/${far.id}/eaten`)).status).toBe(422);
    const stranger = await ctx.account();
    for (const id of [w.left.id, UNKNOWN, "non-un-id"]) expect((await stranger.req("POST", `/meals/${id}/eaten`)).status).toBe(404);
    expect((await new Client(ctx.app).req("POST", `/meals/${w.left.id}/eaten`)).status).toBe(401);
    // Leftovers are neither cooked nor skipped.
    expect((await w.c.req("POST", "/cooking-records", cookBody(w.recipe, w.left.id, 2, null))).status).toBe(422);
    clock = new Date(`${TUE}T14:00:00.000Z`);
    expect((await w.c.req("POST", `/meals/${w.left.id}/skip`)).status).toBe(422);
    expect(await read(w.c, w.cal, w.left.id)).toMatchObject({ cooked: null, skipped: false });
  });
});

describe("the rest that reads the meals", () => {
  it("«Riempi i giorni vuoti» leaves their place alone, and doesn't propose their dish next to them", async () => {
    const w = await mine();
    const { places } = await ok<CalendarFillPreview>(w.c.req("POST", `/calendars/${w.cal}/fill/preview`, { from: TUE, to: WED, slots: ["lunch"] }));
    expect(places.map((p) => p.date)).toEqual([WED]);
    expect(places[0]!.suggestion?.recipe.id).not.toBe(w.recipe.id);
  });

  it("a house keeps them when who wrote them leaves, or deletes the account", async () => {
    const w = await home();
    await ok(w.giulia.req("POST", `/houses/${w.house.id}/leave`, {}));
    expect(await read(w.bianca, w.calId, w.left.id)).toMatchObject({ kind: "leftovers", leftoversProblem: null });
    expect((await w.giulia.req("POST", `/meals/${w.left.id}/eaten`)).status).toBe(404);
    const v = await home();
    await ok(v.bianca.req("POST", "/cooking-records", cookBody(v.recipe, v.origin.id, 4, null)), 201);
    // Whoever wrote the recipe goes: names stay, and the count too.
    await ok(v.bianca.req("PATCH", `/houses/${v.house.id}/members/${(await v.bianca.req("GET", `/houses/${v.house.id}`)).json.members.find((m: { displayName: string }) => m.displayName === "Giulia").id}`, { role: "admin" }));
    await ok(v.bianca.req("DELETE", "/me/data", { confirm: true }), 204);
    expect(await read(v.giulia, v.calId, v.left.id)).toMatchObject({ title: "Avanzi di Carbonara", leftoversProblem: null });
    expect((await read(v.giulia, v.calId, v.origin.id)).cookFor).toBe(4);
  });

  it("one's own account goes with its leftovers, and they are in the export", async () => {
    const w = await mine();
    expect(JSON.stringify((await w.c.req("GET", "/me/export")).json)).toContain("leftovers");
    await ok(w.c.req("DELETE", "/me/data", { confirm: true }), 204);
    expect((await ctx.db.select().from(s.meals).where(eq(s.meals.id, w.left.id))).length).toBe(0);
  });

  it("comments: leftovers can be talked about like any meal of the house", async () => {
    const w = await home();
    expect((await w.bianca.req("POST", `/meals/${w.left.id}/comments`, { body: "Le porto in ufficio" })).status).toBe(201);
    expect((await read(w.giulia, w.calId, w.left.id)).kind).toBe("leftovers");
  });
});
