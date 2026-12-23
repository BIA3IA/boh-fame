import type { CalendarSuggestionsResponse, CalendarSummary, HouseDetail, HouseInviteCreated, Meal, PantrySummary, RecipeDetail, RecipeInput } from "@boh/contracts";
import { schema as s } from "@boh/db";
import { addDays, parseIngredientsText, parseStepsText } from "@boh/domain";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client, createTestContext } from "./harness.ts";

/**
 * Step 5 of docs/algoritmi/calendario.md §14: POST /calendars/:id/suggestions.
 * Access 404/403/401/200, house recipe visibility (never unshared private), dietary union without
 * leaking anyone else's allergies/avoided foods, `mealId` table (absences + guests), dessert slot,
 * same-day `alreadyPresent` (including house meals in «Mie»), tomorrow/day-after `plannedSoon`,
 * `weekdayMaxMinutes` workday vs holiday/weekend/dessert, pantry expiries relative to meal day,
 * and «Altre tre» (`draw`).
 */

// Monday 21 December 2026 at 10:00 in Rome.
const NOW = new Date("2026-12-21T09:00:00Z");
const MONDAY = "2026-12-21";
const TUESDAY = "2026-12-22";
const WEDNESDAY = "2026-12-23";
const THURSDAY = "2026-12-24";
const CHRISTMAS = "2026-12-25"; // Friday, national holiday
const SATURDAY = "2026-12-26";

let ctx: Awaited<ReturnType<typeof createTestContext>>;
let guancialeId: string;
let spinaciId: string;

beforeAll(async () => {
  ctx = await createTestContext({ catalog: true, now: () => NOW });
  const c = new Client(ctx.app);
  const find = async (q: string) =>
    ((await c.req("GET", `/ingredients/suggest?q=${encodeURIComponent(q)}`)).json.items as Array<{ id: string; name: string }>).find((i) => i.name === q)!.id;
  guancialeId = await find("guanciale");
  spinaciId = await find("spinaci");
});
afterAll(async () => ctx?.dispose());

function makeRecipe(
  title: string,
  over: Partial<RecipeInput> & { ingredientsText?: string } = {},
): RecipeInput {
  const { ingredientsText, ...rest } = over;
  return {
    title,
    description: null,
    yield: { raw: "2 persone", kind: "servings", value: "2" },
    times: { prepMinutes: 10, cookMinutes: 15, restMinutes: null, activeMinutes: null, totalMinutes: 25, totalIsDerived: false },
    difficulty: "easy",
    categories: ["primi"],
    occasions: [],
    attributes: [],
    ingredients: parseIngredientsText(ingredientsText ?? "200 g di spaghetti\n20 g di olio extravergine d'oliva"),
    steps: parseStepsText("Cuocete e servite."),
    ...rest,
  };
}

async function calendarsOf(c: Client): Promise<CalendarSummary[]> {
  const res = await c.req("GET", "/calendars");
  expect(res.status).toBe(200);
  return res.json.items as CalendarSummary[];
}

async function suggest(
  c: Client,
  calendarId: string,
  body: { date: string; slot: string; draw?: number; mealId?: string },
): Promise<CalendarSuggestionsResponse> {
  const res = await c.req("POST", `/calendars/${calendarId}/suggestions`, body);
  expect(res.status, JSON.stringify(res.json)).toBe(200);
  return res.json as CalendarSuggestionsResponse;
}

