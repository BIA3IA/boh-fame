import type { CalendarDays, CalendarFillPreview, CalendarFillPreviewRequest, CalendarFillResult, CalendarSummary, HouseDetail, HouseInviteCreated, Meal, MealSlot, PantrySummary, RecipeDetail, RecipeInput } from "@boh/contracts";
import { schema as s } from "@boh/db";
import { addDays, parseIngredientsText, parseStepsText } from "@boh/domain";
import { and, eq, isNull } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LIMITS } from "../src/security/rate-limit.ts";
import { Client, createTestContext } from "./harness.ts";

/**
 * Step 8 of docs/algoritmi/calendario.md §14, «Riempi i giorni vuoti»: the preview saves nothing and
 * fills only what is empty; saving looks again at every place and every recipe, once per key. Which
 * recipes and why is in the domain's tests (`calendar-fill.test.ts`).
 */

// Monday 21 December 2026 at 10:00 in Rome.
const NOW = new Date("2026-12-21T09:00:00Z");
const MONDAY = "2026-12-21";
const TUESDAY = "2026-12-22";
const WEDNESDAY = "2026-12-23";
const THURSDAY = "2026-12-24";
const CHRISTMAS = "2026-12-25"; // Friday, national holiday
const SUNDAY = "2026-12-27";
const UNKNOWN = "00000000-0000-4000-8000-00000000abcd";

let ctx: Awaited<ReturnType<typeof createTestContext>>;
let guancialeId: string;
let spinaciId: string;

beforeAll(async () => {
  ctx = await createTestContext({ catalog: true, now: () => NOW });
  const c = new Client(ctx.app);
  const find = async (q: string) => ((await c.req("GET", `/ingredients/suggest?q=${encodeURIComponent(q)}`)).json.items as Array<{ id: string; name: string }>).find((i) => i.name === q)!.id;
  guancialeId = await find("guanciale");
  spinaciId = await find("spinaci");
});
afterAll(async () => ctx?.dispose());

const makeRecipe = (title: string, { ingredientsText, ...over }: Partial<RecipeInput> & { ingredientsText?: string } = {}): RecipeInput => ({
  title,
  description: null,
  yield: { raw: "2 persone", kind: "servings", value: "2" },
  times: { prepMinutes: 10, cookMinutes: 15, restMinutes: null, activeMinutes: null, totalMinutes: 25, totalIsDerived: false },
  difficulty: "easy",
  categories: ["dolci"],
  occasions: [],
  attributes: [],
  ingredients: parseIngredientsText(ingredientsText ?? "200 g di farina 00\n100 g di zucchero"),
  steps: parseStepsText("Cuocete e servite."),
  ...over,
});

const create = async (c: Client, input: RecipeInput): Promise<RecipeDetail> => {
  const res = await c.req("POST", "/recipes", input);
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  return res.json as RecipeDetail;
};
const calendarsOf = async (c: Client) => (await c.req("GET", "/calendars")).json.items as CalendarSummary[];
const mineOf = async (c: Client) => (await calendarsOf(c)).find((x) => x.owner.kind === "me")!;

async function preview(c: Client, id: string, body: CalendarFillPreviewRequest): Promise<CalendarFillPreview["places"]> {
  const res = await c.req("POST", `/calendars/${id}/fill/preview`, body);
  expect(res.status, JSON.stringify(res.json)).toBe(200);
  return (res.json as CalendarFillPreview).places;
}
type Item = { date: string; slot: MealSlot; recipeId: string };
const itemsOf = (places: CalendarFillPreview["places"]): Item[] => places.flatMap((p) => (p.suggestion ? [{ date: p.date, slot: p.slot, recipeId: p.suggestion.recipe.id }] : []));
async function fill(c: Client, id: string, items: Item[], key?: string): Promise<CalendarFillResult> {
  const res = await c.req("POST", `/calendars/${id}/fill`, { items }, key ? { "Idempotency-Key": key } : undefined);
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  return res.json as CalendarFillResult;
}
const liveMeals = (calendarId: string) => ctx.db.select().from(s.meals).where(and(eq(s.meals.calendarId, calendarId), isNull(s.meals.deletedAt)));

