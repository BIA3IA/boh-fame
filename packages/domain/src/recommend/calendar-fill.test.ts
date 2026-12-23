import type { Category, CookFeedback, MealSlot } from "@boh/contracts";
import { describe, expect, it } from "vitest";
import { addDays, daysBetween, mondayOf } from "../calendar/calendar.ts";
import { hash, rng } from "./draw.ts";
import { planCalendarFill, tasteProfile, untriedQuota, type CalendarCandidate, type CalendarFillOptions, type CalendarFillPick, type CookedEntry, type FilledMeal, type FillPlace, type TasteProfile } from "./index.ts";

/**
 * «Riempi i giorni vuoti»: the properties of docs/algoritmi/calendario.md §A.8 and the short
 * version of the simulation of consigli.md §10.1, with a calendar. Synthetic data, fixed seeds.
 */

const NOW = new Date("2026-12-21T10:00:00Z");
const MONDAY = "2026-12-21";
const CATEGORIES: Category[] = ["primi", "secondi", "contorni", "piatti_unici", "antipasti", "dolci"];

type Cand = CalendarCandidate & { allergens: string[] };
const cand = (id: string, extra: Partial<Cand> = {}): Cand => ({ id, category: extra.categories?.[0] ?? "primi", categories: ["primi"], totalMinutes: 30, occasions: [], produce: [], dietary: null, status: "ready", allergens: [], ...extra });
const cooked = (recipeId: string, daysAgo: number, feedback: CookFeedback | null = null): CookedEntry => ({ recipeId, category: null, feedback, cookedAt: new Date(NOW.getTime() - daysAgo * 86_400_000) });
const person = (entries: CookedEntry[] = [], tried: string[] = []): TasteProfile => tasteProfile(entries, [], NOW, { tried });
const places = (from: string, days: number, slots: MealSlot[] = ["lunch", "dinner"]): FillPlace[] => Array.from({ length: days }, (_, i) => slots.map((slot) => ({ day: addDays(from, i), slot }))).flat();

const fill = (candidates: Cand[], options: Partial<CalendarFillOptions<Cand>> & { places: readonly FillPlace[] }, table: TasteProfile[] = [person()]) =>
  planCalendarFill(candidates, { placed: [], ownerId: "owner-1", today: MONDAY, tableOn: () => table, dietaryOn: (_, c) => c.dietary, ...options });
const idsOf = (plan: ReadonlyArray<CalendarFillPick<Cand>>) => plan.map((p) => p.pick?.candidate.id ?? null);

/** A catalogue with a bit of everything, from a seed. */
function catalogue(seed: string, n: number): Cand[] {
  const random = rng(hash(seed));
  return Array.from({ length: n }, (_, i) => {
    const category = CATEGORIES[Math.floor(random() * CATEGORIES.length)]!;
    const r = random();
    return cand(`r${String(i).padStart(3, "0")}`, {
      categories: [category],
      totalMinutes: random() < 0.1 ? null : 10 + Math.floor(random() * 90),
      dietary: r < 0.1 ? "incompatible" : r < 0.2 ? "unverified" : "compatible",
      status: random() < 0.05 ? "needs_review" : "ready",
      requiredIngredientIds: [`i${Math.floor(random() * 12)}`],
    });
  });
}