describe("POST /calendars/:id/suggestions — access, validation and draw", () => {
  it("answers 401/403/404 for unauthenticated, guest, foreign or malformed ids, and 200 for the owner", async () => {
    const a = await ctx.account();
    const b = await ctx.account();
    const guest = new Client(ctx.app);
    await guest.guest();
    const anon = new Client(ctx.app);
    const cal = (await calendarsOf(a))[0]!;

    expect((await anon.req("POST", `/calendars/${cal.id}/suggestions`, { date: MONDAY, slot: "dinner" })).status).toBe(401);
    expect((await guest.req("POST", `/calendars/${cal.id}/suggestions`, { date: MONDAY, slot: "dinner" })).status).toBe(403);
    expect((await b.req("POST", `/calendars/${cal.id}/suggestions`, { date: MONDAY, slot: "dinner" })).status).toBe(404);
    expect((await a.req("POST", "/calendars/non-un-id/suggestions", { date: MONDAY, slot: "dinner" })).status).toBe(404);
    expect((await a.req("POST", `/calendars/${cal.id}/suggestions`, { date: "2026-02-30", slot: "dinner" })).status).toBe(422);
    // Foreign or unknown mealId answers 404.
    expect((await a.req("POST", `/calendars/${cal.id}/suggestions`, { date: MONDAY, slot: "dinner", mealId: "00000000-0000-4000-8000-00000000abcd" })).status).toBe(404);

    const d0 = await suggest(a, cal.id, { date: MONDAY, slot: "dinner" });
    expect(d0.items).toHaveLength(3);
    expect(d0.draw).toBe(0);
    expect(d0.hasMore).toBe(true);
    // Same draw is deterministic.
    expect((await suggest(a, cal.id, { date: MONDAY, slot: "dinner", draw: 0 })).items.map((x) => x.recipe.id)).toEqual(d0.items.map((x) => x.recipe.id));
    // «Altre tre» (draw=1) returns three different recipes.
    const d1 = await suggest(a, cal.id, { date: MONDAY, slot: "dinner", draw: 1 });
    expect(d1.items).toHaveLength(3);
    expect(d1.draw).toBe(1);
    const set0 = new Set(d0.items.map((x) => x.recipe.id));
    expect(d1.items.every((x) => !set0.has(x.recipe.id))).toBe(true);
  });
});