async function house(name: string) {
  const bianca = await ctx.account();
  const giulia = await ctx.account();
  const h = (await bianca.req("POST", "/houses", { name, displayName: "Bianca" })).json as HouseDetail;
  const { token } = (await bianca.req("POST", `/houses/${h.id}/invites`, { maxUses: 3 })).json as HouseInviteCreated;
  expect((await giulia.req("POST", "/houses/join", { token, displayName: "Giulia" })).status).toBeLessThan(300);
  const cal = (await calendarsOf(bianca)).find((c) => c.owner.kind === "house" && c.owner.houseId === h.id)!;
  return { bianca, giulia, h, cal };
}

describe("access and limits", () => {
  it("401, 403 and 404 before anything else, for both routes", async () => {
    const a = await ctx.account();
    const b = await ctx.account();
    const guest = new Client(ctx.app);
    await guest.guest();
    const anon = new Client(ctx.app);
    const cal = await mineOf(a);
    for (const [path, body] of [
      ["fill/preview", { from: MONDAY, to: MONDAY, slots: ["dinner"] }],
      ["fill", { items: [{ date: MONDAY, slot: "dinner", recipeId: UNKNOWN }] }],
    ] as const) {
      expect((await anon.req("POST", `/calendars/${cal.id}/${path}`, body)).status).toBe(401);
      expect((await guest.req("POST", `/calendars/${cal.id}/${path}`, body)).status).toBe(403);
      expect((await b.req("POST", `/calendars/${cal.id}/${path}`, body)).status).toBe(404);
      expect((await a.req("POST", `/calendars/${UNKNOWN}/${path}`, body)).status).toBe(404);
      expect((await a.req("POST", `/calendars/non-un-id/${path}`, body)).status).toBe(404);
    }
    expect(await liveMeals(cal.id)).toHaveLength(0);
  });

  it("422 for days backwards, more than 14, out of the window, no place, a place twice", async () => {
    const a = await ctx.account();
    const { id } = await mineOf(a);
    const ask = async (body: unknown) => (await a.req("POST", `/calendars/${id}/fill/preview`, body)).status;
    expect(await ask({ from: MONDAY, to: addDays(MONDAY, 13), slots: ["dinner"] })).toBe(200);
    expect(await ask({ from: MONDAY, to: addDays(MONDAY, 14), slots: ["dinner"] })).toBe(422);
    expect(await ask({ from: TUESDAY, to: MONDAY, slots: ["dinner"] })).toBe(422);
    expect(await ask({ from: MONDAY, to: "2026-02-30", slots: ["dinner"] })).toBe(422);
    expect(await ask({ from: addDays(MONDAY, 400), to: addDays(MONDAY, 401), slots: ["dinner"] })).toBe(422);
    expect(await ask({ from: MONDAY, to: MONDAY, slots: [] })).toBe(422);
    expect(await ask({ from: MONDAY, to: MONDAY, slots: ["dinner"], regenerate: { date: TUESDAY, slot: "dinner", step: 1 } })).toBe(422);
    const item = { date: MONDAY, slot: "dinner", recipeId: UNKNOWN };
    expect((await a.req("POST", `/calendars/${id}/fill`, { items: [] })).status).toBe(422);
    expect((await a.req("POST", `/calendars/${id}/fill`, { items: [item, item] })).status).toBe(422);
    expect((await a.req("POST", `/calendars/${id}/fill`, { items: [{ ...item, date: addDays(MONDAY, 400) }] })).status).toBe(422);
  });

  it("stops after the previews of `LIMITS.planFill`", async () => {
    const a = await ctx.account();
    const { id } = await mineOf(a);
    const body = { from: MONDAY, to: MONDAY, slots: ["dessert"] };
    for (let i = 0; i < LIMITS.planFill.limit; i++) expect((await a.req("POST", `/calendars/${id}/fill/preview`, body)).status).toBe(200);
    expect((await a.req("POST", `/calendars/${id}/fill/preview`, body)).status).toBe(429);
  });
});

