import type { CalendarDays, CalendarSummary, HouseDetail, HouseInviteCreated, Meal, MealCommentList, MealOption, OptionHistory, OptionResult, RecipeDetail, RecipeInput, RecipeList } from "@boh/contracts";
import { addDays, parseIngredientsText, parseStepsText, zonedDate } from "@boh/domain";
import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { runRetention } from "../src/jobs/retention.ts";
import { type Client, createTestContext } from "./harness.ts";

/**
 * Step 4a of docs/algoritmi/calendario-proposte.md §14: the meal to be decided and its options.
 * Proposing, withdrawing, duplicates and limits, «Proponi un'alternativa», «Scegli questa» and
 * its «Annulla» (A.9), «Opzioni scartate», moving and copying, races and idempotency, the lines
 * in the comments, export, deletion and cleanup. The votes and the deadline (step 4b) are in
 * meal-votes.test.ts, the access matrix in houses-access.test.ts.
 */

let shift = 0;
const now = () => new Date(Date.now() + shift);
const minutes = (n: number) => (shift += n * 60_000);
const today = () => zonedDate(now());
const day = (n: number) => addDays(today(), n);

let ctx: Awaited<ReturnType<typeof createTestContext>>;
let recipes: { id: string; title: string }[];
beforeAll(async () => {
  ctx = await createTestContext({ catalog: true, now });
  const list = (await (await ctx.account()).req("GET", "/recipes?limit=8")).json as RecipeList;
  recipes = list.items.map((r) => ({ id: r.id, title: r.title }));
  expect(recipes.length).toBeGreaterThanOrEqual(6);
});
afterAll(async () => {
  await ctx.dispose();
});
afterEach(() => {
  shift = 0;
});

function privateRecipe(title: string): RecipeInput {
  return {
    title,
    description: null,
    yield: { raw: "4 persone", kind: "servings", value: "4" },
    times: { prepMinutes: 10, cookMinutes: 20, restMinutes: null, activeMinutes: null, totalMinutes: 30, totalIsDerived: false },
    difficulty: "easy",
    categories: [],
    occasions: [],
    attributes: [],
    ingredients: parseIngredientsText("320 g di spaghetti\n4 uova"),
    steps: parseStepsText("Cuocete la pasta."),
  };
}

/** Casa Milano: Bianca (admin) and Giulia, the house calendar and Bianca's own. */
async function house(context = ctx) {
  const bianca = await context.account();
  const giulia = await context.account();
  const h = (await bianca.req("POST", "/houses", { name: "Casa Milano", displayName: "Bianca" })).json as HouseDetail;
  const { token } = (await bianca.req("POST", `/houses/${h.id}/invites`, { maxUses: 5 })).json as HouseInviteCreated;
  const g = (await giulia.req("POST", "/houses/join", { token, displayName: "Giulia" })).json as HouseDetail;
  const calendars = (await bianca.req("GET", "/calendars")).json.items as CalendarSummary[];
  return { bianca, giulia, giuliaMemberId: g.me.memberId, house: h, token, cal: calendars.find((c) => c.owner.kind === "house")!.id, mine: calendars.find((c) => c.owner.kind === "me")!.id };
}

const free = (text: string) => ({ kind: "free" as const, text });
const recipe = (i: number) => ({ kind: "recipe" as const, recipeId: recipes[i]!.id });
const key = (k: string) => ({ "idempotency-key": `chiave-di-prova-${k}` });

async function ok<T>(res: Promise<{ status: number; json: unknown }>, status: number): Promise<T> {
  const r = await res;
  expect(r.status, JSON.stringify(r.json)).toBe(status);
  return r.json as T;
}
const refused = async (res: Promise<{ status: number; json: { error: { code: string; message: string; details?: Record<string, unknown> } } }>) => {
  const r = await res;
  return [r.status, r.json.error.code];
};
const put = (c: Client, cal: string, body: Record<string, unknown>) => ok<Meal>(c.req("POST", `/calendars/${cal}/meals`, { date: day(3), slot: "dinner", ...body }), 201);
const undecided = (c: Client, cal: string, options: unknown[] = [], over: Record<string, unknown> = {}) => put(c, cal, { kind: "undecided", options, ...over });
const propose = (c: Client, m: Meal, option: unknown, headers = {}) => c.req("POST", `/meals/${m.id}/options`, { option }, headers);
const choose = (c: Client, m: Meal, optionId: string, expectedRound = m.vote?.round ?? 1) => c.req("POST", `/meals/${m.id}/decision`, { optionId, expectedRound });
const undo = (c: Client, m: Meal) => c.req("DELETE", `/meals/${m.id}/decision?round=${m.decided!.round}&decidedVersion=${m.decided!.decidedVersion}`);
const history = (c: Client, m: Meal) => ok<OptionHistory>(c.req("GET", `/meals/${m.id}/options/history`), 200);
async function read(c: Client, cal: string, id: string, on = day(3)): Promise<Meal> {
  const d = await ok<CalendarDays>(c.req("GET", `/calendars/${cal}/days?from=${addDays(on, -10)}&to=${addDays(on, 10)}`), 200);
  return d.days.flatMap((x) => x.meals).find((m) => m.id === id)!;
}
const titles = (options: readonly Pick<MealOption, "title">[] | undefined) => options?.map((o) => o.title);