describe("dessert slot, alreadyPresent, plannedSoon and draft exclusion", () => {
  it("proposes only «dolci» for the dessert slot, never drafts", async () => {
    const a = await ctx.account();
    const cal = (await calendarsOf(a))[0]!;
    // Create a draft dessert of our own: must never be proposed.
    const draft = (await a.req("POST", "/recipes", makeRecipe("Bozza di torta", { categories: ["dolci"] }))).json as RecipeDetail;
    await ctx.db.update(s.recipes).set({ status: "draft" }).where(eq(s.recipes.id, draft.id));

    const res = await suggest(a, cal.id, { date: MONDAY, slot: "dessert" });
    expect(res.items.length).toBeGreaterThan(0);
    for (const item of res.items) {
      expect(item.recipe.categories).toContain("dolci");
      expect(item.recipe.id).not.toBe(draft.id);
    }
  });

  it("excludes recipes already present on the same day, including house meals in «Mie»", async () => {
    const bianca = await ctx.account();
    const h = (await bianca.req("POST", "/houses", { name: "Casa Prova Giorno", displayName: "Bianca" })).json as HouseDetail;
    const cals = await calendarsOf(bianca);
    const mine = cals.find((c) => c.owner.kind === "me")!;
    const houseCal = cals.find((c) => c.owner.kind === "house" && c.owner.houseId === h.id)!;

    const first = await suggest(bianca, mine.id, { date: TUESDAY, slot: "dinner" });
    const pickedA = first.items[0]!.recipe.id;
    const pickedB = first.items[1]!.recipe.id;

    // Put pickedA in personal lunch on Tuesday, and pickedB in house lunch on Tuesday.
    expect((await bianca.req("POST", `/calendars/${mine.id}/meals`, { kind: "recipe", date: TUESDAY, slot: "lunch", recipeId: pickedA })).status).toBe(201);
    expect((await bianca.req("POST", `/calendars/${houseCal.id}/meals`, { kind: "recipe", date: TUESDAY, slot: "lunch", recipeId: pickedB })).status).toBe(201);

    // Neither pickedA nor pickedB can be suggested for Tuesday dinner in «Mie» across multiple draws.
    for (const draw of [0, 1, 2, 3]) {
      const next = await suggest(bianca, mine.id, { date: TUESDAY, slot: "dinner", draw });
      const ids = next.items.map((x) => x.recipe.id);
      expect(ids).not.toContain(pickedA);
      expect(ids).not.toContain(pickedB);
    }
  });

  it("counts the open options of a meal to be decided as already present: that meal, another place, a house in «Mie»", async () => {
    const bianca = await ctx.account();
    const h = (await bianca.req("POST", "/houses", { name: "Casa Opzioni", displayName: "Bianca" })).json as HouseDetail;
    const cals = await calendarsOf(bianca);
    const mine = cals.find((c) => c.owner.kind === "me")!;
    const houseCal = cals.find((c) => c.owner.kind === "house" && c.owner.houseId === h.id)!;
    const first = await suggest(bianca, houseCal.id, { date: TUESDAY, slot: "dinner" });
    const [a, b, c] = first.items.map((x) => x.recipe.id) as [string, string, string];
    const meal = (await bianca.req("POST", `/calendars/${houseCal.id}/meals`, { kind: "undecided", date: TUESDAY, slot: "dinner", options: [a, b].map((recipeId) => ({ kind: "recipe", recipeId })) })).json as Meal;
    const pool = async (cal: string, body: { date: string; slot: string; mealId?: string }) => {
      const pages = await Promise.all([0, 1, 2, 3].map((draw) => suggest(bianca, cal, { ...body, draw })));
      return { ids: new Set(pages.flatMap((p) => p.items.map((x) => x.recipe.id))), size: pages[0]!.poolSize };
    };
    // Inside the meal itself, in another place of that day, and in «Mie» where that dinner is also hers.
    const inside = await pool(houseCal.id, { date: TUESDAY, slot: "dinner", mealId: meal.id });
    expect(inside.size).toBe(first.poolSize - 2);
    for (const seen of [inside, await pool(houseCal.id, { date: TUESDAY, slot: "lunch" }), await pool(mine.id, { date: TUESDAY, slot: "dinner" })]) {
      for (const id of [a, b]) expect([...seen.ids]).not.toContain(id);
    }
    // Nobody has chosen them yet: the day before they are proposed as usual.
    const monday = await suggest(bianca, houseCal.id, { date: MONDAY, slot: "dinner" });
    // Withdrawn, it is free again; decided, the chosen one is the meal's recipe and the others are free.
    const [optionA, optionB] = meal.vote!.options;
    expect((await bianca.req("DELETE", `/meals/${meal.id}/options/${optionA!.id}`)).status).toBe(204);
    expect((await suggest(bianca, houseCal.id, { date: TUESDAY, slot: "dinner", mealId: meal.id })).poolSize).toBe(first.poolSize - 1);
    expect((await bianca.req("POST", `/meals/${meal.id}/options`, { option: { kind: "recipe", recipeId: c } })).status).toBe(201);
    expect((await bianca.req("POST", `/meals/${meal.id}/decision`, { optionId: optionB!.id, expectedRound: 1 })).status).toBe(200);
    const after = await pool(houseCal.id, { date: TUESDAY, slot: "dinner", mealId: meal.id });
    expect(after.size).toBe(first.poolSize - 1);
    expect([...after.ids]).not.toContain(b);
    // …and only now it waits for the day before.
    expect((await suggest(bianca, houseCal.id, { date: MONDAY, slot: "dinner" })).poolSize).toBe(monday.poolSize - 1);
  });

  it("queues recipes already planned for tomorrow or the day after", async () => {
    const a = await ctx.account();
    const cal = (await calendarsOf(a))[0]!;
    const before = await suggest(a, cal.id, { date: MONDAY, slot: "dinner" });
    const tomorrowRecipe = before.items[0]!.recipe.id;
    const dayAfterRecipe = before.items[1]!.recipe.id;

    expect((await a.req("POST", `/calendars/${cal.id}/meals`, { kind: "recipe", date: TUESDAY, slot: "dinner", recipeId: tomorrowRecipe })).status).toBe(201);
    expect((await a.req("POST", `/calendars/${cal.id}/meals`, { kind: "recipe", date: WEDNESDAY, slot: "lunch", recipeId: dayAfterRecipe })).status).toBe(201);

    // Since there are plenty of other recipes in the catalog, neither appears in the first draws.
    const after = await suggest(a, cal.id, { date: MONDAY, slot: "dinner" });
    const ids = after.items.map((x) => x.recipe.id);
    expect(ids).not.toContain(tomorrowRecipe);
    expect(ids).not.toContain(dayAfterRecipe);
    // And poolSize shrinks by 2 because queued recipes don't join the round when propose >= 3.
    expect(after.poolSize).toBe(before.poolSize - 2);
  });
});

