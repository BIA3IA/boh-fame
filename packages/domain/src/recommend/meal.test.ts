import { describe, expect, it } from "vitest";
import { surpriseReason } from "./explain.ts";
import { isWorkday, LUNCH_UNTIL_HOUR, mainMealAllDay, MEAL_TIME_WEIGHTS, MEAL_WEIGHTS, mealFactor, nextMainMeal, type MealContext } from "./factors.ts";
import { pickSurprise, surpriseWeightAt } from "./surprise.ts";
import { picksForToday, scoreForToday } from "./today.ts";
import { tasteProfile } from "./taste.ts";
import { planWheelFill } from "./wheel-fill.ts";

/**
 * Pasto e ora (docs/algoritmi/consigli.md §5.4, decision 5; docs/decisions.md «Pasto e ora»):
 * the category against the meal, the time on a working-day lunch, which meal each page asks for.
 */

const THURSDAY = "2026-12-17";
const SATURDAY = "2026-12-19";
const lunch = (day: string): MealContext => ({ meal: "pranzo", day });
const dinner = (day: string): MealContext => ({ meal: "cena", day });
const recipe = (categories: string[], totalMinutes: number | null = null) => ({ categories, totalMinutes });

describe("the weights are the document's (§5.4): changing one means a new entry in docs/decisions.md", () => {
  it("categories against the meal", () => {
    expect(MEAL_WEIGHTS).toEqual({
      primi: { principale: 1, colazione: 0.2, merenda: 0.3 },
      secondi: { principale: 1, colazione: 0.2, merenda: 0.3 },
      piatti_unici: { principale: 1, colazione: 0.2, merenda: 0.3 },
      antipasti: { principale: 0.6, colazione: 0.2, merenda: 0.5 },
      contorni: { principale: 0.6, colazione: 0.2, merenda: 0.5 },
      aperitivi_snack: { principale: 0.6, colazione: 0.3, merenda: 1.2 },
      dolci: { principale: 0.5, colazione: 1.5, merenda: 1.5 },
      colazioni_merende: { principale: 0.2, colazione: 2, merenda: 2 },
    });
    expect(MEAL_TIME_WEIGHTS).toEqual({ slowOverMinutes: 60, slow: 0.6, quickUpToMinutes: 30, quick: 1.2 });
    expect(LUNCH_UNTIL_HOUR).toBe(15);
  });
});