describe("properties (calendario.md §A.8)", () => {
  const RUNS = Array.from({ length: 40 }, (_, i) => `run-${i}`);
  const setup = (seed: string) => {
    const random = rng(hash(`setup:${seed}`));
    const recipes = catalogue(seed, 160);
    const vetoed = recipes.filter(() => random() < 0.05).map((r) => r.id);
    const tried = recipes.filter(() => random() < 0.5).map((r) => r.id);
    const table = [person(vetoed.map((id) => cooked(id, 40, "never")), tried)];
    const from = addDays(MONDAY, Math.floor(random() * 7));
    const all = places(from, 14);
    const placed: FilledMeal[] = all.filter(() => random() < 0.25).map((p) => ({ ...p, recipeId: recipes[Math.floor(random() * recipes.length)]!.id }));
    const empty = all.filter((p) => !placed.some((m) => m.day === p.day && m.slot === p.slot));
    return { recipes, vetoed, table, placed, empty, tried: new Set([...tried, ...vetoed]) };
  };

  it.each(RUNS)("hard filters, once a week, quota and variety (%s)", (seed) => {
    const { recipes, vetoed, table, placed, empty, tried } = setup(seed);
    const plan = fill(recipes, { places: empty, placed, weekdayMaxMinutes: 60, ownerId: seed }, table);
    expect(plan.map((p) => `${p.day} ${p.slot}`)).toEqual(empty.map((p) => `${p.day} ${p.slot}`));

    const chosen = plan.map((p) => ({ ...p, recipe: p.pick!.candidate }));
    for (const { recipe } of chosen) {
      expect(["dolci", "contorni", "antipasti"]).not.toContain(recipe.category);
      expect(recipe.dietary).toBe("compatible");
      expect(recipe.status).toBe("ready");
      expect(vetoed).not.toContain(recipe.id);
    }
    const byId = new Map(recipes.map((r) => [r.id, r]));
    const all = [...placed.map((m) => ({ ...m, mine: false })), ...chosen.map((c) => ({ day: c.day, slot: c.slot, recipeId: c.recipe.id, mine: true }))];
    for (const c of all.filter((m) => m.mine)) {
      const others = all.filter((m) => m !== c);
      expect(others.some((o) => o.recipeId === c.recipeId && mondayOf(o.day) === mondayOf(c.day))).toBe(false);
      const at = (m: { day: string; slot: MealSlot }) => daysBetween(MONDAY, m.day) * 2 + (m.slot === "dinner" ? 1 : 0);
      const near = others.filter((o) => Math.abs(at(o) - at(c)) === 1);
      expect(near.map((o) => byId.get(o.recipeId)!.category)).not.toContain(byId.get(c.recipeId)!.category);
    }
    for (const week of new Set(chosen.map((c) => mondayOf(c.day)))) {
      const ofWeek = chosen.filter((c) => mondayOf(c.day) === week);
      expect(ofWeek.filter((c) => !tried.has(c.recipe.id)).length).toBeGreaterThanOrEqual(untriedQuota(ofWeek.length));
    }
  });

  it("same data, same preview, whatever order the database returns; another owner, another week", () => {
    const { recipes, table, placed, empty } = setup("same");
    const first = idsOf(fill(recipes, { places: empty, placed }, table));
    expect(idsOf(fill([...recipes].reverse(), { places: [...empty].reverse(), placed: [...placed].reverse() }, table))).toEqual(first);
    expect(idsOf(fill(recipes, { places: empty, placed, ownerId: "owner-2" }, table))).not.toEqual(first);
  });

  it("«Rigenera» changes that place, keeps the rules with the others and goes through everything before repeating", () => {
    const recipes = catalogue("again", 120);
    const week = places(MONDAY, 7);
    const plan = fill(recipes, { places: week });
    const place = plan[5]!;
    const kept: FilledMeal[] = plan.filter((p) => p !== place).map((p) => ({ day: p.day, slot: p.slot, recipeId: p.pick!.candidate.id, proposed: true }));
    const seen = [place.pick!.candidate.id];
    for (let step = 1; step <= 6; step++) {
      const again = fill(recipes, { places: [place], placed: kept, step, seen });
      expect(again).toHaveLength(1);
      const id = again[0]!.pick!.candidate.id;
      expect([...seen, ...kept.map((k) => k.recipeId)]).not.toContain(id);
      expect(idsOf(fill(recipes, { places: [place], placed: kept, step, seen }))).toEqual([id]);
      seen.push(id);
    }
    // Two left: they alternate; one left: nothing else to offer.
    const two = [cand("a"), cand("b")];
    expect(idsOf(fill(two, { places: [place], step: 2, seen: ["a", "b"] }))).toEqual(["a"]);
    expect(idsOf(fill([cand("a")], { places: [place], step: 1, seen: ["a"] }))).toEqual([null]);
    // After the first round, not the ones just seen.
    const six = ["a", "b", "c", "d", "e", "f"];
    for (let step = 6; step < 30; step++) expect(["a", "b", "c"]).toContain(idsOf(fill(six.map((id) => cand(id)), { places: [place], step, seen: six }))[0]);
  });
});

