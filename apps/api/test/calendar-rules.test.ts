import type { CalendarFillPreview, CalendarRule, CalendarRulePut, CalendarSuggestionsResponse, CalendarSummary, HouseDetail, HouseInviteCreated, RecipeDetail, RecipeInput } from "@boh/contracts";
import { schema as s } from "@boh/db";
import { parseIngredientsText, parseStepsText } from "@boh/domain";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client, createTestContext } from "./harness.ts";

/**
 * Step 10 of docs/algoritmi/calendario.md §14, «Regole dei pasti»: who can write them, one per place
 * and day, and that proposals and «Riempi» keep to them while a recipe put by hand does not.
 */

// Monday 21 December 2026 at 10:00 in Rome.
const NOW = new Date("2026-12-21T09:00:00Z");
const MONDAY = "2026-12-21";
const FRIDAY = "2026-12-25";
const UNKNOWN = "00000000-0000-4000-8000-00000000abcd";

let ctx: Awaited<ReturnType<typeof createTestContext>>;
beforeAll(async () => {
  ctx = await createTestContext({ catalog: true, now: () => NOW });
});
afterAll(async () => ctx?.dispose());

const recipe = (title: string, categories: RecipeInput["categories"], ingredientsText: string): RecipeInput => ({
  title,
  description: null,
  yield: { raw: "2 persone", kind: "servings", value: "2" },
  times: { prepMinutes: 10, cookMinutes: 15, restMinutes: null, activeMinutes: null, totalMinutes: 25, totalIsDerived: false },
  difficulty: "easy",
  categories,
  occasions: [],
  attributes: [],
  ingredients: parseIngredientsText(ingredientsText),
  steps: parseStepsText("Cuocete e servite."),
});
async function create(c: Client, input: RecipeInput): Promise<string> {
  const res = await c.req("POST", "/recipes", input);
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  return (res.json as RecipeDetail).id;
}
const calendarsOf = async (c: Client) => (await c.req("GET", "/calendars")).json.items as CalendarSummary[];
const mineOf = async (c: Client) => (await calendarsOf(c)).find((x) => x.owner.kind === "me")!;
async function put(c: Client, id: string, body: CalendarRulePut): Promise<CalendarRule[]> {
  const res = await c.req("PUT", `/calendars/${id}/rules`, body);
  expect(res.status, JSON.stringify(res.json)).toBe(200);
  return res.json.rules;
}
async function suggest(c: Client, id: string, body: object): Promise<CalendarSuggestionsResponse> {
  const res = await c.req("POST", `/calendars/${id}/suggestions`, body);
  expect(res.status, JSON.stringify(res.json)).toBe(200);
  return res.json;
}
/** Every recipe the place can propose, going through the draws. */
async function allProposed(c: Client, id: string, place: { date: string; slot: string }): Promise<string[]> {
  const titles = new Set<string>();
  const { poolSize } = await suggest(c, id, place);
  for (let draw = 0; draw < Math.ceil(poolSize / 3) + 1; draw++) for (const i of (await suggest(c, id, { ...place, draw })).items) titles.add(i.recipe.title);
  return [...titles].sort();
}
async function fill(c: Client, id: string, body: object): Promise<CalendarFillPreview["places"]> {
  const res = await c.req("POST", `/calendars/${id}/fill/preview`, body);
  expect(res.status, JSON.stringify(res.json)).toBe(200);
  return res.json.places;
}