describe("weekdayMaxMinutes on workdays vs holidays/weekends (§4.2)", () => {
  it("applies strictly on workday lunch/dinner (excluding unknown times), not on Christmas or Saturday", async () => {
    const a = await ctx.account();
    const cal = (await calendarsOf(a))[0]!;
    // Create a recipe with unknown totalMinutes and one with 60 minutes.
    const unknownTime = (
      await a.req(
        "POST",
        "/recipes",
        makeRecipe("Pasta tempo ignoto", {
          times: { prepMinutes: null, cookMinutes: null, restMinutes: null, activeMinutes: null, totalMinutes: null, totalIsDerived: false },
        }),
      )
    ).json as RecipeDetail;
    const slow = (
      await a.req(
        "POST",
        "/recipes",
        makeRecipe("Spezzatino lungo", {
          times: { prepMinutes: 20, cookMinutes: 70, restMinutes: null, activeMinutes: null, totalMinutes: 90, totalIsDerived: false },
        }),
      )
    ).json as RecipeDetail;

    const patched = await a.req("PATCH", `/calendars/${cal.id}`, { expectedVersion: cal.version, weekdayMaxMinutes: 25 });
    expect(patched.status).toBe(200);
    expect(patched.json.settings.weekdayMaxMinutes).toBe(25);

    // Workday Monday dinner: every suggested recipe has known totalMinutes <= 25.
    const mon = await suggest(a, cal.id, { date: MONDAY, slot: "dinner" });
    expect(mon.items.length).toBeGreaterThan(0);
    for (const item of mon.items) {
      expect(item.recipe.times.totalMinutes).not.toBeNull();
      expect(item.recipe.times.totalMinutes!).toBeLessThanOrEqual(25);
      expect(item.recipe.id).not.toBe(unknownTime.id);
      expect(item.recipe.id).not.toBe(slow.id);
    }

    // Christmas (Friday national holiday) and Saturday: pool is larger because slow & unknown-time recipes re-enter.
    const xmas = await suggest(a, cal.id, { date: CHRISTMAS, slot: "dinner" });
    const sat = await suggest(a, cal.id, { date: SATURDAY, slot: "dinner" });
    expect(xmas.poolSize).toBeGreaterThan(mon.poolSize);
    expect(sat.poolSize).toBeGreaterThan(mon.poolSize);
  });
});