describe("what a week adds", () => {
  it("spreads the never cooked ones along the week: 5 of 14", () => {
    const recipes = Array.from({ length: 80 }, (_, i) => cand(`r${i}`, { categories: [CATEGORIES[i % 5]!] }));
    const tried = recipes.slice(0, 70).map((r) => r.id);
    const plan = fill(recipes, { places: places(MONDAY, 7) }, [person([], tried)]);
    const untried = plan.map((p) => !tried.includes(p.pick!.candidate.id));
    expect(untried.filter(Boolean).length).toBeGreaterThanOrEqual(5);
    expect(untried.slice(0, 6).filter(Boolean).length).toBeGreaterThanOrEqual(2);
  });

  it("an expiry pushes one meal only, counted from the day of the meal, also when a meal already there uses it", () => {
    const spinach = Array.from({ length: 4 }, (_, i) => cand(`s${i}`, { requiredIngredientIds: ["spinaci"] }));
    const expiring = [{ ingredientId: "spinaci", name: "spinaci", expiresOn: "2026-12-23" }];
    const plan = fill(spinach, { places: places(MONDAY, 4, ["dinner"]), expiring });
    expect(plan.map((p) => p.pick!.reason?.kind ?? null)).toEqual(["expiry", null, null, null]);
    // Thursday 24 is after the date: nothing to use up.
    expect(fill(spinach, { places: [{ day: "2026-12-24", slot: "dinner" }], expiring })[0]!.pick!.reason).toBeNull();

    const there: FilledMeal = { day: "2026-12-22", slot: "dinner", recipeId: "s0" };
    const monday = [{ day: MONDAY, slot: "dinner" as const }];
    expect(fill(spinach, { places: monday, placed: [there], expiring })[0]!.pick!.reason).toBeNull();
    // A skipped meal, or one cooked from another pantry, leaves the spinach there.
    expect(fill(spinach, { places: monday, placed: [{ ...there, usesPantry: false }], expiring })[0]!.pick!.reason?.kind).toBe("expiry");
  });

  it("a lot that also counts as its family is spent under both names", () => {
    const milk = [
      { ingredientId: "latte-intero", name: "latte intero", expiresOn: "2026-12-22" },
      { ingredientId: "latte", lotIngredientId: "latte-intero", name: "latte intero", expiresOn: "2026-12-22" },
    ];
    const recipes = [cand("a", { requiredIngredientIds: ["latte"] }), cand("b", { requiredIngredientIds: ["latte-intero"] })];
    expect(fill(recipes, { places: places(MONDAY, 1), expiring: milk }).filter((p) => p.pick?.reason?.kind === "expiry")).toHaveLength(1);
  });

  it("a recipe of Sunday waits before coming back on Monday, though it is another week", () => {
    const sunday: FilledMeal = { day: addDays(MONDAY, -1), slot: "dinner", recipeId: "a" };
    const monday = [{ day: MONDAY, slot: "dinner" as const }];
    expect(idsOf(fill([cand("a"), cand("b")], { places: monday, placed: [sunday] }))).toEqual(["b"]);
    expect(idsOf(fill([cand("a")], { places: monday, placed: [sunday] }))).toEqual(["a"]);
  });

  it("leaves the place empty when nothing fits, and says when only the minutes keep something out", () => {
    const long = [cand("a", { totalMinutes: 90 })];
    const monday = [{ day: MONDAY, slot: "dinner" as const }];
    expect(fill(long, { places: monday, weekdayMaxMinutes: 30 })).toEqual([{ day: MONDAY, slot: "dinner", pick: null, longerExist: true, ruleExcludes: false }]);
    expect(fill([cand("a", { dietary: "incompatible" })], { places: monday, weekdayMaxMinutes: 30 })[0]).toMatchObject({ pick: null, longerExist: false });
    // Christmas is a holiday: the limit does not apply.
    expect(idsOf(fill(long, { places: [{ day: "2026-12-25", slot: "dinner" }], weekdayMaxMinutes: 30 }))).toEqual(["a"]);
  });

  it("uses the table of each day", () => {
    const recipes = [cand("nuts"), cand("plain", { categories: ["secondi"] })];
    const plan = fill(recipes, { places: places(MONDAY, 2, ["dinner"]), dietaryOn: (day, c) => (c.id === "nuts" && day === MONDAY ? "incompatible" : "compatible") });
    expect(idsOf(plan)).toEqual(["plain", "nuts"]);
  });
});

