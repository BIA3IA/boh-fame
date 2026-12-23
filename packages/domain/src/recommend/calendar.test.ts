import type { Category, CookFeedback, MealSlot } from "@boh/contracts";
import { describe, expect, it } from "vitest";
import {
  calendarSlotSeed,
  expirySignalOn,
  isFishDish,
  matchesFoods,
  mealFactor,
  passesWeekdayMaxMinutes,
  planCalendarSuggestions,
  ruleFor,
  slotToMeal,
  tasteProfile,
  type CalendarCandidate,
  type CookedEntry,
  type TasteProfile,
} from "./index.ts";

/**
 * Calendar suggestions (docs/algoritmi/calendario.md §4.1, §4.2, §14 step 5; consigli.md §4–§8, A.3):
 * - dessert accepts only «dolci» with meal factor ×1;
 * - recipes already present on the same day are excluded (filter 8);
 * - recipes already planned for tomorrow or the day after go into `queued`;
 * - `weekdayMaxMinutes` filters lunch & dinner on Italian workdays (not holidays, weekends or other slots),
 *   excluding unknown times;
 * - pantry expiries count from the meal's day (not today) and speak first;
 * - «Da controllare» (`unverified`) is never proposed automatically;
 * - `draw` («Altre tre») is deterministic per owner + day + slot + draw and cycles without immediate repeats.
 */

const NOW = new Date("2026-12-21T10:00:00Z"); // Monday 21 Dec 2026
const WORKDAY = "2026-12-21"; // Monday
const CHRISTMAS = "2026-12-25"; // Friday, national holiday
const SANTO_STEFANO = "2026-12-26"; // Saturday, national holiday
const SATURDAY = "2026-12-19";
const SUNDAY = "2026-12-20";
const OWNER = "owner-1";

const cooked = (recipeId: string, daysAgo: number, feedback: CookFeedback | null = null, category: string | null = null): CookedEntry => ({
  recipeId,
  category,
  feedback,
  cookedAt: new Date(NOW.getTime() - daysAgo * 86_400_000),
});
const person = (entries: CookedEntry[] = [], favorites: string[] = [], tried: string[] = []): TasteProfile => tasteProfile(entries, favorites, NOW, { tried });

const cand = (id: string, extra: Partial<CalendarCandidate> = {}): CalendarCandidate => ({
  id,
  category: (extra.categories?.[0] ?? "primi") as Category | null,
  categories: ["primi"],
  totalMinutes: 30,
  occasions: [],
  produce: [],
  dietary: null,
  status: "ready",
  ...extra,
});

const ids = (plan: { picks: ReadonlyArray<{ candidate: { id: string } }> }) => plan.picks.map((p) => p.candidate.id);

describe("dessert slot (§3.2, §4.2)", () => {
  it("maps slots to meals and gives «dolce» factor ×1 with no meal reason", () => {
    expect(slotToMeal("breakfast")).toBe("colazione");
    expect(slotToMeal("lunch")).toBe("pranzo");
    expect(slotToMeal("snack")).toBe("merenda");
    expect(slotToMeal("dinner")).toBe("cena");
    expect(slotToMeal("dessert")).toBe("dolce");
    expect(mealFactor({ categories: ["dolci"], totalMinutes: 20 }, { meal: "dolce", day: WORKDAY })).toEqual({ value: 1, reason: null });
  });

  it("proposes only «dolci» for the dessert slot, with meal factor ×1", () => {
    const cat = [
      cand("pasta", { categories: ["primi"] }),
      cand("torta", { categories: ["dolci"] }),
      cand("crostata", { categories: ["colazioni_merende", "dolci"] }),
      cand("brioche", { categories: ["colazioni_merende"] }),
      cand("tiramisu", { categories: ["dolci"] }),
    ];
    const plan = planCalendarSuggestions(cat, { day: WORKDAY, slot: "dessert", ownerId: OWNER, table: [] });
    expect(new Set(ids(plan))).toEqual(new Set(["torta", "crostata", "tiramisu"]));
    for (const p of plan.picks) {
      expect(p.candidate.categories).toContain("dolci");
      expect(p.weight).toBe(1);
      expect(p.reason).toBeNull();
    }
  });
});