describe("house calendar: visibility, dietary union without leak, and mealId table", () => {
  it("excludes caller's unshared private recipes, respects everyone's allergies without leaking them, and uses mealId absences/guests", async () => {
    const bianca = await ctx.account();
    const giulia = await ctx.account();
    const h = (await bianca.req("POST", "/houses", { name: "Casa Consigli", displayName: "Bianca" })).json as HouseDetail;
    const { token } = (await bianca.req("POST", `/houses/${h.id}/invites`, { maxUses: 3 })).json as HouseInviteCreated;
    await giulia.req("POST", "/houses/join", { token, displayName: "Giulia" });
    const houseCal = (await calendarsOf(bianca)).find((c) => c.owner.kind === "house" && c.owner.houseId === h.id)!;

    // Bianca creates two private dessert recipes: shares one, keeps one private.
    const sharedDessert = (await bianca.req("POST", "/recipes", makeRecipe("Budino di casa", { categories: ["dolci"] }))).json as RecipeDetail;
    const privateDessert = (await bianca.req("POST", "/recipes", makeRecipe("Torta segreta di Bianca", { categories: ["dolci"] }))).json as RecipeDetail;
    expect((await bianca.req("PUT", `/houses/${h.id}/recipe-shares/${sharedDessert.id}`)).status).toBe(200);

    // Check across draws: privateDessert NEVER appears in house calendar, even for Bianca!
    const allHouseDesserts = new Set<string>();
    for (let draw = 0; draw < 6; draw++) {
      const res = await suggest(bianca, houseCal.id, { date: MONDAY, slot: "dessert", draw });
      for (const item of res.items) allHouseDesserts.add(item.recipe.id);
    }
    expect(allHouseDesserts.has(sharedDessert.id)).toBe(true);
    expect(allHouseDesserts.has(privateDessert.id)).toBe(false);

    // Giulia is allergic to eggs and avoids guanciale; Bianca has no constraints.
    expect((await giulia.req("PUT", "/me/dietary", { allergens: ["uova"], avoidedIngredientIds: [guancialeId] })).status).toBe(200);
    // Create a shared egg+guanciale dessert so we can verify it is excluded when Giulia is at the table.
    const eggDessert = (
      await bianca.req("POST", "/recipes", makeRecipe("Zabaione di prova", { categories: ["dolci"], ingredientsText: "4 uova\n100 g di zucchero" }))
    ).json as RecipeDetail;
    expect((await bianca.req("PUT", `/houses/${h.id}/recipe-shares/${eggDessert.id}`)).status).toBe(200);
    // Also a shared dessert with an unrecognised ingredient («Da controllare»): must NEVER be proposed when constraints exist.
    const unverifiedDessert = (
      await bianca.req("POST", "/recipes", makeRecipe("Dolce misterioso", { categories: ["dolci"], ingredientsText: "100 g di ingredienteinventatoxxx\n50 g di zucchero" }))
    ).json as RecipeDetail;
    expect((await bianca.req("PUT", `/houses/${h.id}/recipe-shares/${unverifiedDessert.id}`)).status).toBe(200);

    const seenWithGiulia = new Set<string>();
    for (let draw = 0; draw < 6; draw++) {
      const res = await suggest(bianca, houseCal.id, { date: MONDAY, slot: "dessert", draw });
      const raw = JSON.stringify(res);
      // Privacy: Bianca's response NEVER leaks Giulia's allergen or avoided ingredient id.
      expect(raw).not.toContain(guancialeId);
      expect(raw).not.toContain('"uova"');
      for (const item of res.items) seenWithGiulia.add(item.recipe.id);
    }
    expect(seenWithGiulia.has(eggDessert.id)).toBe(false);
    expect(seenWithGiulia.has(unverifiedDessert.id)).toBe(false);

    // Create a meal on Monday dessert and mark Giulia absent («Non ci sono»): with `mealId`,
    // Giulia's allergy no longer blocks `eggDessert`!
    const meal = (
      await bianca.req("POST", `/calendars/${houseCal.id}/meals`, { kind: "recipe", date: MONDAY, slot: "dessert", recipeId: sharedDessert.id })
    ).json as Meal;
    expect((await giulia.req("PUT", `/meals/${meal.id}/table/me`, { present: false })).status).toBe(200);

    const seenWithoutGiulia = new Set<string>();
    for (let draw = 0; draw < 6; draw++) {
      const res = await suggest(bianca, houseCal.id, { date: MONDAY, slot: "dessert", draw, mealId: meal.id });
      for (const item of res.items) seenWithoutGiulia.add(item.recipe.id);
    }
    expect(seenWithoutGiulia.has(eggDessert.id)).toBe(true);
    // And the meal's current recipe (`sharedDessert`) is excluded as already present on MONDAY.
    expect(seenWithoutGiulia.has(sharedDessert.id)).toBe(false);

    // Now Giulia adds a guest allergic to eggs on that meal: `eggDessert` is excluded again, without leaking!
    expect((await giulia.req("POST", `/meals/${meal.id}/guests`, { name: "Luca", allergens: ["uova"] })).status).toBe(201);
    const seenWithGuest = new Set<string>();
    for (let draw = 0; draw < 6; draw++) {
      const res = await suggest(bianca, houseCal.id, { date: MONDAY, slot: "dessert", draw, mealId: meal.id });
      expect(JSON.stringify(res)).not.toContain('"uova"');
      for (const item of res.items) seenWithGuest.add(item.recipe.id);
    }
    expect(seenWithGuest.has(eggDessert.id)).toBe(false);

    // Passing `mealId` with another date or another slot answers 422 so absences/guests aren't applied to the wrong place.
    const wrongDate = await bianca.req("POST", `/calendars/${houseCal.id}/suggestions`, { date: TUESDAY, slot: "dessert", mealId: meal.id });
    expect(wrongDate.status).toBe(422);
    expect(wrongDate.json.error.code).toBe("VALIDATION_FAILED");
    const wrongSlot = await bianca.req("POST", `/calendars/${houseCal.id}/suggestions`, { date: MONDAY, slot: "dinner", mealId: meal.id });
    expect(wrongSlot.status).toBe(422);
    expect(wrongSlot.json.error.code).toBe("VALIDATION_FAILED");
  });

  it("ignores constraints and taste of a member who joined after the requested day on an empty slot", async () => {
    const bianca = await ctx.account();
    const giulia = await ctx.account();
    const h = (await bianca.req("POST", "/houses", { name: "Casa Data Ingresso", displayName: "Bianca" })).json as HouseDetail;
    const { token } = (await bianca.req("POST", `/houses/${h.id}/invites`, { maxUses: 2 })).json as HouseInviteCreated;
    const giuliaJoined = (await giulia.req("POST", "/houses/join", { token, displayName: "Giulia" })).json as HouseDetail;
    const houseCal = (await calendarsOf(bianca)).find((c) => c.owner.kind === "house" && c.owner.houseId === h.id)!;

    // Bianca joined two days ago; Giulia joined today (MONDAY).
    await ctx.db.update(s.houseMembers).set({ joinedAt: new Date("2026-12-19T10:00:00Z") }).where(eq(s.houseMembers.id, h.me.memberId));
    await ctx.db.update(s.houseMembers).set({ joinedAt: NOW }).where(eq(s.houseMembers.id, giuliaJoined.me.memberId));

    // Giulia is allergic to eggs; Bianca shares an egg dessert with the house.
    expect((await giulia.req("PUT", "/me/dietary", { allergens: ["uova"], avoidedIngredientIds: [] })).status).toBe(200);
    const eggDessert = (
      await bianca.req("POST", "/recipes", makeRecipe("Crema pasticcera", { categories: ["dolci"], ingredientsText: "4 uova\n100 g di zucchero" }))
    ).json as RecipeDetail;
    expect((await bianca.req("PUT", `/houses/${h.id}/recipe-shares/${eggDessert.id}`)).status).toBe(200);

    // On MONDAY (when Giulia is in the house), eggDessert is excluded on an empty slot.
    const onMonday = new Set<string>();
    for (let draw = 0; draw < 6; draw++) {
      const res = await suggest(bianca, houseCal.id, { date: MONDAY, slot: "dessert", draw });
      for (const item of res.items) onMonday.add(item.recipe.id);
    }
    expect(onMonday.has(eggDessert.id)).toBe(false);

    // On Sunday 2026-12-20 (before Giulia joined), Giulia is NOT at the table on an empty slot either.
    const beforeJoin = new Set<string>();
    for (let draw = 0; draw < 6; draw++) {
      const res = await suggest(bianca, houseCal.id, { date: "2026-12-20", slot: "dessert", draw });
      for (const item of res.items) beforeJoin.add(item.recipe.id);
    }
    expect(beforeJoin.has(eggDessert.id)).toBe(true);
  });
});