describe("putting a meal to be decided (§3.1)", () => {
  it("in a house follows the table; its options are the proposer's, a double counts once", async () => {
    const w = await house();
    const m = await undecided(w.bianca, w.cal, [recipe(0), free("Pizza fuori"), free(" pizza fuori! ")]);
    expect(m).toMatchObject({ kind: "undecided", title: "Da decidere", recipe: null, servings: 2, followTable: true, decided: null, discardedCount: 0, vote: { round: 1, open: true } });
    expect(titles(m.vote!.options)).toEqual([recipes[0]!.title, "pizza fuori!"]);
    expect(m.vote!.options[0]).toMatchObject({ mine: true, canWithdraw: true, canRemove: false, selectable: true, wasMeal: false, proposedBy: { name: "Bianca", inHouse: true } });
    const seen = await read(w.giulia, w.cal, m.id);
    expect(seen.vote!.options[0]).toMatchObject({ mine: false, canWithdraw: false, canRemove: false });
    // «Non ci sono» lowers the people like on a recipe.
    expect((await ok<Meal>(w.giulia.req("PUT", `/meals/${m.id}/table/me`, { present: false }), 200)).servings).toBe(1);
  });

  it("empty is fine; in one's own calendar the people are by hand or not known yet", async () => {
    const w = await house();
    expect((await undecided(w.bianca, w.cal)).vote!.options).toEqual([]);
    expect(await undecided(w.bianca, w.mine, [], { servings: 3 })).toMatchObject({ servings: 3, followTable: false, createdBy: null });
    const m = await undecided(w.bianca, w.mine, Array.from({ length: 6 }, (_, i) => free(`idea ${i}`)), { slot: "lunch" });
    expect(m.servings).toBeNull();
    expect(m.vote!.options.every((o) => o.mine && o.proposedBy === null)).toBe(true);
  });

  it("refuses five options of one person in a house, a past day, and a recipe the house can't open", async () => {
    const w = await house();
    const at = (body: Record<string, unknown>) => refused(w.bianca.req("POST", `/calendars/${w.cal}/meals`, { kind: "undecided", date: day(3), slot: "dinner", ...body }));
    expect(await at({ options: Array.from({ length: 5 }, (_, i) => free(`idea ${i}`)) })).toEqual([422, "VALIDATION_FAILED"]);
    expect(await at({ date: day(-1) })).toEqual([422, "VALIDATION_FAILED"]);
    const own = await ok<RecipeDetail>(w.bianca.req("POST", "/recipes", privateRecipe("Lasagne segrete")), 201);
    expect(await at({ options: [{ kind: "recipe", recipeId: own.id }] })).toEqual([404, "NOT_FOUND"]);
    // Nothing of the refused ones stayed.
    expect((await ok<CalendarDays>(w.bianca.req("GET", `/calendars/${w.cal}/days?from=${day(-1)}&to=${day(3)}`), 200)).days.flatMap((d) => d.meals)).toEqual([]);
  });
});

describe("proposing and withdrawing (§4)", () => {
  it("anyone in the house proposes; the same twice is the one there; private recipes need sharing", async () => {
    const w = await house();
    const m = await undecided(w.bianca, w.cal, [recipe(0)]);
    const added = await ok<OptionResult>(propose(w.giulia, m, free("Sushi")), 201);
    expect(added).toMatchObject({ created: true, meal: { version: m.version } });
    const again = await ok<OptionResult>(propose(w.giulia, m, recipe(0)), 200);
    expect(again).toMatchObject({ created: false, optionId: m.vote!.options[0]!.id });
    const own = await ok<RecipeDetail>(w.giulia.req("POST", "/recipes", privateRecipe("Lasagne di Giulia")), 201);
    expect(await refused(propose(w.giulia, m, { kind: "recipe", recipeId: own.id }))).toEqual([404, "NOT_FOUND"]);
    await ok(w.giulia.req("PUT", `/houses/${w.house.id}/recipe-shares/${own.id}`), 200);
    const { optionId } = await ok<OptionResult>(propose(w.giulia, m, { kind: "recipe", recipeId: own.id }), 201);
    // Not shared any more: the saved title stays, it can't be chosen, and it comes back with the share.
    expect((await w.giulia.req("DELETE", `/houses/${w.house.id}/recipe-shares/${own.id}`)).status).toBe(204);
    const seen = (await read(w.bianca, w.cal, m.id)).vote!.options.find((o) => o.id === optionId)!;
    expect(seen).toMatchObject({ title: "Lasagne di Giulia", selectable: false, recipe: { available: false, unavailable: "not_shared" } });
    expect(await refused(choose(w.bianca, m, optionId))).toEqual([422, "RECIPE_UNAVAILABLE"]);
    await ok(w.giulia.req("PUT", `/houses/${w.house.id}/recipe-shares/${own.id}`), 200);
    await ok(choose(w.bianca, m, optionId), 200);
  });

  it("stops at four of a person and six of a meal, and withdrawing makes room", async () => {
    const w = await house();
    const m = await undecided(w.bianca, w.cal, ["a", "b", "c", "d"].map(free));
    const fifth = await propose(w.bianca, m, free("e"));
    expect([fifth.status, fifth.json.error.code, fifth.json.error.message]).toEqual([409, "OPTIONS_FULL", "Hai già proposto 4 opzioni: ritirane una per aggiungerne un'altra."]);
    await ok(propose(w.giulia, m, free("e")), 201);
    await ok(propose(w.giulia, m, free("f")), 201);
    expect(await refused(propose(w.giulia, m, free("g")))).toEqual([409, "OPTIONS_FULL"]);
    // Giulia doesn't take away Bianca's; Bianca manages the house and may take away Giulia's.
    const all = (await read(w.bianca, w.cal, m.id)).vote!.options;
    expect(await refused(w.giulia.req("DELETE", `/meals/${m.id}/options/${all[0]!.id}`))).toEqual([403, "FORBIDDEN"]);
    expect(all[5]).toMatchObject({ canRemove: true, canWithdraw: false });
    const url = `/meals/${m.id}/options/${all[5]!.id}`;
    expect((await w.bianca.req("DELETE", url)).status).toBe(204);
    expect((await w.bianca.req("DELETE", url)).status).toBe(204);
    // Only who took it away brings it back; «Annulla» twice is once.
    expect(await refused(w.giulia.req("POST", `${url}/restore`))).toEqual([403, "FORBIDDEN"]);
    expect(await ok<OptionResult>(w.bianca.req("POST", `${url}/restore`), 200)).toMatchObject({ optionId: all[5]!.id, created: true });
    expect(await ok<OptionResult>(w.bianca.req("POST", `${url}/restore`), 200)).toMatchObject({ created: false });
    // Withdrawn without votes it leaves no history.
    expect((await w.bianca.req("DELETE", url)).status).toBe(204);
    expect((await read(w.bianca, w.cal, m.id)).discardedCount).toBe(0);
    await ok(propose(w.giulia, m, free("g")), 201);
    expect(await refused(w.bianca.req("POST", `${url}/restore`))).toEqual([409, "OPTIONS_FULL"]);
    minutes(11);
    expect(await refused(w.bianca.req("POST", `${url}/restore`))).toEqual([410, "GONE"]);
  });

  it("bringing back something proposed again meanwhile answers with the one there", async () => {
    const w = await house();
    const m = await undecided(w.bianca, w.cal, [free("Sushi")]);
    const url = `/meals/${m.id}/options/${m.vote!.options[0]!.id}`;
    await w.bianca.req("DELETE", url);
    const { optionId } = await ok<OptionResult>(propose(w.giulia, m, free("sushi")), 201);
    expect(await ok<OptionResult>(w.bianca.req("POST", `${url}/restore`), 200)).toMatchObject({ optionId, created: false });
  });

  it("after the day one only chooses", async () => {
    const w = await house();
    const m = await undecided(w.bianca, w.cal, [free("Sushi"), free("Pizza")], { date: today(), closeRule: "manual" });
    const [sushi, pizza] = m.vote!.options;
    minutes(24 * 60);
    expect((await read(w.bianca, w.cal, m.id, m.date)).vote).toMatchObject({ open: false, options: [{ canWithdraw: false }, { canWithdraw: false }] });
    expect(await refused(propose(w.bianca, m, free("Ramen")))).toEqual([409, "VOTE_CLOSED"]);
    expect(await refused(w.bianca.req("DELETE", `/meals/${m.id}/options/${pizza!.id}`))).toEqual([409, "VOTE_CLOSED"]);
    const decided = await ok<Meal>(choose(w.giulia, m, sushi!.id), 200);
    expect(await refused(w.bianca.req("POST", `/meals/${m.id}/alternatives`, { expectedVersion: decided.version, option: free("Ramen") }))).toEqual([409, "VOTE_CLOSED"]);
    expect((await undo(w.bianca, decided)).status).toBe(204);
  });
});