describe("«Regole dei pasti» and what is a meal (calendario.md §14 step 10)", () => {
  const monday = [{ day: MONDAY, slot: "dinner" as const }];
  const only = (recipe: Cand, options: Partial<CalendarFillOptions<Cand>> = {}) => fill([recipe], { places: monday, ...options })[0]!;

  it("a starter, a snack or a side alone is never lunch or dinner, unless the rule names it", () => {
    const hummus = cand("hummus", { categories: ["aperitivi_snack", "antipasti"] });
    const potatoes = cand("patate", { categories: ["contorni"] });
    for (const c of [hummus, potatoes]) {
      expect(only(c)).toMatchObject({ pick: null, longerExist: false, ruleExcludes: false });
      expect(idsOf(fill([c], { places: [{ day: MONDAY, slot: "snack" }] }))).toEqual([c.id]);
    }
    // Also something that stands on its own: fine.
    expect(only(cand("insalatona", { categories: ["contorni", "piatti_unici"] })).pick).not.toBeNull();
    expect(only(potatoes, { rules: [{ slot: "dinner", weekday: null, foods: ["contorni"] }] }).pick?.candidate.id).toBe("patate");
    // «Pesce» doesn't ask for a fish starter as the whole dinner.
    expect(only(cand("impepata", { categories: ["antipasti"], fish: true }), { rules: [{ slot: "dinner", weekday: null, foods: ["pesce"] }] })).toMatchObject({ pick: null, ruleExcludes: false });
  });

  it("is a hard filter in its places only", () => {
    const recipes = [...catalogue("rules", 80), ...Array.from({ length: 6 }, (_, i) => cand(`f${i}`, { categories: ["secondi"], fish: true }))];
    const plan = fill(recipes, { places: places(MONDAY, 14), rules: [{ slot: "dinner", weekday: 4, foods: ["pesce"] }, { slot: "lunch", weekday: null, foods: ["primi"] }] });
    for (const p of plan) {
      if (p.slot === "lunch") expect(p.pick!.candidate.categories).toEqual(["primi"]);
      if (p.slot === "dinner" && ["2026-12-25", "2027-01-01"].includes(p.day)) expect(p.pick!.candidate.fish).toBe(true);
    }
    expect(plan.some((p) => p.slot === "dinner" && !p.pick!.candidate.fish)).toBe(true);
  });

  it("without rules proposes exactly the same", () => {
    const recipes = catalogue("no-rules", 80);
    const week = places(MONDAY, 7);
    expect(fill(recipes, { places: week, rules: [] })).toEqual(fill(recipes, { places: week }));
    expect(idsOf(fill(recipes, { places: week, rules: [{ slot: "snack", weekday: null, foods: ["dolci"] }] }))).toEqual(idsOf(fill(recipes, { places: week })));
  });

  it("too strict: the place stays empty and says whether the rule or the minutes would open it", () => {
    const rules = [{ slot: "dinner" as const, weekday: null, foods: ["pesce" as const] }];
    expect(only(cand("a"), { rules })).toMatchObject({ pick: null, longerExist: false, ruleExcludes: true });
    expect(only(cand("a", { totalMinutes: 90 }), { rules, weekdayMaxMinutes: 30 })).toMatchObject({ pick: null, longerExist: false, ruleExcludes: true });
    expect(only(cand("a", { totalMinutes: 90, fish: true }), { rules, weekdayMaxMinutes: 30 })).toMatchObject({ pick: null, longerExist: true, ruleExcludes: false });
    // Allergies and «non rifarei» are never named as what to change.
    expect(only(cand("a", { dietary: "incompatible" }), { rules })).toMatchObject({ pick: null, longerExist: false, ruleExcludes: false });
    expect(fill([cand("a")], { places: monday, rules }, [person([cooked("a", 40, "never")])])[0]).toMatchObject({ pick: null, ruleExcludes: false });
  });
});