describe("the preview", () => {
  it("fills every empty place, once per recipe in the week, the same twice, and saves nothing", async () => {
    const a = await ctx.account();
    const cal = await mineOf(a);
    const body: CalendarFillPreviewRequest = { from: MONDAY, to: SUNDAY, slots: ["lunch", "dinner"] };
    const first = await preview(a, cal.id, body);
    expect(first).toHaveLength(14);
    const ids = itemsOf(first).map((i) => i.recipeId);
    expect(ids.length).toBeGreaterThan(0);
    expect(new Set(ids).size).toBe(ids.length);
    expect(await preview(a, cal.id, body)).toEqual(first);
    // A place keeps its proposal's seed whatever the days asked: Monday lunch is drawn first in both.
    expect((await preview(a, cal.id, { from: MONDAY, to: MONDAY, slots: ["lunch"] }))[0]).toEqual(first[0]);
    expect(await liveMeals(cal.id)).toHaveLength(0);
  });

  it("a meal of any kind holds its place: free text, to be decided, skipped, cooked", async () => {
    const { bianca, cal } = await house("Casa Occupata");
    const recipe = itemsOf(await preview(bianca, cal.id, { from: MONDAY, to: MONDAY, slots: ["dinner"] }))[0]!.recipeId;
    const put = async (body: object) => {
      const res = await bianca.req("POST", `/calendars/${cal.id}/meals`, body);
      expect(res.status, JSON.stringify(res.json)).toBe(201);
      return res.json as Meal;
    };
    await put({ kind: "free", date: MONDAY, slot: "lunch", text: "avanzi" });
    await put({ kind: "undecided", date: TUESDAY, slot: "dinner" });
    const skipped = await put({ kind: "recipe", date: MONDAY, slot: "dinner", recipeId: recipe });
    expect((await bianca.req("POST", `/meals/${skipped.id}/skip`)).status).toBe(200);
    const cooked = await put({ kind: "recipe", date: MONDAY, slot: "dessert", recipeId: recipe });
    await ctx.db.update(s.meals).set({ cookedAt: NOW }).where(eq(s.meals.id, cooked.id));

    const places = await preview(bianca, cal.id, { from: MONDAY, to: TUESDAY, slots: ["lunch", "dinner", "dessert"] });
    expect(places.map((p) => `${p.date} ${p.slot}`)).toEqual([`${TUESDAY} lunch`, `${TUESDAY} dessert`]);
    // The recipe of the skipped and of the cooked meal is of this week: not proposed again.
    expect(itemsOf(places).map((i) => i.recipeId)).not.toContain(recipe);
    // Saving there anyway skips all four, whatever the kind.
    const other = itemsOf(places)[0]!.recipeId;
    const res = await fill(bianca, cal.id, [
      { date: MONDAY, slot: "lunch", recipeId: other },
      { date: MONDAY, slot: "dinner", recipeId: other },
      { date: MONDAY, slot: "dessert", recipeId: other },
      { date: TUESDAY, slot: "dinner", recipeId: other },
    ]);
    expect(res.created).toEqual([]);
    expect(res.skipped.map((x) => x.reason)).toEqual(["occupied", "occupied", "occupied", "occupied"]);
  });

  it("in «Mie» skips the places where I eat with a house, also when saving; not when I said I'm not there", async () => {
    const { bianca, giulia, cal } = await house("Casa Insieme");
    const mine = await mineOf(bianca);
    const meal = (await giulia.req("POST", `/calendars/${cal.id}/meals`, { kind: "free", date: TUESDAY, slot: "dinner", text: "pizza" })).json as Meal;
    const body: CalendarFillPreviewRequest = { from: TUESDAY, to: TUESDAY, slots: ["lunch", "dinner"] };
    const places = await preview(bianca, mine.id, body);
    expect(places.map((p) => p.slot)).toEqual(["lunch"]);
    const { recipeId } = itemsOf(places)[0]!;
    expect((await fill(bianca, mine.id, [{ date: TUESDAY, slot: "dinner", recipeId }])).skipped).toEqual([{ date: TUESDAY, slot: "dinner", reason: "occupied", by: "Giulia" }]);
    expect((await bianca.req("PUT", `/meals/${meal.id}/table/me`, { present: false })).status).toBe(200);
    expect((await preview(bianca, mine.id, body)).map((p) => p.slot)).toEqual(["lunch", "dinner"]);
  });

  it("«Rigenera» changes that place only, around the kept ones, and says when it was filled meanwhile", async () => {
    const a = await ctx.account();
    const cal = await mineOf(a);
    const body: CalendarFillPreviewRequest = { from: MONDAY, to: WEDNESDAY, slots: ["dinner"] };
    const shown = itemsOf(await preview(a, cal.id, body));
    expect(shown).toHaveLength(3);
    const again = async (step: number, seen: string[]) =>
      preview(a, cal.id, { ...body, regenerate: { date: TUESDAY, slot: "dinner", step, seen, kept: [shown[0]!, shown[2]!] } });
    const one = await again(1, [shown[1]!.recipeId]);
    expect(one).toHaveLength(1);
    expect(one[0]).toMatchObject({ date: TUESDAY, slot: "dinner" });
    expect(shown.map((x) => x.recipeId)).not.toContain(one[0]!.suggestion!.recipe.id);
    // The same request again gives the same; the next step something else.
    expect(await again(1, [shown[1]!.recipeId])).toEqual(one);
    const two = await again(2, [shown[1]!.recipeId, one[0]!.suggestion!.recipe.id]);
    expect([...shown.map((x) => x.recipeId), one[0]!.suggestion!.recipe.id]).not.toContain(two[0]!.suggestion!.recipe.id);
    // Ids that don't exist among the kept and the seen ones change nothing and break nothing.
    expect(await preview(a, cal.id, { ...body, regenerate: { date: TUESDAY, slot: "dinner", step: 1, seen: [UNKNOWN], kept: [{ date: MONDAY, slot: "dinner", recipeId: UNKNOWN }] } })).toHaveLength(1);

    await a.req("POST", `/calendars/${cal.id}/meals`, { kind: "free", date: TUESDAY, slot: "dinner", text: "avanzi" });
    expect(await again(3, [])).toEqual([]);
  });

  it("keeps to the minutes of weekdays, says when longer ones exist, and looks among them for one place", async () => {
    const a = await ctx.account();
    const cal = await mineOf(a);
    expect((await a.req("PATCH", `/calendars/${cal.id}`, { expectedVersion: cal.version, weekdayMaxMinutes: 5 })).status).toBe(200);
    const body: CalendarFillPreviewRequest = { from: THURSDAY, to: CHRISTMAS, slots: ["dinner"] };
    const [thursday, christmas] = await preview(a, cal.id, body);
    expect(thursday).toMatchObject({ suggestion: null, longerExist: true });
    expect(christmas!.suggestion).not.toBeNull();
    const [wider] = await preview(a, cal.id, { ...body, regenerate: { date: THURSDAY, slot: "dinner", step: 1, seen: [], kept: [], anyTime: true } });
    expect(wider!.suggestion).not.toBeNull();
  });

  it("an expiring lot pushes one meal, on a day it is still good", async () => {
    const a = await ctx.account();
    const cal = await mineOf(a);
    // The date only makes a recipe weigh more in the draw: with three of them, one run in eight drew none in time.
    for (let n = 1; n <= 30; n++) await create(a, makeRecipe(`Pasta agli spinaci ${n}`, { categories: ["primi"], ingredientsText: "300 g di spinaci\n200 g di spaghetti" }));
    const pantry = ((await a.req("GET", "/pantries")).json.items as PantrySummary[])[0] ?? ((await a.req("POST", "/pantries", { name: "Casa" })).json as PantrySummary);
    const lot = await a.req("POST", `/pantries/${pantry.id}/lots`, { ingredientId: spinaciId, quantityState: "known", quantity: { value: "300", unit: "g" }, expiresOn: WEDNESDAY });
    expect(lot.status, JSON.stringify(lot.json)).toBe(201);
    // Yesterday's, never marked as cooked: it doesn't say the spinach is gone.
    const past = await create(a, makeRecipe("Vellutata di spinaci", { categories: ["primi"], ingredientsText: "300 g di spinaci" }));
    expect((await a.req("POST", `/calendars/${cal.id}/meals`, { kind: "recipe", date: addDays(MONDAY, -1), slot: "dinner", recipeId: past.id })).status).toBe(201);
    const places = await preview(a, cal.id, { from: MONDAY, to: SUNDAY, slots: ["lunch", "dinner"] });
    const because = places.filter((p) => p.suggestion?.reason?.text.toLowerCase().includes("spinaci"));
    expect(because).toHaveLength(1);
    expect(because[0]!.date <= WEDNESDAY).toBe(true);
  });
});