describe("«Scegli questa» and «Annulla» (§3.3, A.9)", () => {
  it("the same meal becomes the option: id, comments, table and guests stay; the others are discarded", async () => {
    const w = await house();
    const m = await undecided(w.bianca, w.cal, [recipe(0), free("Sushi")]);
    await ok(w.giulia.req("POST", `/meals/${m.id}/comments`, { body: "bon, mi piace" }), 201);
    await ok(w.bianca.req("POST", `/meals/${m.id}/guests`, { name: "Luca" }), 201);
    const decided = await ok<Meal>(choose(w.giulia, m, m.vote!.options[0]!.id), 200);
    expect(decided).toMatchObject({ id: m.id, kind: "recipe", title: recipes[0]!.title, recipe: { id: recipes[0]!.id }, servings: 3, followTable: true, vote: null, discardedCount: 1, version: m.version + 1 });
    expect(decided.decided).toMatchObject({ round: 1, how: "chosen", by: { name: "Giulia", inHouse: true }, decidedVersion: m.version + 1, undoUntil: expect.any(String) });
    expect(decided.table!.guests).toHaveLength(1);
    const list = await ok<MealCommentList>(w.bianca.req("GET", `/meals/${m.id}/comments`), 200);
    expect(list.items.map((c) => c.vote?.kind ?? c.body)).toEqual(["meal_undecided", "option_added", "option_added", "bon, mi piace", "decided"]);
    expect(list.items.at(-1)).toMatchObject({ kind: "decided", author: { name: "Giulia" }, vote: { title: recipes[0]!.title, how: "chosen", votes: 1, tableMembers: 2 } });
    // The same tap again changes nothing; someone else reads who was faster.
    expect(await ok<Meal>(choose(w.giulia, m, m.vote!.options[0]!.id), 200)).toEqual(decided);
    const late = await choose(w.bianca, m, m.vote!.options[1]!.id);
    expect([late.status, late.json.error.code, late.json.error.message]).toEqual([409, "VOTE_CLOSED", `Giulia ha appena scelto: ${recipes[0]!.title}.`]);
    expect(late.json.error.details.meal.id).toBe(m.id);
    expect(await refused(propose(w.bianca, m, free("Ramen")))).toEqual([409, "VOTE_CLOSED"]);
    // A new recipe by hand: not «Scelto da» any more, the history stays (§7.3).
    const changed = await ok<Meal>(w.bianca.req("PATCH", `/meals/${m.id}`, { expectedVersion: decided.version, recipeId: recipes[1]!.id }), 200);
    expect(changed).toMatchObject({ decided: null, discardedCount: 1 });
    expect((await undo(w.bianca, decided)).status).toBe(409);
  });

  it("a free text has no people; «Annulla» gives back the ones set by hand and all the options", async () => {
    const w = await house();
    const m = await undecided(w.bianca, w.cal, [recipe(0), free("Sushi")]);
    const five = await ok<Meal>(w.bianca.req("PATCH", `/meals/${m.id}`, { expectedVersion: m.version, servings: 5 }), 200);
    expect(five).toMatchObject({ servings: 5, followTable: false });
    const withdrawn = await ok<OptionResult>(propose(w.giulia, m, free("Ramen")), 201);
    await w.giulia.req("DELETE", `/meals/${m.id}/options/${withdrawn.optionId}`);
    const decided = await ok<Meal>(choose(w.bianca, m, m.vote!.options[1]!.id), 200);
    expect(decided).toMatchObject({ kind: "free", title: "Sushi", servings: null, followTable: false, recipe: null });
    // Giulia takes back Bianca's choice: anyone in the house can.
    expect((await undo(w.giulia, decided)).status).toBe(204);
    const back = await read(w.bianca, w.cal, m.id);
    expect(back).toMatchObject({ kind: "undecided", title: "Da decidere", servings: 5, followTable: false, decided: null, discardedCount: 0 });
    // What was withdrawn before the choice stays withdrawn.
    expect(titles(back.vote!.options)).toEqual([recipes[0]!.title, "Sushi"]);
    // Sent twice, the second finds it open already.
    expect((await undo(w.giulia, decided)).status).toBe(204);
    const list = await ok<MealCommentList>(w.bianca.req("GET", `/meals/${m.id}/comments`), 200);
    expect(list.items.filter((c) => c.kind === "decision_undone")).toHaveLength(1);
  });

  it("people who followed the table are counted again when taking back", async () => {
    const w = await house();
    const m = await undecided(w.bianca, w.cal, [free("Sushi")]);
    const decided = await ok<Meal>(choose(w.bianca, m, m.vote!.options[0]!.id), 200);
    await ok(w.giulia.req("PUT", `/meals/${m.id}/table/me`, { present: false }), 200);
    expect((await undo(w.bianca, decided)).status).toBe(204);
    expect(await read(w.bianca, w.cal, m.id)).toMatchObject({ servings: 1, followTable: true });
  });

  it("lasts ten minutes, and not past a change", async () => {
    const w = await house();
    const m = await undecided(w.bianca, w.cal, [free("Sushi"), free("Pizza")]);
    const decided = await ok<Meal>(choose(w.bianca, m, m.vote!.options[0]!.id), 200);
    const noted = await ok<Meal>(w.giulia.req("PATCH", `/meals/${m.id}`, { expectedVersion: decided.version, note: "alle 20" }), 200);
    // Still «Scelto da Bianca», but nothing to take back.
    expect(noted.decided).toMatchObject({ by: { name: "Bianca" }, undoUntil: null });
    const changed = await undo(w.bianca, decided);
    expect([changed.status, changed.json.error.message]).toEqual([409, "Il pasto è cambiato dopo la scelta: proponi un'alternativa."]);
    minutes(11);
    expect(await refused(undo(w.bianca, decided))).toEqual([410, "GONE"]);
    expect((await w.bianca.req("DELETE", `/meals/${m.id}/decision`)).status).toBe(422);
  });

  it("a late «Annulla» of an old choice never undoes a new one in the same round (A.9)", async () => {
    const w = await house();
    const m = await undecided(w.bianca, w.cal, [free("A"), free("B")]);
    const [a, b] = m.vote!.options;
    const first = await ok<Meal>(choose(w.bianca, m, a!.id), 200);
    expect((await undo(w.bianca, first)).status).toBe(204);
    const second = await ok<Meal>(choose(w.giulia, m, b!.id), 200);
    expect((await undo(w.bianca, first)).status).toBe(409);
    expect(await read(w.bianca, w.cal, m.id)).toMatchObject({ kind: "free", title: "B", version: second.version });
  });
});