describe("mealFactor", () => {
  it("lunch and dinner share a column; breakfast and snack have their own", () => {
    for (const ctx of [lunch(SATURDAY), dinner(THURSDAY), mainMealAllDay(THURSDAY)]) {
      expect(mealFactor(recipe(["primi"]), ctx).value).toBe(1);
      expect(mealFactor(recipe(["contorni"]), ctx).value).toBe(0.6);
      expect(mealFactor(recipe(["dolci"]), ctx).value).toBe(0.5);
      expect(mealFactor(recipe(["colazioni_merende"]), ctx).value).toBe(0.2);
    }
    expect(mealFactor(recipe(["colazioni_merende"]), { meal: "colazione", day: THURSDAY }).value).toBe(2);
    expect(mealFactor(recipe(["secondi"]), { meal: "colazione", day: THURSDAY }).value).toBe(0.2);
    expect(mealFactor(recipe(["aperitivi_snack"]), { meal: "merenda", day: THURSDAY }).value).toBe(1.2);
    expect(mealFactor(recipe(["antipasti"]), { meal: "merenda", day: THURSDAY }).value).toBe(0.5);
  });

  it("with more than one category the best suited counts", () => {
    expect(mealFactor(recipe(["antipasti", "piatti_unici"]), dinner(THURSDAY)).value).toBe(1);
    expect(mealFactor(recipe(["piatti_unici", "antipasti"]), dinner(THURSDAY)).value).toBe(1);
    expect(mealFactor(recipe(["primi", "dolci"]), { meal: "colazione", day: THURSDAY }).value).toBe(1.5);
  });

  it("unknown stays neutral: no category, a category not in the table, no time", () => {
    expect(mealFactor(recipe([]), dinner(THURSDAY))).toEqual({ value: 1, reason: null });
    expect(mealFactor(recipe(["bevande"]), { meal: "colazione", day: THURSDAY })).toEqual({ value: 1, reason: null });
    expect(mealFactor(recipe(["bevande", "dolci"]), dinner(THURSDAY)).value).toBe(0.5);
    // Only the table's own keys: nothing inherited from Object.prototype.
    expect(mealFactor(recipe(["constructor", "toString"]), dinner(THURSDAY))).toEqual({ value: 1, reason: null });
    expect(mealFactor(recipe(["primi"], null), lunch(THURSDAY))).toEqual({ value: 1, reason: null });
  });

  it("the time counts only on a working-day lunch: more than 60 minutes ×0.6, up to 30 ×1.2", () => {
    const at = (minutes: number, ctx: MealContext) => mealFactor(recipe(["primi"], minutes), ctx).value;
    expect([0, 15, 30, 31, 45, 60, 61, 240].map((m) => at(m, lunch(THURSDAY)))).toEqual([1.2, 1.2, 1.2, 1, 1, 1, 0.6, 0.6]);
    for (const ctx of [lunch(SATURDAY), lunch("2026-12-20"), dinner(THURSDAY), mainMealAllDay(THURSDAY)]) {
      expect([15, 45, 240].map((m) => at(m, ctx))).toEqual([1, 1, 1]);
    }
    // Multiplied with the category: a slow starter at a working-day lunch.
    expect(mealFactor(recipe(["antipasti"], 90), lunch(THURSDAY)).value).toBeCloseTo(0.36);
  });

  it("speaks only above 1 (§8): a quick working-day lunch, breakfast, snack; never lunch or dinner alone", () => {
    expect(mealFactor(recipe(["primi"], 20), lunch(THURSDAY)).reason).toBe("Veloce per un pranzo in settimana");
    expect(mealFactor(recipe([], 20), lunch(THURSDAY)).reason).toBe("Veloce per un pranzo in settimana");
    // Quick, but a starter: 0.6 × 1.2 is still below 1.
    expect(mealFactor(recipe(["antipasti"], 20), lunch(THURSDAY)).reason).toBeNull();
    expect(mealFactor(recipe(["primi"], 20), lunch(SATURDAY)).reason).toBeNull();
    expect(mealFactor(recipe(["primi"], 20), dinner(THURSDAY)).reason).toBeNull();
    expect(mealFactor(recipe(["primi"], 20), mainMealAllDay(THURSDAY)).reason).toBeNull();
    expect(mealFactor(recipe(["dolci"]), { meal: "colazione", day: THURSDAY }).reason).toBe("Per colazione");
    expect(mealFactor(recipe(["aperitivi_snack"]), { meal: "merenda", day: THURSDAY }).reason).toBe("Per merenda");
    expect(mealFactor(recipe(["primi"]), { meal: "merenda", day: THURSDAY }).reason).toBeNull();
  });
});

describe("isWorkday («in settimana»)", () => {
  it("Monday to Friday", () => {
    expect(["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18"].map(isWorkday)).toEqual([true, true, true, true, true]);
    expect([SATURDAY, "2026-12-20"].map(isWorkday)).toEqual([false, false]);
  });

  it("not on a national holiday, Easter Monday included", () => {
    // Christmas 2026 is a Friday, Santo Stefano a Saturday; 1 January and Epiphany 2027 are a Friday and a Wednesday.
    expect(["2026-12-25", "2027-01-01", "2027-01-06", "2026-12-08", "2027-06-02", "2027-11-01"].map(isWorkday)).toEqual([false, false, false, false, false, false]);
    // 25 April, 1 May, 15 August 2028 on a Tuesday, a Monday, a Tuesday; Santo Stefano 2025 on a Friday.
    expect(["2028-04-25", "2028-05-01", "2028-08-15", "2025-12-26"].map(isWorkday)).toEqual([false, false, false, false]);
    expect(isWorkday("2027-03-29")).toBe(false); // Pasquetta 2027
    expect(isWorkday("2027-03-30")).toBe(true);
    expect(isWorkday("2027-10-04")).toBe(false); // San Francesco, a Monday, national holiday from 2026
    expect(isWorkday("2023-10-04")).toBe(true); // a Wednesday, before it was
    expect(isWorkday("2026-12-07")).toBe(true); // Sant'Ambrogio is Milan's, not national
  });
});