describe("a house: who is at the table and what it can see", () => {
  it("never proposes a private recipe or one unfit for somebody, and never says why; saving checks again", async () => {
    const { bianca, giulia, h, cal } = await house("Casa Regole");
    const share = async (r: RecipeDetail) => expect((await bianca.req("PUT", `/houses/${h.id}/recipe-shares/${r.id}`)).status).toBe(200);
    const secret = await create(bianca, makeRecipe("Torta segreta"));
    const good = await create(bianca, makeRecipe("Biscotti di casa"));
    const eggs = await create(bianca, makeRecipe("Zabaione di prova", { ingredientsText: "4 uova\n100 g di zucchero" }));
    const unsure = await create(bianca, makeRecipe("Dolce misterioso", { ingredientsText: "100 g di ingredienteinventatoxxx\n50 g di zucchero" }));
    for (const r of [good, eggs, unsure]) await share(r);
    expect((await giulia.req("PUT", "/me/dietary", { allergens: ["uova"], avoidedIngredientIds: [guancialeId] })).status).toBe(200);

    const seen: string[] = [];
    for (let step = 1; step <= 12; step++) {
      const places = await preview(bianca, cal.id, { from: MONDAY, to: MONDAY, slots: ["dessert"], regenerate: { date: MONDAY, slot: "dessert", step, seen } });
      const raw = JSON.stringify(places);
      expect(raw).not.toContain(guancialeId);
      expect(raw).not.toContain('"uova"');
      expect(raw).not.toContain("Giulia");
      const id = itemsOf(places)[0]?.recipeId;
      if (!id || seen.includes(id)) break;
      seen.push(id);
    }
    expect(seen).toContain(good.id);
    for (const r of [secret, eggs, unsure]) expect(seen).not.toContain(r.id);

    const res = await fill(bianca, cal.id, [
      { date: MONDAY, slot: "dessert", recipeId: eggs.id },
      { date: TUESDAY, slot: "dessert", recipeId: secret.id },
      { date: WEDNESDAY, slot: "dessert", recipeId: UNKNOWN },
      { date: THURSDAY, slot: "dessert", recipeId: good.id },
      { date: CHRISTMAS, slot: "dessert", recipeId: unsure.id },
    ]);
    // A private recipe and one that doesn't exist answer the same; the reason names nobody.
    expect(res.skipped).toEqual([
      { date: MONDAY, slot: "dessert", reason: "not_for_table", by: null },
      { date: TUESDAY, slot: "dessert", reason: "gone", by: null },
      { date: WEDNESDAY, slot: "dessert", reason: "gone", by: null },
      { date: CHRISTMAS, slot: "dessert", reason: "not_for_table", by: null },
    ]);
    expect(res.created).toMatchObject([{ date: THURSDAY, slot: "dessert" }]);
    // As a meal put by hand: for who is at the table.
    const [meal] = await liveMeals(cal.id);
    expect(meal).toMatchObject({ kind: "recipe", recipeId: good.id, servings: 2, servingsFollowTable: true });
  });

  it("skips a recipe deleted between the preview and the save", async () => {
    const a = await ctx.account();
    const cal = await mineOf(a);
    const r = await create(a, makeRecipe("Crostata che sparisce"));
    expect((await a.req("DELETE", `/recipes/${r.id}`)).status).toBe(204);
    expect((await fill(a, cal.id, [{ date: MONDAY, slot: "dessert", recipeId: r.id }])).skipped[0]).toMatchObject({ reason: "gone" });
  });
});