describe("«Proponi un'alternativa» and «Opzioni scartate» (§3.4, §7)", () => {
  it("the meal goes back to be decided, with what it was first, and the history keeps every round", async () => {
    const w = await house();
    const m = await put(w.giulia, w.cal, { kind: "recipe", recipeId: recipes[0]!.id });
    const voted = await ok<Meal>(w.bianca.req("POST", `/meals/${m.id}/alternatives`, { expectedVersion: m.version, option: free("Sushi") }), 201);
    expect(voted).toMatchObject({ id: m.id, kind: "undecided", recipe: null, servings: 2, followTable: true, version: m.version + 1, vote: { round: 1 } });
    expect(voted.vote!.options).toMatchObject([
      { title: recipes[0]!.title, wasMeal: true, proposedBy: { name: "Giulia" }, mine: false },
      { title: "Sushi", wasMeal: false, proposedBy: { name: "Bianca" }, mine: true },
    ]);
    const sushi = await ok<Meal>(choose(w.bianca, voted, voted.vote!.options[1]!.id), 200);
    const second = await ok<Meal>(w.giulia.req("POST", `/meals/${m.id}/alternatives`, { expectedVersion: sushi.version, option: free("Ramen") }), 201);
    // The recipe discarded in round one is not back by itself; the people are there again.
    expect(second).toMatchObject({ vote: { round: 2 }, discardedCount: 1, servings: 2, followTable: true });
    // By votes: Giulia had put the meal and proposes, so her only vote is on what she proposes.
    expect(titles(second.vote!.options)).toEqual(["Ramen", "Sushi"]);
    const h = await history(w.giulia, m);
    expect(h).toMatchObject({ currentWithdrawn: [], rounds: [{ round: 1, how: "chosen", decidedBy: { name: "Bianca" }, chosenOptionId: voted.vote!.options[1]!.id }] });
    const old = h.rounds[0]!.options.find((o) => o.status === "discarded")!;
    // «Riproponi»: a new option, by who asks for it; the old one stays discarded.
    const again = await ok<OptionResult>(propose(w.bianca, second, { kind: "again", optionId: old.id }), 201);
    expect(again.optionId).not.toBe(old.id);
    expect(again.meal).toMatchObject({ discardedCount: 1 });
    expect(again.meal.vote!.options.find((o) => o.id === again.optionId)).toMatchObject({ title: recipes[0]!.title, mine: true, wasMeal: false });
    expect((await history(w.giulia, m)).rounds[0]!.options.map((o) => o.status).sort()).toEqual(["chosen", "discarded"]);
    // The first line says it was an alternative.
    const list = await ok<MealCommentList>(w.giulia.req("GET", `/meals/${m.id}/comments`), 200);
    expect(list.items[0]).toMatchObject({ kind: "vote_opened", author: { name: "Bianca" }, vote: { title: "Sushi" } });
  });

  it("refuses the same dish, a meal already open, an old version, and another meal's option", async () => {
    const w = await house();
    const m = await put(w.giulia, w.cal, { kind: "free", text: "Sushi" });
    const alt = (body: Record<string, unknown>) => w.bianca.req("POST", `/meals/${m.id}/alternatives`, { expectedVersion: m.version, ...body });
    expect(await refused(alt({ option: free("sushi!") }))).toEqual([422, "VALIDATION_FAILED"]);
    expect(await refused(alt({ option: free("Ramen"), expectedVersion: 7 }))).toEqual([409, "VERSION_CONFLICT"]);
    const other = await undecided(w.bianca, w.cal, [free("Pizza")], { slot: "lunch" });
    expect(await refused(alt({ option: { kind: "again", optionId: other.vote!.options[0]!.id } }))).toEqual([404, "NOT_FOUND"]);
    await ok(alt({ option: free("Ramen") }), 201);
    expect(await refused(alt({ option: free("Pizza") }))).toEqual([409, "MEAL_UNDECIDED"]);
    expect(await refused(propose(w.bianca, m, { kind: "again", optionId: other.vote!.options[0]!.id }))).toEqual([404, "NOT_FOUND"]);
  });

  it("a meal whose recipe was deleted can still get an alternative; ten rounds are the most", async () => {
    const w = await house();
    const own = await ok<RecipeDetail>(w.bianca.req("POST", "/recipes", privateRecipe("Torta di prova")), 201);
    const m = await put(w.bianca, w.mine, { kind: "recipe", recipeId: own.id });
    await ctx.db.execute(sql`update meals set recipe_id = null where id = ${m.id}`);
    const voted = await ok<Meal>(w.bianca.req("POST", `/meals/${m.id}/alternatives`, { expectedVersion: m.version, option: free("Gelato") }), 201);
    expect(voted.vote!.options[0]).toMatchObject({ title: "Torta di prova", wasMeal: true, selectable: false, recipe: { id: null, available: false, unavailable: "gone" } });
    const decided = await ok<Meal>(choose(w.bianca, voted, voted.vote!.options[1]!.id), 200);
    await ctx.db.execute(sql`update meals set vote_round = 10, decided_at = null, decided_how = null, decided_version = null where id = ${m.id}`);
    expect(await refused(w.bianca.req("POST", `/meals/${m.id}/alternatives`, { expectedVersion: decided.version, option: free("Ramen") }))).toEqual([409, "ROUND_LIMIT"]);
  });
});