describe("hard filters: ready, dietary (never toCheck), veto, alreadyPresent", () => {
  it("excludes drafts, incompatible, unverified («Da controllare»), vetoed and alreadyPresent recipes", () => {
    const cat = [
      cand("ok-1"),
      cand("ok-2"),
      cand("ok-3"),
      cand("draft", { status: "draft" }),
      cand("review", { status: "needs_review" }),
      cand("incompat", { dietary: "incompatible" }),
      cand("tocheck", { dietary: "unverified" }),
      cand("vetoed"),
      cand("same-day"),
    ];
    const table = [person([cooked("vetoed", 30, "never")])];
    const plan = planCalendarSuggestions(cat, {
      day: WORKDAY,
      slot: "dinner",
      ownerId: OWNER,
      table,
      alreadyPresent: ["same-day"],
      count: 10,
    });
    expect(new Set(ids(plan))).toEqual(new Set(["ok-1", "ok-2", "ok-3"]));
    expect(plan.poolSize).toBe(3);
    expect(plan.hasMore).toBe(false);
  });
});

describe("queued: just cooked and planned for tomorrow or the day after (consigli A.3)", () => {
  it("keeps recipes planned for tomorrow or the day after out while fresh ones fill the 3 picks", () => {
    const cat = [cand("f1"), cand("f2"), cand("f3"), cand("tomorrow"), cand("day-after")];
    const plan = planCalendarSuggestions(cat, {
      day: WORKDAY,
      slot: "dinner",
      ownerId: OWNER,
      table: [person([cooked("tomorrow", 20, "again")], ["day-after"])],
      plannedSoon: ["tomorrow", "day-after"],
    });
    expect(new Set(ids(plan))).toEqual(new Set(["f1", "f2", "f3"]));
    expect(plan.poolSize).toBe(3);
    expect(plan.hasMore).toBe(false);
  });

  it("falls back to plannedSoon recipes only when fewer than 3 fresh ones exist, and never praises them for taste", () => {
    const cat = [cand("f1"), cand("f2"), cand("tomorrow")];
    const plan = planCalendarSuggestions(cat, {
      day: WORKDAY,
      slot: "dinner",
      ownerId: OWNER,
      table: [person([cooked("tomorrow", 20, "again")])],
      plannedSoon: ["tomorrow"],
    });
    expect(ids(plan)).toHaveLength(3);
    expect(ids(plan)[2]).toBe("tomorrow");
    // Never praise a queued recipe with «Ti era piaciuta».
    expect(plan.picks[2]!.reason).toBeNull();
  });
});