describe("pantry expiries relative to meal day (§4.2)", () => {
  it("boosts and explains a recipe using an ingredient expiring near the meal day, not after it expires", async () => {
    const a = await ctx.account();
    const cal = (await calendarsOf(a))[0]!;
    const pantry = (await a.req("POST", "/pantries", { name: "Dispensa" })).json as PantrySummary;
    // Spinaci expiring on Tuesday (2026-12-22).
    const lot = await a.req("POST", `/pantries/${pantry.id}/lots`, {
      ingredientId: spinaciId,
      quantityState: "known",
      quantity: { value: "250", unit: "g" },
      expiresOn: TUESDAY,
    });
    expect(lot.status).toBe(201);

    const spinachRecipe = (
      await a.req(
        "POST",
        "/recipes",
        makeRecipe("Torta salata agli spinaci", {
          categories: ["dolci"],
          ingredientsText: "200 g di spinaci\n100 g di farina",
        }),
      )
    ).json as RecipeDetail;

    // On Monday (= today), spinach expires tomorrow -> reason is expiry.
    const monPicks = [];
    for (let draw = 0; draw < 5; draw++) {
      const res = await suggest(a, cal.id, { date: MONDAY, slot: "dessert", draw });
      monPicks.push(...res.items);
    }
    const monHit = monPicks.find((p) => p.recipe.id === spinachRecipe.id);
    expect(monHit?.reason).toEqual({ kind: "expiry", text: "Usa spinaci, da finire entro domani" });

    // On Thursday (2026-12-24), spinach already expired on Tuesday -> no expiry reason.
    const thuPicks = [];
    for (let draw = 0; draw < 5; draw++) {
      const res = await suggest(a, cal.id, { date: addDays(TUESDAY, 2), slot: "dessert", draw });
      thuPicks.push(...res.items);
    }
    const thuHit = thuPicks.find((p) => p.recipe.id === spinachRecipe.id);
    expect(thuHit?.reason?.kind).not.toBe("expiry");
  });
});