describe("writing the rules", () => {
  it("401, 403, 404 and 422", async () => {
    const a = await ctx.account();
    const b = await ctx.account();
    const guest = new Client(ctx.app);
    await guest.guest();
    const anon = new Client(ctx.app);
    const { id } = await mineOf(a);
    const body = { slot: "dinner", weekday: 4, foods: ["pesce"] };
    const [rule] = await put(a, id, body as CalendarRulePut);
    for (const [method, path, sent] of [["PUT", "rules", body], ["DELETE", `rules/${rule!.id}`, undefined]] as const) {
      expect((await anon.req(method, `/calendars/${id}/${path}`, sent)).status).toBe(401);
      expect((await guest.req(method, `/calendars/${id}/${path}`, sent)).status).toBe(403);
      expect((await b.req(method, `/calendars/${id}/${path}`, sent)).status).toBe(404);
      expect((await a.req(method, `/calendars/${UNKNOWN}/${path}`, sent)).status).toBe(404);
      expect((await a.req(method, `/calendars/non-un-id/${path}`, sent)).status).toBe(404);
    }
    // Their own calendar with someone else's rule: not found, and still there.
    const theirs = await mineOf(b);
    expect((await b.req("DELETE", `/calendars/${theirs.id}/rules/${rule!.id}`)).status).toBe(404);
    expect((await a.req("DELETE", `/calendars/${id}/rules/non-un-id`)).status).toBe(404);
    for (const bad of [{ ...body, foods: [] }, { ...body, foods: ["carne"] }, { ...body, weekday: 7 }, { ...body, weekday: undefined }, { ...body, slot: "dessert" }]) expect((await a.req("PUT", `/calendars/${id}/rules`, bad)).status).toBe(422);
    expect((await mineOf(a)).rules).toEqual([rule]);
    expect(theirs.rules).toEqual([]);
  });

  it("one rule per place and day: saving again changes it, twice the same is one", async () => {
    const a = await ctx.account();
    const { id, version } = await mineOf(a);
    const [first] = await put(a, id, { slot: "breakfast", weekday: null, foods: ["dolci", "colazioni_merende", "dolci"] });
    expect(first).toMatchObject({ slot: "breakfast", weekday: null });
    expect([...first!.foods].sort()).toEqual(["colazioni_merende", "dolci"]);
    expect(await put(a, id, { slot: "breakfast", weekday: null, foods: ["dolci"] })).toEqual([{ ...first, foods: ["dolci"] }]);
    const both = await put(a, id, { slot: "breakfast", weekday: 6, foods: ["primi"] });
    expect(both.map((r) => r.weekday)).toEqual([null, 6]);

    const key = { "Idempotency-Key": "regola-0001-abcdef" };
    const friday = { slot: "dinner", weekday: 4, foods: ["pesce"] };
    const once = await a.req("PUT", `/calendars/${id}/rules`, friday, key);
    const twice = await a.req("PUT", `/calendars/${id}/rules`, friday, key);
    expect(once.status).toBe(200);
    expect(twice.json).toEqual(once.json);
    expect((await a.req("PUT", `/calendars/${id}/rules`, { ...friday, weekday: 3 }, key)).status).toBeGreaterThanOrEqual(400);

    const now = await mineOf(a);
    expect(now.rules).toEqual(once.json.rules);
    expect(now.version).toBe(version);
    const res = await a.req("DELETE", `/calendars/${id}/rules/${first!.id}`);
    expect(res.status).toBe(200);
    expect(res.json.rules).toHaveLength(2);
    expect((await a.req("DELETE", `/calendars/${id}/rules/${first!.id}`)).status).toBe(404);
  });

  it("in a house everyone reads and writes them, and a food the server no longer knows is left out", async () => {
    const bianca = await ctx.account();
    const giulia = await ctx.account();
    const h = (await bianca.req("POST", "/houses", { name: "Casa Regole", displayName: "Bianca" })).json as HouseDetail;
    const { token } = (await bianca.req("POST", `/houses/${h.id}/invites`, { maxUses: 3 })).json as HouseInviteCreated;
    expect((await giulia.req("POST", "/houses/join", { token, displayName: "Giulia" })).status).toBeLessThan(300);
    const of = async (c: Client) => (await calendarsOf(c)).find((x) => x.owner.kind === "house")!;
    const { id } = await of(bianca);
    const [rule] = await put(bianca, id, { slot: "dinner", weekday: 4, foods: ["pesce"] });
    expect((await of(giulia)).rules).toEqual([rule]);
    await put(giulia, id, { slot: "dinner", weekday: 4, foods: ["pesce", "primi"] });
    await ctx.db.update(s.calendarRules).set({ foods: ["pesce", "di_domani"] }).where(eq(s.calendarRules.id, rule!.id));
    expect((await of(bianca)).rules).toEqual([{ ...rule, foods: ["pesce"] }]);
  });
});