describe("nextMainMeal: the next main meal from the clock in Rome (decision 5)", () => {
  const at = (iso: string) => nextMainMeal(new Date(iso));

  it("lunch until 15:00, then dinner; never breakfast or snack", () => {
    // Winter, UTC+1.
    expect(at("2026-12-17T07:00:00Z")).toEqual({ meal: "pranzo", day: THURSDAY }); // 08:00
    expect(at("2026-12-17T13:59:59Z")).toEqual({ meal: "pranzo", day: THURSDAY }); // 14:59:59
    expect(at("2026-12-17T14:00:00Z")).toEqual({ meal: "cena", day: THURSDAY }); // 15:00
    expect(at("2026-12-17T22:59:00Z")).toEqual({ meal: "cena", day: THURSDAY }); // 23:59
    expect(at("2026-12-17T23:30:00Z")).toEqual({ meal: "pranzo", day: "2026-12-18" }); // 00:30, the next day
    // Summer, UTC+2: the hour is Rome's, not the server's.
    expect(at("2027-07-08T12:59:00Z")).toEqual({ meal: "pranzo", day: "2027-07-08" }); // 14:59
    expect(at("2027-07-08T13:00:00Z")).toEqual({ meal: "cena", day: "2027-07-08" }); // 15:00
  });
});