describe("weekdayMaxMinutes (§4.2)", () => {
  const cat = [
    cand("quick", { totalMinutes: 20, categories: ["primi"] }),
    cand("exact", { totalMinutes: 30, categories: ["secondi"] }),
    cand("slow", { totalMinutes: 45, categories: ["piatti_unici"] }),
    cand("unknown", { totalMinutes: null, categories: ["primi"] }),
    cand("sweet-slow", { totalMinutes: 90, categories: ["dolci"] }),
  ];

  it("filters lunch and dinner strictly on workdays, excluding unknown times", () => {
    for (const slot of ["lunch", "dinner"] as const) {
      const plan = planCalendarSuggestions(cat, { day: WORKDAY, slot, ownerId: OWNER, table: [], weekdayMaxMinutes: 30, count: 10 });
      expect(new Set(ids(plan)), slot).toEqual(new Set(["quick", "exact"]));
    }
    expect(passesWeekdayMaxMinutes({ totalMinutes: null }, WORKDAY, "dinner", 30)).toBe(false);
    expect(passesWeekdayMaxMinutes({ totalMinutes: 30 }, WORKDAY, "dinner", 30)).toBe(true);
    expect(passesWeekdayMaxMinutes({ totalMinutes: 31 }, WORKDAY, "dinner", 30)).toBe(false);
  });

  it("does not apply on national holidays (Christmas, Easter Monday) or weekends", () => {
    for (const day of [CHRISTMAS, SANTO_STEFANO, SATURDAY, SUNDAY, "2026-04-06"]) {
      const plan = planCalendarSuggestions(cat, { day, slot: "dinner", ownerId: OWNER, table: [], weekdayMaxMinutes: 30, count: 10 });
      expect(ids(plan), day).toContain("slow");
      expect(ids(plan), day).toContain("unknown");
    }
  });

  it("does not apply to breakfast, snack or dessert even on workdays", () => {
    for (const slot of ["breakfast", "snack"] as MealSlot[]) {
      const plan = planCalendarSuggestions(cat, { day: WORKDAY, slot, ownerId: OWNER, table: [], weekdayMaxMinutes: 30, count: 10 });
      expect(ids(plan), slot).toContain("slow");
      expect(ids(plan), slot).toContain("unknown");
    }
    const dessert = planCalendarSuggestions(cat, { day: WORKDAY, slot: "dessert", ownerId: OWNER, table: [], weekdayMaxMinutes: 30, count: 10 });
    expect(ids(dessert)).toEqual(["sweet-slow"]);
  });
});

describe("pantry expiries relative to meal day (§4.2, consigli §5.5, §8)", () => {
  it("computes signal relative to the meal day, ignoring lots already expired before that day", () => {
    expect(expirySignalOn("2026-12-21", "2026-12-20").signal).toBe(0); // already expired
    expect(expirySignalOn("2026-12-21", "2026-12-21")).toEqual({ signal: 1, daysUntil: 0 });
    expect(expirySignalOn("2026-12-21", "2026-12-22")).toEqual({ signal: 1, daysUntil: 1 });
    expect(expirySignalOn("2026-12-21", "2026-12-23")).toEqual({ signal: 0.6, daysUntil: 2 });
    expect(expirySignalOn("2026-12-21", "2026-12-24")).toEqual({ signal: 0.6, daysUntil: 3 });
    expect(expirySignalOn("2026-12-21", "2026-12-25").signal).toBe(0);
  });

  it("boosts and speaks first for an ingredient expiring on or after the meal's day, not after it expires", () => {
    const spinach = cand("spinach", { occasions: ["natale"], requiredIngredientIds: ["ing-spinaci"] });
    const expiring = [{ ingredientId: "ing-spinaci", name: "spinaci", expiresOn: "2026-12-22" }];

    // Meal on Monday 21 (= today): spinach expires tomorrow -> factor 1.8 and expiry speaks before Natale!
    const mon = planCalendarSuggestions([spinach], { day: "2026-12-21", today: "2026-12-21", slot: "dinner", ownerId: OWNER, table: [], expiring });
    expect(mon.picks[0]!.weight).toBeCloseTo(3 * 1.8, 5);
    expect(mon.picks[0]!.reason).toEqual({ kind: "expiry", text: "Usa spinaci, da finire entro domani" });

    // Meal on Thursday 24: spinach expired on 22 -> no boost, Natale speaks instead.
    const thu = planCalendarSuggestions([spinach], { day: "2026-12-24", today: "2026-12-21", slot: "dinner", ownerId: OWNER, table: [], expiring });
    expect(thu.picks[0]!.weight).toBe(3);
    expect(thu.picks[0]!.reason).toEqual({ kind: "occasion", text: "Per Natale" });
  });
});