describe("moving, copying, deleting (§7.3)", () => {
  it("moves and swaps with everything, and keeps its recipe out of reach", async () => {
    const w = await house();
    const m = await undecided(w.bianca, w.cal, [free("Sushi")]);
    const other = await put(w.bianca, w.cal, { kind: "free", text: "Da mamma", date: day(4) });
    const moved = await ok<Meal>(w.giulia.req("PATCH", `/meals/${m.id}`, { expectedVersion: m.version, date: day(5), note: "decidiamo" }), 200);
    expect(moved).toMatchObject({ date: day(5), note: "decidiamo", vote: { options: [{ title: "Sushi" }] } });
    await ok(w.giulia.req("POST", "/meals/swap", { first: { id: m.id, expectedVersion: moved.version }, second: { id: other.id, expectedVersion: other.version } }), 200);
    const swapped = await read(w.bianca, w.cal, m.id);
    expect(swapped).toMatchObject({ date: day(4), vote: { options: [{ title: "Sushi" }] } });
    expect(await refused(w.bianca.req("PATCH", `/meals/${m.id}`, { expectedVersion: swapped.version, recipeId: recipes[0]!.id }))).toEqual([409, "MEAL_UNDECIDED"]);
    expect(await refused(w.bianca.req("PATCH", `/meals/${m.id}`, { expectedVersion: swapped.version, text: "Ramen" }))).toEqual([409, "MEAL_UNDECIDED"]);
  });

  it("a copy takes the options asked for, never fewer in silence", async () => {
    const w = await house();
    const m = await undecided(w.bianca, w.cal, ["a", "b", "c"].map(free));
    for (const t of ["d", "e"]) await ok(propose(w.giulia, m, free(t)), 201);
    const all = (await read(w.bianca, w.cal, m.id)).vote!.options;
    const copy = (c: Client, body: Record<string, unknown> = {}) => c.req("POST", `/meals/${m.id}/copy`, { date: day(6), slot: "dinner", ...body });
    expect(await refused(copy(w.giulia))).toEqual([422, "VALIDATION_FAILED"]);
    expect(await refused(copy(w.giulia, { optionIds: all.map((o) => o.id) }))).toEqual([422, "VALIDATION_FAILED"]);
    const copied = await ok<Meal>(copy(w.giulia, { optionIds: [all[4]!.id, all[0]!.id] }), 201);
    expect(copied).toMatchObject({ kind: "undecided", vote: { round: 1 }, discardedCount: 0, comments: { count: 0 } });
    expect(copied.vote!.options.map((o) => [o.title, o.mine])).toEqual([["a", true], ["e", true]]);
    expect(await refused(copy(w.giulia, { date: day(-1), optionIds: [] }))).toEqual([422, "VALIDATION_FAILED"]);
    // A decided meal copies as a plain one, without history.
    const decided = await ok<Meal>(choose(w.bianca, m, all[0]!.id), 200);
    expect(await ok<Meal>(copy(w.bianca, { date: day(7) }), 201)).toMatchObject({ kind: "free", title: "a", decided: null, discardedCount: 0, vote: null });
    expect(decided.discardedCount).toBe(4);
  });

  it("comes back from a deletion as it was", async () => {
    const w = await house();
    const m = await undecided(w.bianca, w.cal, [free("Sushi"), recipe(1)]);
    expect((await w.giulia.req("DELETE", `/meals/${m.id}?expectedVersion=${m.version}`)).status).toBe(204);
    expect((await propose(w.bianca, m, free("Ramen"))).status).toBe(404);
    expect((await w.bianca.req("GET", `/meals/${m.id}/options/history`)).status).toBe(404);
    const back = await ok<Meal>(w.giulia.req("POST", `/meals/${m.id}/restore`), 200);
    expect(titles(back.vote!.options)).toEqual(["Sushi", recipes[1]!.title]);
  });
});