describe("Sorprendimi and the wheel: weight and reason", () => {
  const cand = (id: string, categories: string[], totalMinutes: number | null) => ({ id, category: categories[0] ?? null, categories, totalMinutes, status: "ready" as const, dietary: null });
  const NOW = new Date("2026-12-17T11:30:00Z");
  const quick = cand("quick", ["primi"], 15);
  const slow = cand("slow", ["secondi"], 150);
  const cornetti = cand("cornetti", ["colazioni_merende"], 40);

  it("the taste times the meal, for guests too; «non rifarei» stays 0", () => {
    const taste = tasteProfile([{ recipeId: "slow", category: "secondi", feedback: "never", cookedAt: new Date("2026-12-01T19:00:00Z") }], ["quick"], NOW);
    expect(surpriseWeightAt(quick, null, lunch(THURSDAY))).toBe(1.2);
    expect(surpriseWeightAt(quick, taste, lunch(THURSDAY))).toBeCloseTo(1.8 * 1.2);
    expect(surpriseWeightAt(slow, null, lunch(THURSDAY))).toBe(0.6);
    expect(surpriseWeightAt(slow, taste, lunch(THURSDAY))).toBe(0);
    expect(surpriseWeightAt(cornetti, null, dinner(THURSDAY))).toBe(0.2);
  });

  it("the strongest factor speaks: a favourite (×1.8) before a quick lunch (×1.2), the meal before variety", () => {
    const fav = tasteProfile([], ["quick"], NOW);
    expect(surpriseReason(quick, fav, lunch(THURSDAY))?.text).toBe("Tra i tuoi preferiti");
    expect(surpriseReason(quick, null, lunch(THURSDAY))).toEqual({ kind: "meal", text: "Veloce per un pranzo in settimana", tone: "good" });
    // Something of another category cooked yesterday: variety would speak, the meal speaks louder.
    const variety = tasteProfile([{ recipeId: "x", category: "dolci", feedback: null, cookedAt: new Date("2026-12-16T19:00:00Z") }], [], NOW);
    expect(surpriseReason(quick, variety, lunch(THURSDAY))?.kind).toBe("meal");
    expect(surpriseReason(quick, variety, dinner(THURSDAY))?.text).toBe("Qualcosa di diverso da ieri");
    // Breakfast (×2) beats a favourite, not a liked one (×2.5).
    const breakfast: MealContext = { meal: "colazione", day: THURSDAY };
    expect(surpriseReason(cornetti, tasteProfile([], ["cornetti"], NOW), breakfast)?.text).toBe("Per colazione");
    const liked = tasteProfile([{ recipeId: "cornetti", category: "colazioni_merende", feedback: "again", cookedAt: new Date("2026-12-01T08:00:00Z") }], [], NOW);
    expect(surpriseReason(cornetti, liked, breakfast)?.text).toBe("Ti era piaciuta");
  });

  it("never praises what was just cooked, quick or not", () => {
    const yesterday = tasteProfile([{ recipeId: "quick", category: "primi", feedback: "again", cookedAt: new Date("2026-12-16T19:00:00Z") }], [], NOW);
    expect(surpriseReason(quick, yesterday, lunch(THURSDAY))).toBeNull();
  });

  it("at a working-day lunch the quick come first more often than the slow; at dinner as often", () => {
    const pool = [quick, slow];
    const firsts = (meal: MealContext) => {
      let q = 0;
      for (let i = 0; i < 600; i++) if (pickSurprise(pool, `s${i}`, { exclude: [], onScreen: [] }, 1, (c) => surpriseWeightAt(c, null, meal)).picked[0]!.id === "quick") q++;
      return q;
    };
    // 1.2 against 0.6: two in three. At dinner one in two.
    expect(firsts(lunch(THURSDAY))).toBeGreaterThan(360);
    expect(Math.abs(firsts(dinner(THURSDAY)) - 300)).toBeLessThan(60);
    expect(Math.abs(firsts(lunch(SATURDAY)) - 300)).toBeLessThan(60);
  });

  it("the wheel uses the same weight and says the same", () => {
    const out = planWheelFill([quick, slow, cornetti], 3, "w", { taste: null, meal: lunch(THURSDAY) });
    expect(out.find((p) => p.candidate.id === "quick")!.reason).toBe("Veloce per un pranzo in settimana");
    expect(out.find((p) => p.candidate.id === "slow")!.reason).toBeNull();
    let cornettiFirst = 0;
    for (let i = 0; i < 300; i++) if (planWheelFill([quick, cornetti], 1, `w${i}`, { taste: null, meal: dinner(THURSDAY) })[0]!.candidate.id === "cornetti") cornettiFirst++;
    // 0.2 against 1: one in six.
    expect(cornettiFirst).toBeLessThan(80);
  });
});

describe("the home: the main meal all day, without the time", () => {
  const cand = (id: string, categories: string[], totalMinutes: number | null) => ({ id, category: categories[0] ?? null, categories, totalMinutes, occasions: [], produce: [], status: "ready" as const });

  it("holds back what doesn't suit a main meal and never speaks of the meal", () => {
    const day = THURSDAY;
    expect(scoreForToday(cand("p", ["primi"], 15), day, null)).toMatchObject({ weight: 1, reason: null });
    expect(scoreForToday(cand("s", ["secondi"], 150), day, null)).toMatchObject({ weight: 1, reason: null });
    expect(scoreForToday(cand("d", ["dolci"], 40), day, null).weight).toBe(0.5);
    expect(scoreForToday(cand("c", ["colazioni_merende"], 20), day, null).weight).toBe(0.2);
    expect(scoreForToday(cand("u", ["antipasti", "piatti_unici"], 20), day, null).weight).toBe(1);
  });

  it("the recipe of the day is rarely breakfast (weights squared: 1 against 0.04)", () => {
    const catalog = [cand("a", ["primi"], 20), cand("b", ["secondi"], 90), cand("c", ["colazioni_merende"], 20)];
    let breakfast = 0;
    for (let d = 0; d < 300; d++) if (picksForToday(catalog, THURSDAY, `today:${d}`, 3, null)[0]!.candidate.id === "c") breakfast++;
    expect(breakfast).toBeLessThan(20);
  });
});