describe("groups: «non dispiace a nessuno» and group reasons (§6, §8)", () => {
  it("uses group taste weight and never names a single person in the reason", () => {
    const a = person([cooked("r1", 20, "again"), cooked("r2", 20, "again")]);
    const b = person([cooked("r1", 20, "again"), cooked("r2", 20, "meh")]);
    const cat = [cand("r1"), cand("r2")];
    const plan = planCalendarSuggestions(cat, { day: WORKDAY, slot: "dinner", ownerId: "house-1", table: [a, b] });
    const p1 = plan.picks.find((p) => p.candidate.id === "r1")!;
    const p2 = plan.picks.find((p) => p.candidate.id === "r2")!;
    expect(p1.weight).toBeCloseTo(2.5, 5);
    expect(p1.reason).toEqual({ kind: "taste", text: "Piace a tutti e due" });
    expect(p2.weight).toBeCloseTo(0.695, 3);
    expect(p2.reason).toBeNull();
  });
});

describe("draw («Altre tre») and deterministic seed", () => {
  const ten = Array.from({ length: 10 }, (_, i) => cand(`r${String(i).padStart(2, "0")}`, { categories: [i % 2 === 0 ? "primi" : "secondi"] }));

  it("is deterministic for the same owner + day + slot + draw, regardless of input order", () => {
    const a = planCalendarSuggestions(ten, { day: WORKDAY, slot: "dinner", ownerId: OWNER, table: [], draw: 0 });
    const b = planCalendarSuggestions([...ten].reverse(), { day: WORKDAY, slot: "dinner", ownerId: OWNER, table: [], draw: 0 });
    expect(ids(a)).toEqual(ids(b));
    expect(calendarSlotSeed(OWNER, WORKDAY, "dinner", 0)).toBe(`plan:${OWNER}:${WORKDAY}:dinner:0`);
  });

  it("draw=1 («Altre tre») returns three different recipes when the pool has at least 6, and sets hasMore", () => {
    const d0 = planCalendarSuggestions(ten, { day: WORKDAY, slot: "dinner", ownerId: OWNER, table: [], draw: 0 });
    const d1 = planCalendarSuggestions(ten, { day: WORKDAY, slot: "dinner", ownerId: OWNER, table: [], draw: 1 });
    const d2 = planCalendarSuggestions(ten, { day: WORKDAY, slot: "dinner", ownerId: OWNER, table: [], draw: 2 });
    expect(d0.picks).toHaveLength(3);
    expect(d1.picks).toHaveLength(3);
    expect(d2.picks).toHaveLength(3);
    expect(d0.hasMore).toBe(true);
    expect(d0.poolSize).toBe(10);
    // First three draws of a 10-recipe pool are pairwise disjoint (9 distinct recipes).
    const all9 = [...ids(d0), ...ids(d1), ...ids(d2)];
    expect(new Set(all9).size).toBe(9);
  });

  it("different owners, days or slots get different seeds", () => {
    const a = calendarSlotSeed("owner-a", WORKDAY, "dinner", 0);
    const b = calendarSlotSeed("owner-b", WORKDAY, "dinner", 0);
    const c = calendarSlotSeed("owner-a", "2026-12-22", "dinner", 0);
    const d = calendarSlotSeed("owner-a", WORKDAY, "lunch", 0);
    expect(new Set([a, b, c, d]).size).toBe(4);
  });

  it("«Altre tre» after adding some as options skips nothing never seen (calendario-proposte.md §9.1)", () => {
    for (const size of [7, 12, 20]) {
      for (let n = 0; n < 40; n++) {
        const pool = Array.from({ length: size }, (_, i) => cand(`r${i}`));
        const added: string[] = [];
        const everSeen = new Set<string>();
        let seen: string[] = [];
        // One added from each page, until every recipe should have been on screen once.
        for (let draw = 0; everSeen.size < size; draw++) {
          const page = ids(planCalendarSuggestions(pool, { day: WORKDAY, slot: "dinner", ownerId: `owner-${n}`, table: [], draw, alreadyPresent: added, seen }));
          if (size - everSeen.size >= 3 && page.some((id) => everSeen.has(id))) expect.fail(`${size}/${n}: page ${draw} repeats ${page.join(",")} with ${size - everSeen.size} never seen`);
          for (const id of page) everSeen.add(id);
          seen = [...seen, ...page];
          added.push(page[0]!);
          if (draw > size) expect.fail(`${size}/${n}: ${size - everSeen.size} never seen after ${draw} pages`);
        }
      }
    }
  });

  it("cycles cleanly through full rounds for pools of 4, 5 and 7 recipes across draws 0..4", () => {
    for (const size of [4, 5, 7]) {
      const pool = Array.from({ length: size }, (_, i) => cand(`p${size}-r${i}`, { categories: [i % 2 === 0 ? "primi" : "secondi"] }));
      const pages = [0, 1, 2, 3, 4].map((draw) => planCalendarSuggestions(pool, { day: WORKDAY, slot: "dinner", ownerId: OWNER, table: [], draw }));

      for (const p of pages) {
        expect(p.picks, `size ${size}`).toHaveLength(3);
        expect(p.poolSize, `size ${size}`).toBe(size);
        expect(p.hasMore, `size ${size}`).toBe(true);
        // No duplicates within a single page.
        expect(new Set(ids(p)).size, `size ${size}`).toBe(3);
      }

      // First full round: every recipe in the pool appears before any repeat.
      const seenFirstRound = new Set<string>();
      const roundPages = Math.ceil(size / 3);
      for (let i = 0; i < roundPages; i++) {
        for (const id of ids(pages[i]!)) seenFirstRound.add(id);
      }
      expect(seenFirstRound.size, `size ${size}`).toBe(size);

      // For 7 recipes, draws 0 and 1 are completely disjoint (6 distinct recipes before the 7th on draw 2).
      if (size === 7) {
        expect(new Set([...ids(pages[0]!), ...ids(pages[1]!)]).size).toBe(6);
        const remaining = pool.map((c) => c.id).find((id) => !ids(pages[0]!).includes(id) && !ids(pages[1]!).includes(id))!;
        expect(ids(pages[2]!)).toContain(remaining);
      }

      // Clean restart: no two consecutive draws are ever identical.
      for (let i = 1; i < pages.length; i++) {
        const prev = new Set(ids(pages[i - 1]!));
        const curr = ids(pages[i]!);
        expect(curr.some((id) => !prev.has(id)), `size ${size} draw ${i}`).toBe(true);
      }
    }

    // Pool of 3 has no more pages beyond draw 0.
    const three = Array.from({ length: 3 }, (_, i) => cand(`p3-r${i}`));
    const p3 = planCalendarSuggestions(three, { day: WORKDAY, slot: "dinner", ownerId: OWNER, table: [], draw: 0 });
    expect(p3.hasMore).toBe(false);
    expect(p3.poolSize).toBe(3);
  });
});