describe("together at the same moment (§8)", () => {
  it("two choices: one wins, the other reads what was chosen", async () => {
    const w = await house();
    const m = await undecided(w.bianca, w.cal, [free("A"), free("B")]);
    const [a, b] = m.vote!.options;
    const res = await Promise.all([choose(w.bianca, m, a!.id), choose(w.giulia, m, b!.id)]);
    expect(res.map((r) => r.status).sort()).toEqual([200, 409]);
    const won = res.find((r) => r.status === 200)!.json as Meal;
    expect(res.find((r) => r.status === 409)!.json.error).toMatchObject({ code: "VOTE_CLOSED", details: { meal: { title: won.title } } });
    expect(await read(w.bianca, w.cal, m.id)).toMatchObject({ title: won.title, version: m.version + 1, discardedCount: 1 });
  });

  it("the sixth option by two people is one; the same recipe by two people is one", async () => {
    const w = await house();
    const m = await undecided(w.bianca, w.cal, ["a", "b", "c"].map(free));
    for (const t of ["d", "e"]) await ok(propose(w.giulia, m, free(t)), 201);
    const sixth = await Promise.all([propose(w.bianca, m, free("f")), propose(w.giulia, m, free("g"))]);
    expect(sixth.map((r) => r.status).sort()).toEqual([201, 409]);
    const n = await undecided(w.bianca, w.cal, [], { slot: "lunch" });
    const same = await Promise.all([propose(w.bianca, n, recipe(2)), propose(w.giulia, n, recipe(2))]);
    expect(same.map((r) => r.status).sort()).toEqual([200, 201]);
    expect(new Set(same.map((r) => (r.json as OptionResult).optionId)).size).toBe(1);
  });

  it("proposing while someone chooses: the option is discarded with the round, or refused; never left open", async () => {
    const w = await house();
    for (let i = 0; i < 6; i++) {
      const m = await undecided(w.bianca, w.cal, [free("A"), free("B")], { date: day(3 + i) });
      const both = [() => choose(w.bianca, m, m.vote!.options[0]!.id), () => propose(w.giulia, m, free("Sushi"))];
      const [first, second] = await Promise.all((i % 2 ? both.reverse() : both).map((f) => f()));
      const [chosen, proposed] = i % 2 ? [second!, first!] : [first!, second!];
      expect(chosen.status).toBe(200);
      expect([201, 409]).toContain(proposed.status);
      const inTime = proposed.status === 201;
      expect(await read(w.bianca, w.cal, m.id, day(3 + i))).toMatchObject({ kind: "free", title: "A", vote: null, discardedCount: inTime ? 2 : 1 });
      const h = await history(w.bianca, m);
      expect(h.rounds).toHaveLength(1);
      expect(h.rounds[0]!.options.map((o) => [o.title, o.status])).toEqual([["A", "chosen"], ["B", "discarded"], ...(inTime ? [["Sushi", "discarded"]] : [])]);
      expect(h.currentWithdrawn).toEqual([]);
    }
  });

  it("choosing and withdrawing the same option never leaves half of each", async () => {
    const w = await house();
    for (let i = 0; i < 4; i++) {
      const m = await undecided(w.bianca, w.cal, [free("A"), free("B")], { date: day(3 + i) });
      const a = m.vote!.options[0]!;
      const [chosen, gone] = await Promise.all([choose(w.giulia, m, a.id), w.bianca.req("DELETE", `/meals/${m.id}/options/${a.id}`)]);
      expect([[200, 409], [409, 204]]).toContainEqual([chosen.status, gone.status]);
    }
  });

  it("the same key is one option, one alternative, one meal; another body is a 422; who left gets 404", async () => {
    const w = await house();
    const made = await Promise.all(Array.from({ length: 4 }, () => w.giulia.req("POST", `/calendars/${w.cal}/meals`, { kind: "undecided", date: day(3), slot: "dinner", options: [free("A")] }, key("pasto"))));
    expect(new Set(made.map((r) => r.json.id)).size).toBe(1);
    const m = made[0]!.json as Meal;
    const added = await Promise.all(Array.from({ length: 4 }, () => propose(w.giulia, m, free("B"), key("opzione"))));
    expect(added.map((r) => r.status)).toEqual([201, 201, 201, 201]);
    expect(new Set(added.map((r) => r.json.optionId)).size).toBe(1);
    expect((await propose(w.giulia, m, free("C"), key("opzione"))).status).toBe(422);
    const decided = await ok<Meal>(choose(w.bianca, m, added[0]!.json.optionId as string), 200);
    const body = { expectedVersion: decided.version, option: free("C") };
    const alt = await Promise.all(Array.from({ length: 3 }, () => w.giulia.req("POST", `/meals/${m.id}/alternatives`, body, key("alternativa"))));
    expect(alt.map((r) => r.status)).toEqual([201, 201, 201]);
    expect((await read(w.bianca, w.cal, m.id)).vote).toMatchObject({ round: 2 });
    expect((await w.giulia.req("POST", `/houses/${w.house.id}/leave`, {})).status).toBe(200);
    expect((await propose(w.giulia, m, free("B"), key("opzione"))).status).toBe(404);
  });

  it("thirty proposals in ten minutes, then 429", async () => {
    const w = await house();
    const m = await undecided(w.bianca, w.mine);
    const url = (id: string) => `/meals/${m.id}/options/${id}`;
    for (let i = 0; i < 30; i++) await w.bianca.req("DELETE", url((await ok<OptionResult>(propose(w.bianca, m, free(`idea ${i}`)), 201)).optionId));
    expect((await propose(w.bianca, m, free("ancora"))).status).toBe(429);
  });
});

describe("private notes on one's own meal to be decided", () => {
  it("stay on the meal through options, choice and «Annulla», with no line of the system and nothing «nuovo»", async () => {
    const w = await house();
    const m = await undecided(w.bianca, w.mine, [free("Ramen"), free("Sushi")]);
    const note = await ok<{ author: unknown; unread: boolean }>(w.bianca.req("POST", `/meals/${m.id}/comments`, { body: "Ho voglia di brodo" }), 201);
    expect(note).toMatchObject({ author: { name: "Tu", me: true, inHouse: null }, unread: false });
    await ok(propose(w.bianca, m, free("Zuppa")), 201);
    const chosen = await ok<Meal>(choose(w.bianca, m, m.vote!.options[0]!.id), 200);
    const counters = { count: 1, unread: 0, unreadWritten: 0, open: true };
    expect(chosen).toMatchObject({ title: "Ramen", comments: counters });
    await ok(undo(w.bianca, chosen), 204);
    expect(await read(w.bianca, w.mine, m.id)).toMatchObject({ kind: "undecided", comments: counters });
    const list = await ok<MealCommentList>(w.bianca.req("GET", `/meals/${m.id}/comments`), 200);
    expect(list.items.map((c) => [c.kind, c.body])).toEqual([["text", "Ho voglia di brodo"]]);
    // Moving it still leaves the line of step C, signed «Tu».
    const now = await read(w.bianca, w.mine, m.id);
    await ok(w.bianca.req("PATCH", `/meals/${m.id}`, { expectedVersion: now.version, date: day(4) }), 200);
    const moved = await ok<MealCommentList>(w.bianca.req("GET", `/meals/${m.id}/comments`), 200);
    expect(moved.items.map((c) => [c.kind, c.author!.name, c.unread])).toEqual([["text", "Tu", false], ["moved", "Tu", false]]);
    expect(await refused(w.giulia.req("GET", `/meals/${m.id}/comments`))).toEqual([404, "NOT_FOUND"]);
    // In the house the same steps are news for the others.
    const shared = await undecided(w.bianca, w.cal, [free("Pizza")]);
    await ok(w.bianca.req("POST", `/meals/${shared.id}/comments`, { body: "Io pizza" }), 201);
    expect((await read(w.giulia, w.cal, shared.id)).comments).toEqual({ count: 1, unread: 3, unreadWritten: 1, open: true, last: { author: { name: "Bianca", me: false, inHouse: true }, body: "Io pizza" } });
  });
});