describe("keeping to the rules", () => {
  const FISH = "Salmone al forno di prova";
  const TUNA = "Pasta al tonno di prova";
  const SAUCE = "Spaghetti con le acciughe di prova";
  const VITELLO = "Vitello tonnato di prova";

  it("«pesce» is read from the ingredients, in proposals and in «Riempi»; the other days take everything", async () => {
    const a = await ctx.account();
    const { id } = await mineOf(a);
    await create(a, recipe(FISH, ["secondi"], "300 g di salmone fresco\n1 limone"));
    await create(a, recipe(TUNA, ["primi"], "160 g di spaghetti\n100 g di tonno sott'olio"));
    await create(a, recipe(SAUCE, ["primi"], "160 g di spaghetti\n4 acciughe sott'olio"));
    await create(a, recipe(VITELLO, ["secondi"], "300 g di vitello\n100 g di tonno sott'olio"));
    await put(a, id, { slot: "dinner", weekday: 4, foods: ["pesce"] });

    const friday = await allProposed(a, id, { date: FRIDAY, slot: "dinner" });
    expect(friday).toEqual(expect.arrayContaining([FISH, TUNA]));
    expect(friday).not.toContain(SAUCE);
    expect(friday).not.toContain(VITELLO);
    expect(await allProposed(a, id, { date: MONDAY, slot: "dinner" })).toEqual(expect.arrayContaining([SAUCE, VITELLO]));

    const places = await fill(a, id, { from: MONDAY, to: "2026-12-27", slots: ["dinner"] });
    expect(friday).toContain(places.find((p) => p.date === FRIDAY)!.suggestion!.recipe.title);
  });

  it("a day's rule replaces the every-day one", async () => {
    const a = await ctx.account();
    const { id } = await mineOf(a);
    await put(a, id, { slot: "lunch", weekday: null, foods: ["primi"] });
    await put(a, id, { slot: "lunch", weekday: 0, foods: ["secondi"] });
    const places = await fill(a, id, { from: MONDAY, to: "2026-12-23", slots: ["lunch"] });
    expect(places.map((p) => p.suggestion!.recipe.categories.includes(p.date === MONDAY ? "secondi" : "primi"))).toEqual([true, true, true]);
  });

  it("too strict: empty, it says so, and a recipe can still be put there by hand", async () => {
    const a = await ctx.account();
    const { id } = await mineOf(a);
    const mine = await create(a, recipe("Risotto di prova", ["primi"], "160 g di riso"));
    const [rule] = await put(a, id, { slot: "dinner", weekday: null, foods: ["pesce"] });
    expect(await suggest(a, id, { date: MONDAY, slot: "dinner" })).toMatchObject({ items: [], ruleExcludes: true });
    expect(await fill(a, id, { from: MONDAY, to: MONDAY, slots: ["dinner"] })).toEqual([{ date: MONDAY, slot: "dinner", suggestion: null, longerExist: false, ruleExcludes: true }]);
    const meal = await a.req("POST", `/calendars/${id}/meals`, { date: MONDAY, slot: "dinner", kind: "recipe", recipeId: mine });
    expect(meal.status, JSON.stringify(meal.json)).toBe(201);
    // The meal is still there after the rule changes, whatever it asks.
    await put(a, id, { slot: "dinner", weekday: null, foods: ["dolci"] });
    expect((await a.req("GET", `/calendars/${id}/days?from=${MONDAY}&to=${MONDAY}`)).json.days[0].meals).toHaveLength(1);
    await a.req("DELETE", `/calendars/${id}/rules/${rule!.id}`);
    expect((await suggest(a, id, { date: "2026-12-22", slot: "dinner" })).items.length).toBeGreaterThan(0);
  });

  it("without rules «Riempi» leaves out what is only a starter or a side", async () => {
    const a = await ctx.account();
    const { id } = await mineOf(a);
    const places = await fill(a, id, { from: MONDAY, to: "2027-01-03", slots: ["lunch", "dinner"] });
    const found = places.flatMap((p) => p.suggestion?.recipe ?? []);
    expect(found.length).toBeGreaterThan(0);
    const partial = ["antipasti", "aperitivi_snack", "contorni", "dolci", "colazioni_merende"];
    for (const r of found) expect(r.categories.length === 0 || r.categories.some((c) => !partial.includes(c)), r.title).toBe(true);
    // Asked by a rule, a side is fine.
    await put(a, id, { slot: "dinner", weekday: null, foods: ["contorni"] });
    const [side] = await fill(a, id, { from: MONDAY, to: MONDAY, slots: ["dinner"] });
    expect(side!.suggestion!.recipe.categories).toContain("contorni");
  });
});