describe("«Regole dei pasti» (calendario.md §14 step 10)", () => {
  const FRIDAY = "2026-12-25";
  const every = { slot: "dinner" as const, weekday: null, foods: ["primi" as const] };
  const friday = { slot: "dinner" as const, weekday: 4, foods: ["pesce" as const] };

  it("the rule of the day takes the place of the every-day one, whatever their order", () => {
    for (const rules of [[every, friday], [friday, every]]) {
      expect(ruleFor(rules, FRIDAY, "dinner")).toBe(friday);
      expect(ruleFor(rules, WORKDAY, "dinner")).toBe(every);
      expect(ruleFor(rules, FRIDAY, "lunch")).toBeNull();
    }
    expect(ruleFor(undefined, FRIDAY, "dinner")).toBeNull();
  });

  it("asks for any of the foods; what is unknown is not a match", () => {
    expect(matchesFoods({ categories: ["dolci", "colazioni_merende"] }, ["colazioni_merende", "primi"])).toBe(true);
    expect(matchesFoods({ categories: [] }, ["primi"])).toBe(false);
    expect(matchesFoods({ categories: ["secondi"] }, ["pesce"])).toBe(false);
    expect(matchesFoods({ categories: [], fish: true }, ["pesce"])).toBe(true);
  });

  it("knows a fish dish from its ingredients", () => {
    const i = (key: string | null, department: string | null, allergens: string[] | null = []) => ({ key, department, allergens });
    const pasta = i("spaghetti", "dispensa", ["glutine"]);
    expect(isFishDish([i("salmone", "carne_pesce", ["pesce"]), pasta])).toBe(true);
    expect(isFishDish([i("gamberi", "surgelati", ["crostacei"])])).toBe(true);
    expect(isFishDish([i("cozze", "carne_pesce", ["molluschi"])])).toBe(true);
    expect(isFishDish([pasta, i("tonno-olio", "dispensa", ["pesce"])])).toBe(true);
    // Fish that only seasons, meat with fish, meat, allergens never looked at.
    expect(isFishDish([pasta, i("acciughe-sale", "dispensa", ["pesce"])])).toBe(false);
    const bottarga = i("bottarga", "carne_pesce", ["pesce"]);
    expect(isFishDish([pasta, bottarga])).toBe(false);
    expect(isFishDish([pasta, bottarga, i("vongole", "carne_pesce", ["molluschi"])])).toBe(true);
    expect(isFishDish([i("vitello", "carne_pesce"), i("tonno-olio", "dispensa", ["pesce"])])).toBe(false);
    // A line nobody recognised may be the meat of the tuna, not of the salmon.
    expect(isFishDish([i(null, null, null), i("tonno-olio", "dispensa", ["pesce"])])).toBe(false);
    expect(isFishDish([i(null, null, null), i("salmone", "carne_pesce", ["pesce"])])).toBe(true);
    expect(isFishDish([i("pollo", "carne_pesce")])).toBe(false);
    expect(isFishDish([i("pescato-misto", "carne_pesce", null)])).toBe(false);
    expect(isFishDish([])).toBe(false);
  });

  it("a recipe that uses food to use soon doesn't get past the rule, nor does it move the ones the rule lets in", () => {
    const expiring = [{ ingredientId: "spinaci", name: "spinaci", expiresOn: FRIDAY }];
    const spinach = cand("spinaci", { requiredIngredientIds: ["spinaci"] });
    const plan = (candidates: CalendarCandidate[], day: string) => planCalendarSuggestions(candidates, { day, slot: "dinner", ownerId: OWNER, table: [person()], rules: [friday], expiring });
    expect(plan([spinach, cand("orata", { fish: true })], FRIDAY).picks.map((p) => [p.candidate.id, p.reason?.kind ?? null])).toEqual([["orata", null]]);
    expect(plan([spinach], FRIDAY)).toMatchObject({ picks: [], ruleExcludes: true });
    // Where the rule lets it in, it is still pushed.
    expect(plan([cand("orata-spinaci", { fish: true, requiredIngredientIds: ["spinaci"] })], FRIDAY).picks[0]!.reason?.kind).toBe("expiry");
  });

  it("filters the proposals, and an empty place says when it is the rule", () => {
    const plan = (candidates: CalendarCandidate[], day: string) => planCalendarSuggestions(candidates, { day, slot: "dinner", ownerId: OWNER, table: [person()], rules: [every, friday] });
    const pool = [cand("p1"), cand("p2"), cand("s1", { categories: ["secondi"] }), cand("f1", { categories: ["secondi"], fish: true })];
    expect(plan(pool, WORKDAY).picks.map((p) => p.candidate.id).sort()).toEqual(["p1", "p2"]);
    expect(plan(pool, FRIDAY).picks.map((p) => p.candidate.id)).toEqual(["f1"]);
    expect(plan([cand("p1")], FRIDAY)).toMatchObject({ picks: [], ruleExcludes: true });
    expect(plan([cand("p1", { dietary: "incompatible" })], FRIDAY)).toMatchObject({ picks: [], ruleExcludes: false });
    expect(plan([], FRIDAY)).toMatchObject({ picks: [], ruleExcludes: false });
  });
});