describe("saving", () => {
  it("skips the place someone else filled meanwhile, says who, and never overwrites", async () => {
    const { bianca, giulia, cal } = await house("Casa Corsa");
    const items = itemsOf(await preview(bianca, cal.id, { from: MONDAY, to: THURSDAY, slots: ["dinner"] }));
    expect(items).toHaveLength(4);
    const hers = (await giulia.req("POST", `/calendars/${cal.id}/meals`, { kind: "free", date: THURSDAY, slot: "dinner", text: "sushi" })).json as Meal;
    const res = await fill(bianca, cal.id, items);
    expect(res.created).toHaveLength(3);
    expect(res.skipped).toEqual([{ date: THURSDAY, slot: "dinner", reason: "occupied", by: "Giulia" }]);
    const days = (await bianca.req("GET", `/calendars/${cal.id}/days?from=${THURSDAY}&to=${THURSDAY}`)).json as CalendarDays;
    expect(days.days[0]!.meals.map((m) => [m.id, m.title])).toEqual([[hers.id, "sushi"]]);
  });

  it("two people saving the same week at once leave one meal in each place", async () => {
    const { bianca, giulia, cal } = await house("Casa Insieme Adesso");
    const items = itemsOf(await preview(bianca, cal.id, { from: MONDAY, to: THURSDAY, slots: ["lunch", "dinner"] }));
    const [a, b] = await Promise.all([fill(bianca, cal.id, items), fill(giulia, cal.id, [...items].reverse())]);
    expect([a.created.length, b.created.length].sort()).toEqual([0, items.length].sort());
    const [loser, name] = a.created.length === 0 ? [a, "Giulia"] : [b, "Bianca"];
    expect(loser.skipped).toHaveLength(items.length);
    expect(loser.skipped.every((x) => x.reason === "occupied" && x.by === name)).toBe(true);
    const meals = await liveMeals(cal.id);
    expect(new Set(meals.map((m) => `${m.date} ${m.slot}`)).size).toBe(meals.length);
    expect(meals).toHaveLength(items.length);
  });

  it("a lost answer sent again saves once, also at the same moment; a new request after deleting fills again", async () => {
    const a = await ctx.account();
    const cal = await mineOf(a);
    const items = itemsOf(await preview(a, cal.id, { from: MONDAY, to: TUESDAY, slots: ["dinner"] }));
    const key = "riempi-settimana-0001";
    const first = await fill(a, cal.id, items, key);
    expect(first.created).toHaveLength(2);
    expect(await fill(a, cal.id, items, key)).toEqual(first);
    expect(await liveMeals(cal.id)).toHaveLength(2);
    // The same key for something else is refused.
    expect((await a.req("POST", `/calendars/${cal.id}/fill`, { items: items.slice(1) }, { "Idempotency-Key": key })).status).toBe(422);

    // Deleted, the same proposals can be put again: the page uses a new key for each confirmation.
    for (const m of first.created) expect((await a.req("DELETE", `/meals/${m.mealId}?expectedVersion=0`)).status).toBe(204);
    const [x, y] = await Promise.all([fill(a, cal.id, items, "riempi-settimana-0002"), fill(a, cal.id, items, "riempi-settimana-0002")]);
    expect(x).toEqual(y);
    expect(x.created).toHaveLength(2);
    expect(await liveMeals(cal.id)).toHaveLength(2);
  });
});