describe("privacy, export, cleanup (§11)", () => {
  it("in «Mie» a house meal to be decided is read-only; one's own has private notes", async () => {
    const w = await house();
    const m = await undecided(w.giulia, w.cal, [recipe(0)]);
    const seen = await read(w.bianca, w.mine, m.id);
    expect(seen).toMatchObject({ readOnly: true, kind: "undecided", houseName: "Casa Milano", vote: { options: [{ title: recipes[0]!.title }] } });
    // Bianca's own calendar has neither names nor «novità»; what she writes there is for her.
    expect((await undecided(w.bianca, w.mine, [free("A")])).comments).toEqual({ count: 0, unread: 0, unreadWritten: 0, open: true, last: null });
  });

  it("someone else's own calendar is a 404 on every route of the options, also for who shares a house", async () => {
    const w = await house();
    const m = await undecided(w.bianca, w.mine, [free("A"), free("B"), free("C")]);
    const [a, b, c] = m.vote!.options;
    await w.bianca.req("DELETE", `/meals/${m.id}/options/${b!.id}`);
    const plain = await put(w.bianca, w.mine, { kind: "free", text: "Zuppa", slot: "lunch" });
    const all = (meal: Meal, round: string) => [
      w.giulia.req("POST", `/calendars/${w.mine}/meals`, { kind: "undecided", date: day(3), slot: "dinner" }),
      w.giulia.req("POST", `/meals/${meal.id}/options`, { option: free("Sushi") }),
      w.giulia.req("DELETE", `/meals/${meal.id}/options/${c!.id}`),
      w.giulia.req("POST", `/meals/${meal.id}/options/${b!.id}/restore`),
      w.giulia.req("POST", `/meals/${meal.id}/decision`, { optionId: a!.id, expectedRound: 1 }),
      w.giulia.req("DELETE", `/meals/${meal.id}/decision?${round}`),
      w.giulia.req("GET", `/meals/${meal.id}/options/history`),
      w.giulia.req("POST", `/meals/${meal.id}/copy`, { date: day(4), slot: "dinner", optionIds: [a!.id] }),
      w.giulia.req("POST", `/meals/${plain.id}/alternatives`, { expectedVersion: plain.version, option: free("Sushi") }),
    ];
    for (const r of await Promise.all(all(m, "round=1&decidedVersion=1"))) expect(r.status, JSON.stringify(r.json)).toBe(404);
    const decided = await ok<Meal>(choose(w.bianca, m, a!.id), 200);
    for (const r of await Promise.all(all(m, `round=${decided.decided!.round}&decidedVersion=${decided.decided!.decidedVersion}`))) expect(r.status, JSON.stringify(r.json)).toBe(404);
    expect(await read(w.bianca, w.mine, m.id)).toMatchObject({ title: "A", version: decided.version, discardedCount: 1 });
    // Nor can one's own meal take an option from there.
    const hers = await undecided(w.giulia, w.cal, []);
    expect(await refused(propose(w.giulia, hers, { kind: "again", optionId: c!.id }))).toEqual([404, "NOT_FOUND"]);
  });

  it("exports one's own proposals; who left gets neither the day nor what became of them", async () => {
    const w = await house();
    const m = await undecided(w.bianca, w.cal, [free("Sushi di Bianca")]);
    await ok(propose(w.giulia, m, free("Ramen di Giulia")), 201);
    await undecided(w.giulia, ((await w.giulia.req("GET", "/calendars")).json.items as CalendarSummary[]).find((c) => c.owner.kind === "me")!.id, [free("Zuppa mia")]);
    const mineOf = async () => {
      const exp = (await w.giulia.req("GET", "/me/export")).json;
      expect(JSON.stringify(exp)).not.toContain("Sushi di Bianca");
      return { own: exp.calendar.mealOptions, house: exp.houses.find((h: { houseId: string }) => h.houseId === w.house.id).mealOptions };
    };
    const during = await mineOf();
    expect(during.own).toMatchObject([{ title: "Zuppa mia", date: day(3), status: "open" }]);
    expect(during.house).toMatchObject([{ title: "Ramen di Giulia", date: day(3), slot: "dinner", status: "open" }]);
    await w.giulia.req("POST", `/houses/${w.house.id}/leave`, {});
    expect((await mineOf()).house).toMatchObject([{ title: "Ramen di Giulia", date: null, slot: null, status: null }]);
    // Who manages takes away the option of someone who left.
    const left = (await read(w.bianca, w.cal, m.id)).vote!.options[1]!;
    expect(left).toMatchObject({ proposedBy: { name: "Giulia", inHouse: false }, canRemove: true });
  });

  it("an account deleted leaves its options without a name, and the choices too", async () => {
    const w = await house();
    const m = await undecided(w.giulia, w.cal, [free("Ramen"), free("Sushi")]);
    await ok(choose(w.giulia, m, m.vote!.options[0]!.id), 200);
    expect((await w.giulia.req("DELETE", "/me/data", { confirm: true })).status).toBe(204);
    const after = await read(w.bianca, w.cal, m.id);
    expect(after).toMatchObject({ title: "Ramen", decided: { how: "chosen", by: { name: null, inHouse: false } }, discardedCount: 1 });
    const h = await history(w.bianca, m);
    expect(JSON.stringify(h)).not.toContain("Giulia");
    expect(h.rounds[0]).toMatchObject({ decidedBy: { name: null, inHouse: false } });
  });

  /** A calendar of one's own with every way a row can name its owner twice: decided, withdrawn, one's private recipe, taken back. */
  async function fullOfOneself() {
    const w = await house();
    const own = await ok<RecipeDetail>(w.bianca.req("POST", "/recipes", privateRecipe("Lasagne solo mie")), 201);
    const decided = await undecided(w.bianca, w.mine, [free("Ramen"), { kind: "recipe", recipeId: own.id }, free("Sushi")]);
    await ok(w.bianca.req("DELETE", `/meals/${decided.id}/options/${decided.vote!.options[2]!.id}`), 204);
    await ok(choose(w.bianca, decided, decided.vote!.options[0]!.id), 200);
    const chosenOwn = await undecided(w.bianca, w.mine, [{ kind: "recipe", recipeId: own.id }, free("Zuppa")], { slot: "lunch" });
    await ok(choose(w.bianca, chosenOwn, chosenOwn.vote!.options[0]!.id), 200);
    const again = await ok<Meal>(w.bianca.req("POST", `/meals/${chosenOwn.id}/alternatives`, { expectedVersion: chosenOwn.version + 1, option: free("Panino") }), 201);
    const undone = await undecided(w.bianca, w.mine, [free("A"), free("B")], { slot: "snack" });
    await ok(undo(w.bianca, await ok<Meal>(choose(w.bianca, undone, undone.vote!.options[1]!.id), 200)), 204);
    for (const id of [decided.id, undone.id]) await ok(w.bianca.req("POST", `/meals/${id}/comments`, { body: "Appunto mio" }), 201);
    // In the house the same person decides and withdraws too: those meals stay.
    const shared = await undecided(w.bianca, w.cal, [free("Pizza"), free("Focaccia"), free("Torta salata")]);
    await ok(w.bianca.req("DELETE", `/meals/${shared.id}/options/${shared.vote!.options[2]!.id}`), 204);
    await ok(choose(w.bianca, shared, shared.vote!.options[0]!.id), 200);
    return { ...w, personal: [decided.id, again.id, undone.id], shared };
  }
  const rowsOf = async (ids: string[]) =>
    (await ctx.db.execute<{ n: number }>(sql`select (select count(*) from meals where id in ${sql`(${sql.join(ids.map((i) => sql`${i}::uuid`), sql`, `)})`})::int
      + (select count(*) from meal_options where meal_id in ${sql`(${sql.join(ids.map((i) => sql`${i}::uuid`), sql`, `)})`})::int
      + (select count(*) from meal_option_rounds where meal_id in ${sql`(${sql.join(ids.map((i) => sql`${i}::uuid`), sql`, `)})`})::int as n`))[0]!.n;

  it("an account that decided, withdrew and used its own recipes in its calendar can be deleted; the house keeps its meal", async () => {
    const w = await fullOfOneself();
    expect(await rowsOf(w.personal)).toBeGreaterThan(6);
    const res = await w.bianca.req("DELETE", "/me/data", { confirm: true });
    expect(res.status, JSON.stringify(res.json)).toBe(204);
    expect(await rowsOf(w.personal)).toBe(0);
    const after = await read(w.giulia, w.cal, w.shared.id);
    expect(after).toMatchObject({ title: "Pizza", decided: { by: { name: null } }, discardedCount: 1 });
  });

  it("one withdrawn option, or one's own recipe among the options, is enough to try it", async () => {
    for (const withRecipe of [false, true]) {
      const w = await house();
      const own = await ok<RecipeDetail>(w.bianca.req("POST", "/recipes", privateRecipe("Polpette mie")), 201);
      const m = await undecided(w.bianca, w.mine, [withRecipe ? { kind: "recipe", recipeId: own.id } : free("A"), free("B")]);
      if (!withRecipe) await ok(w.bianca.req("DELETE", `/meals/${m.id}/options/${m.vote!.options[0]!.id}`), 204);
      const res = await w.bianca.req("DELETE", "/me/data", { confirm: true });
      expect([withRecipe, res.status]).toEqual([withRecipe, 204]);
      expect(await rowsOf([m.id])).toBe(0);
    }
  });

  it("the nightly cleanup deletes an idle account with all of that", async () => {
    const w = await fullOfOneself();
    await ctx.db.execute(sql`update principals set expires_at = now() - interval '1 day', last_active_at = now() - interval '10 years'
      where id = (select owner_principal_id from calendars where id = ${w.mine}::uuid)`);
    expect((await runRetention(ctx.db, ctx.config, new Date())).accounts).toBe(1);
    expect(await rowsOf(w.personal)).toBe(0);
    expect(await read(w.giulia, w.cal, w.shared.id)).toMatchObject({ title: "Pizza", discardedCount: 1 });
  });

  it("a meal to be decided takes one of the three places like any other", async () => {
    const w = await house();
    const full = { kind: "undecided", date: day(3), slot: "dinner" };
    const first = await undecided(w.bianca, w.cal, [free("A")]);
    await undecided(w.giulia, w.cal);
    await put(w.bianca, w.cal, { kind: "free", text: "Zuppa" });
    expect(await refused(w.giulia.req("POST", `/calendars/${w.cal}/meals`, full))).toEqual([409, "SLOT_FULL"]);
    expect(await refused(w.giulia.req("POST", `/calendars/${w.cal}/meals`, { ...full, kind: "free", text: "Pane" }))).toEqual([409, "SLOT_FULL"]);
    // A copy and a move find it full too; choosing doesn't need another place.
    expect(await refused(w.bianca.req("POST", `/meals/${first.id}/copy`, { date: day(3), slot: "dinner" }))).toEqual([409, "SLOT_FULL"]);
    const other = await undecided(w.bianca, w.cal, [], { slot: "lunch" });
    expect(await refused(w.bianca.req("PATCH", `/meals/${other.id}`, { expectedVersion: other.version, slot: "dinner" }))).toEqual([409, "SLOT_FULL"]);
    await ok(choose(w.giulia, first, first.vote!.options[0]!.id), 200);
  });

  it("the nightly cleanup deletes what was withdrawn a day before, not the discarded", async () => {
    const w = await house();
    const m = await undecided(w.bianca, w.cal, [free("A"), free("B"), free("C")]);
    const [a, b] = m.vote!.options;
    await w.bianca.req("DELETE", `/meals/${m.id}/options/${b!.id}`);
    await ok(choose(w.bianca, m, a!.id), 200);
    const left = async () => (await ctx.db.execute<{ title: string }>(sql`select title from meal_options where meal_id = ${m.id} order by position`)).map((r) => r.title);
    await runRetention(ctx.db, ctx.config, new Date(Date.now() + 60 * 60_000));
    expect(await left()).toEqual(["A", "B", "C"]);
    expect((await runRetention(ctx.db, ctx.config, new Date(Date.now() + 25 * 60 * 60_000))).mealOptions).toBeGreaterThanOrEqual(1);
    expect(await left()).toEqual(["A", "C"]);
  });

  it("never writes the text of an option in the logs", async () => {
    const loud = await createTestContext({ catalog: true, env: { LOG_LEVEL: "debug" } });
    const lines: string[] = [];
    const spies = [process.stdout, process.stderr].map((s) => vi.spyOn(s, "write").mockImplementation((chunk: string | Uint8Array) => (lines.push(String(chunk)), true)));
    try {
      const w = await house(loud);
      const m = await undecided(w.bianca, w.cal, [free("segretissimo uno")]);
      await propose(w.giulia, m, free("segretissimo due"));
      await propose(w.giulia, m, free(`segretissimo ${"x".repeat(100)}`));
      const decided = (await choose(w.giulia, m, m.vote!.options[0]!.id)).json as Meal;
      await choose(w.bianca, m, m.vote!.options[0]!.id);
      await undo(w.bianca, decided);
      await history(w.bianca, m);
    } finally {
      for (const s of spies) s.mockRestore();
      await loud.dispose();
    }
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.join("")).not.toContain("segretissimo");
  });
});