describe("simulation with a calendar (consigli.md §10.1, short: 60 days, 10 people)", () => {
  it("never an allergen, never one of the last three days, more liked than by chance", () => {
    const random = rng(hash("simulation"));
    const ALLERGENS = ["glutine", "latte", "uova", "arachidi"];
    const recipes = Array.from({ length: 150 }, (_, i) =>
      cand(`r${String(i).padStart(3, "0")}`, { categories: [CATEGORIES[Math.floor(random() * 5)]!], totalMinutes: 10 + Math.floor(random() * 80), allergens: ALLERGENS.filter(() => random() < 0.15), requiredIngredientIds: [`i${Math.floor(random() * 20)}`] }),
    );
    const START = "2026-10-05";
    let proposals = 0;
    let recent = 0;
    let liked = 0;
    let chance = 0;
    let expiryUsed = 0;
    for (let who = 0; who < 10; who++) {
      const allergy = who % 4 === 0 ? ALLERGENS[who % ALLERGENS.length]! : null;
      const taste = new Map(recipes.map((r) => [r.id, random()]));
      const loves = new Map(CATEGORIES.map((c) => [c, random()]));
      const hidden = (r: Cand) => (taste.get(r.id)! + loves.get(r.category as Category)!) / 2;
      const safe = recipes.filter((r) => !allergy || !r.allergens.includes(allergy));
      const average = safe.reduce((sum, r) => sum + hidden(r), 0) / safe.length;
      const history: Array<CookedEntry & { day: string }> = [];
      for (let week = 0; week < 9; week++) {
        const monday = addDays(START, week * 7);
        const now = new Date(`${monday}T08:00:00Z`);
        const profile = tasteProfile(history, [], now, { tried: history.map((h) => h.recipeId!) });
        const expiring = [{ ingredientId: `i${Math.floor(random() * 20)}`, name: "qualcosa", expiresOn: addDays(monday, 3) }];
        const plan = planCalendarFill(recipes, {
          places: places(monday, 7),
          placed: history.filter((h) => h.day >= addDays(monday, -2)).map((h) => ({ day: h.day, slot: "dinner" as const, recipeId: h.recipeId!, usesPantry: false })),
          ownerId: `person-${who}`,
          today: monday,
          tableOn: () => [profile],
          dietaryOn: (_, c) => (allergy && c.allergens.includes(allergy) ? "incompatible" : "compatible"),
          expiring,
        });
        expect(plan.filter((p) => p.pick?.reason?.kind === "expiry").length).toBeLessThanOrEqual(1);
        expiryUsed += plan.some((p) => p.pick?.reason?.kind === "expiry") ? 1 : 0;
        const before = [...history];
        for (const p of plan) {
          const r = p.pick!.candidate;
          expect(allergy !== null && r.allergens.includes(allergy)).toBe(false);
          // The meal's day, the day before and the one before that.
          if (before.some((h) => h.recipeId === r.id && daysBetween(h.day, p.day) <= 2)) recent++;
          if (week >= 4) {
            proposals++;
            if (hidden(r) > average) liked++;
            chance += safe.filter((s) => hidden(s) > average).length / safe.length;
          }
          const score = hidden(r);
          history.push({ recipeId: r.id, category: r.category, feedback: score > 0.6 ? "again" : score > 0.35 ? "meh" : "never", cookedAt: new Date(`${p.day}T19:00:00Z`), day: p.day });
        }
      }
    }
    expect(recent).toBe(0);
    expect(liked / chance).toBeGreaterThan(1.15);
    expect(expiryUsed).toBeGreaterThan(20);
    expect(proposals).toBe(10 * 5 * 14);
  });
});

describe("lunch and dinner are meals", () => {
  const sweets = [cand("tiramisu", { categories: ["dolci"] }), cand("pancake", { categories: ["colazioni_merende", "dolci"] })];

  it("leaves the place empty rather than proposing a dessert or a breakfast", () => {
    expect(idsOf(fill(sweets, { places: places(MONDAY, 1) }))).toEqual([null, null]);
  });

  it("keeps a recipe that is also something else, and one without categories", () => {
    const both = [cand("torta-salata", { categories: ["dolci", "piatti_unici"] }), cand("boh", { categories: [], category: null })];
    expect(idsOf(fill([...sweets, ...both], { places: places(MONDAY, 1) })).sort()).toEqual(["boh", "torta-salata"]);
  });

  it("still proposes them for breakfast and dessert", () => {
    expect(idsOf(fill(sweets, { places: places(MONDAY, 1, ["breakfast", "dessert"]) })).every((id) => id !== null)).toBe(true);
  });
});
