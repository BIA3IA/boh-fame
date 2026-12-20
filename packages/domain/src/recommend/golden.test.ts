import type { Category, CookFeedback, Occasion, RecipeStatus } from "@boh/contracts";
import { describe, expect, it } from "vitest";
import {
  justCooked,
  neverCooked,
  nextMainMeal,
  nextRanked,
  pickSurprise,
  picksForToday,
  planRoomSuggestions,
  planWheelFill,
  readyOnly,
  seededDraw,
  splitByDietary,
  splitQueued,
  surpriseReason,
  surpriseWeightAt,
  tasteProfile,
  type CompatibilityStatus,
  type CookedEntry,
  type MealContext,
  type TasteProfile,
} from "../index.ts";

/**
 * Fotografie (docs/algoritmi/consigli.md §11 step 1, appendix A.6): what Sorprendimi, the home's
 * picks of the day and the personal wheel's fill propose today, on fixed synthetic catalogues
 * (10, 36 and 80 recipes; the last two hold a few recipes that are not ready) with fixed seeds,
 * through the package's public names. Moving the code (step 2) must leave every snapshot
 * identical; a behaviour change (step 4) updates them in its own PR, with the reason in the
 * commit message.
 *
 * The clock is 18/12/2026 at 20:00 in Rome, a Friday: Sorprendimi and the wheel propose for
 * dinner, the home for the main meal (docs/algoritmi/consigli.md §5.4). The lunch block draws at
 * lunch, on a working day and on a Saturday, for the time factor. The last block is the rooms'
 * suggestions (routes/rooms.ts), through the engine since 20/12/2026 (§11, step 4).
 */

const CATEGORIES: ReadonlyArray<Category | null> = ["antipasti", "primi", "secondi", "contorni", "piatti_unici", "dolci", "colazioni_merende", "aperitivi_snack", null];
const OCCASIONS: readonly Occasion[] = ["tutti_i_giorni", "cena_in_coppia", "amici", "natale", "capodanno", "pasqua", "halloween", "san_valentino", "compleanno", "picnic"];
// Seasons of a few kinds of produce: summer, autumn–winter, spring, all year round.
const SEASONS: ReadonlyArray<readonly number[]> = [[6, 7, 8, 9], [9, 10, 11, 12, 1], [3, 4, 5], [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], [10, 11, 12, 1, 2, 3]];

interface Synthetic {
  id: string;
  category: Category | null;
  categories: Category[];
  totalMinutes: number | null;
  occasions: Occasion[];
  produce: Array<{ months: number[] }>;
  dietary: CompatibilityStatus | null;
  status: RecipeStatus;
}

/**
 * Not ready (docs/algoritmi/consigli.md §4, filter 2): a draft, one to review, one archived, by
 * position and without drawing from the LCG, so every other field of the catalogues stays as it
 * was. None below 11: the catalogue of 10 stays all ready, and its snapshots unchanged.
 */
const statusAt = (i: number): RecipeStatus => (i % 13 === 11 ? "draft" : i % 17 === 14 ? "needs_review" : i % 23 === 20 ? "archived" : "ready");

/**
 * Every category (the meal takes the best suited: §5.4) and the total time, by position and
 * without drawing from the LCG, like the status: every other field stays as it was. One recipe in
 * eight has «piatti unici» as a second category.
 */
const categoriesAt = (i: number, main: Category | null): Category[] => (main === null ? [] : i % 8 === 3 && main !== "piatti_unici" ? [main, "piatti_unici"] : [main]);
const MINUTES: ReadonlyArray<number | null> = [10, 25, 30, 45, 60, 75, 120, null];

/** A tiny LCG of the test's own, so the catalogues don't depend on the code under test. */
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function catalogue(size: number): Synthetic[] {
  const r = lcg(size * 7919);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(r() * list.length)]!;
  const out: Synthetic[] = [];
  for (let i = 0; i < size; i++) {
    const occasions = OCCASIONS.filter(() => r() < 0.12);
    const produce = Array.from({ length: Math.floor(r() * 3) }, () => ({ months: [...pick(SEASONS)] }));
    const d = r();
    const category = pick(CATEGORIES);
    out.push({
      // Shuffled-looking ids: the weighted draw sorts by id first, so its picks don't follow this
      // order («Altre idee», which follows its input, does).
      id: `r${String((i * 37) % 101).padStart(3, "0")}-${i}`,
      category,
      categories: categoriesAt(i, category),
      totalMinutes: MINUTES[i % MINUTES.length]!,
      occasions,
      produce,
      dietary: d < 0.1 ? "incompatible" : d < 0.2 ? "unverified" : d < 0.6 ? "compatible" : null,
      status: statusAt(i),
    });
  }
  return out;
}

// 18/12/2026 at 20:00 in Rome, a Friday: dinner.
const NOW = new Date("2026-12-18T19:00:00Z");
const DINNER = nextMainMeal(NOW);
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000 - 3_600_000);

/** A signed-in person's history on a catalogue: liked, «così così», «non rifarei», favourites, just cooked. */
function history(cat: readonly Synthetic[]): { cooked: CookedEntry[]; favorites: string[] } {
  const cooked: CookedEntry[] = [];
  const favorites: string[] = [];
  cat.forEach((c, i) => {
    const feedback: CookFeedback | null = i % 7 === 0 ? "again" : i % 11 === 3 ? "meh" : i % 13 === 5 ? "never" : null;
    if (feedback) cooked.push({ recipeId: c.id, category: c.category, feedback, cookedAt: daysAgo(10 + (i % 30)) });
    if (i % 5 === 2) favorites.push(c.id);
    // Just cooked: today, yesterday, the day before; one a week ago (not recent).
    if (i % 9 === 4) cooked.push({ recipeId: c.id, category: c.category, feedback: null, cookedAt: daysAgo(i % 4 === 0 ? 7 : i % 3) });
  });
  // A deleted recipe cooked yesterday still counts for variety by category.
  cooked.push({ recipeId: null, category: "primi", feedback: null, cookedAt: daysAgo(1) });
  return { cooked, favorites };
}

const SIZES = [10, 36, 80] as const;
const tasteOf = (cat: readonly Synthetic[]): TasteProfile => {
  const h = history(cat);
  return tasteProfile(h.cooked, h.favorites, NOW);
};

/**
 * `pages` pages of Sorprendimi in a row for a guest and an account, at `meal`. Like
 * routes/search.ts: only the ready ones (filter 2), what was just cooked queued, out of the
 * rounds (decision 3), the weight and the reason with the meal (§5.4, §8), and for an account
 * the quota of recipes never cooked (§7, decision 8).
 */
function surprisePages(cat: readonly Synthetic[], size: number, meal: MealContext, pages: number): string[] {
  const out: string[] = [];
  for (const who of ["guest", "account"] as const) {
    const taste = who === "account" ? tasteOf(cat) : null;
    const weightOf = (c: Synthetic) => surpriseWeightAt(c, taste, meal);
    const { fresh, queued } = splitQueued(readyOnly(cat), (c) => taste !== null && justCooked(taste, c.id));
    // With an account, the quota of recipes never cooked (§7, decision 8).
    const untried = taste ? (c: Synthetic) => neverCooked(taste, c.id) : undefined;
    // Like the browser: the history grows within a round and restarts from the page on screen.
    let exclude: string[] = [];
    let onScreen: string[] = [];
    for (let draw = 1; draw <= pages; draw++) {
      const res = pickSurprise(fresh, `sess-${size}:${draw}`, { exclude, onScreen }, 3, weightOf, queued, untried);
      const ids = res.picked.map((c) => c.id);
      const reasons = res.picked.map((c) => surpriseReason(c, taste, meal)?.text ?? "-");
      const said = reasons.some((r) => r !== "-") || taste !== null;
      out.push(`${who} #${draw}: ${ids.join(" ")} | new=${res.newRound} pool=${res.poolSize}${said ? ` | ${reasons.join(" / ")}` : ""}`);
      exclude = res.newRound ? ids : [...exclude, ...ids];
      onScreen = ids;
    }
  }
  return out;
}

describe("fotografia: Sorprendimi (pickSurprise)", () => {
  for (const size of SIZES) {
    it(`${size} recipes: guest and account, fourteen pages in a row`, () => {
      expect(surprisePages(catalogue(size), size, DINNER, 14)).toMatchSnapshot();
    });
  }

  it("«Altre idee» (nextRanked) and the plain seeded draw", () => {
    const cat = catalogue(36);
    const out: string[] = [];
    let exclude: string[] = [];
    let onScreen: string[] = [];
    for (let page = 1; page <= 14; page++) {
      // Like routes/search.ts: «Altre idee» only ranks the ready ones too (filter 2).
      const res = nextRanked(readyOnly(cat), { exclude, onScreen }, 3);
      const ids = res.picked.map((c) => c.id);
      out.push(`ranked #${page}: ${ids.join(" ")} | new=${res.newRound}`);
      exclude = res.newRound ? ids : [...exclude, ...ids];
      onScreen = ids;
    }
    const weights = (c: Synthetic) => 1 + (c.occasions.length % 3);
    out.push(`seeded: ${seededDraw(cat, 9, "seed-x", weights, [cat[0]!]).map((c) => c.id).join(" ")}`);
    expect(out).toMatchSnapshot();
  });
});

// Days with different signals: Christmas and New Year, out of every feast, Easter 2027
// (28 March), picnic season, Halloween, San Valentino.
const DAYS = ["2026-12-18", "2026-12-28", "2027-01-15", "2027-03-20", "2026-07-15", "2026-10-25", "2027-02-10"] as const;

describe("fotografia: the home's picks of the day (picksForToday)", () => {
  for (const size of SIZES) {
    it(`${size} recipes: guest, account, and an account's allergies first`, () => {
      const cat = catalogue(size);
      const taste = tasteOf(cat);
      // The home only proposes what is known to be fine (routes/recommendations.ts).
      const safe = splitByDietary(cat, (c) => c.dietary).propose;
      const out: string[] = [];
      for (const day of DAYS) {
        const rows = [
          ["guest", picksForToday(cat, day, `today:${day}`, 9, null)],
          ["account", picksForToday(cat, day, `today:${day}:acct-1`, 9, taste)],
          ["allergies", picksForToday(safe, day, `today:${day}:acct-2`, 9, taste)],
        ] as const;
        for (const [who, picks] of rows) out.push(`${day} ${who}: ${picks.map((p) => `${p.candidate.id}×${p.weight}${p.reason ? `[${p.reason.kind}:${p.reason.text}]` : ""}`).join(" ")}`);
      }
      expect(out).toMatchSnapshot();
    });
  }

  it("asks for nothing, or from nothing", () => {
    expect(picksForToday(catalogue(10), "2026-12-18", "s", 0, null)).toEqual([]);
    expect(picksForToday([], "2026-12-18", "s", 9, null)).toEqual([]);
  });
});

describe("fotografia: the personal wheel's fill (planWheelFill)", () => {
  for (const size of SIZES) {
    it(`${size} recipes: guest and account, with entries already on the wheel`, () => {
      const cat = catalogue(size);
      const taste = tasteOf(cat);
      const onWheel = cat.filter((_, i) => i % 6 === 1).map((c) => c.id);
      const out: string[] = [];
      // 40 is more than the safe ones of the small catalogues: the ones to check come last.
      for (const count of [8, 12, 40]) {
        for (const [who, t] of [
          ["guest", null],
          ["account", taste],
        ] as const) {
          for (const [label, wheel] of [
            ["empty", []],
            ["half", onWheel],
          ] as const) {
            const picks = planWheelFill(cat, count, `wheel-${size}-${count}`, { onWheel: wheel, taste: t, meal: DINNER });
            out.push(`${who} ${count} ${label}: ${picks.map((p) => `${p.candidate.id}${p.toCheck ? "?" : ""}${p.reason ? `[${p.reason}]` : ""}`).join(" ")}`);
          }
        }
      }
      expect(out).toMatchSnapshot();
    });
  }
});

describe("fotografia: at lunch (the time of a working-day lunch, §5.4)", () => {
  // Thursday 17/12/2026 at 12:30 in Rome, and Saturday 19/12/2026 at 12:30: both lunch, only the
  // first on a working day, where quick recipes go up and long ones down.
  for (const [label, at] of [
    ["thursday", new Date("2026-12-17T11:30:00Z")],
    ["saturday", new Date("2026-12-19T11:30:00Z")],
  ] as const) {
    it(`36 recipes, ${label}: Sorprendimi and the wheel`, () => {
      const cat = catalogue(36);
      const meal = nextMainMeal(at);
      const out = surprisePages(cat, 36, meal, 5);
      for (const [who, t] of [
        ["guest", null],
        ["account", tasteOf(cat)],
      ] as const) {
        const picks = planWheelFill(cat, 12, "wheel-lunch", { taste: t, meal });
        out.push(`wheel ${who}: ${picks.map((p) => `${p.candidate.id}${p.toCheck ? "?" : ""}${p.reason ? `[${p.reason}]` : ""}`).join(" ")}`);
      }
      expect(out).toMatchSnapshot();
    });
  }
});

describe("fotografia: the untried quota (§7, decision 8)", () => {
  // An account that cooked almost everything: the history of the other blocks, plus every recipe
  // but one in six cooked long ago (only in the whole history, `tried`). Without the quota most
  // pages would hold none of the few untried; each row says how many it holds.
  for (const size of [36, 80] as const) {
    it(`${size} recipes: Sorprendimi, the home and the wheel of a veteran`, () => {
      const cat = catalogue(size);
      const h = history(cat);
      const taste = tasteProfile(h.cooked, h.favorites, NOW, { tried: cat.filter((_, i) => i % 6 !== 1).map((c) => c.id) });
      const untried = (c: Synthetic) => neverCooked(taste, c.id);
      const count = (list: readonly Synthetic[]) => `untried=${list.filter(untried).length}`;
      const out: string[] = [];
      const { fresh, queued } = splitQueued(readyOnly(cat), (c) => justCooked(taste, c.id));
      const weightOf = (c: Synthetic) => surpriseWeightAt(c, taste, DINNER);
      let exclude: string[] = [];
      let onScreen: string[] = [];
      for (let draw = 1; draw <= 8; draw++) {
        const res = pickSurprise(fresh, `veteran-${size}:${draw}`, { exclude, onScreen }, 3, weightOf, queued, untried);
        const ids = res.picked.map((c) => c.id);
        out.push(`surprise #${draw}: ${ids.join(" ")} | new=${res.newRound} | ${count(res.picked)}`);
        exclude = res.newRound ? ids : [...exclude, ...ids];
        onScreen = ids;
      }
      for (const day of ["2026-12-18", "2027-03-20", "2026-07-15"]) {
        const picks = picksForToday(cat, day, `today:${day}:veteran`, 9, taste).map((p) => p.candidate);
        out.push(`home ${day}: ${picks.map((c) => c.id).join(" ")} | ${count(picks)}`);
      }
      for (const n of [8, 12]) {
        const picks = planWheelFill(cat, n, `wheel-veteran-${size}-${n}`, { taste, meal: DINNER });
        out.push(`wheel ${n}: ${picks.map((p) => `${p.candidate.id}${p.toCheck ? "?" : ""}`).join(" ")} | ${count(picks.filter((p) => !p.toCheck).map((p) => p.candidate))}`);
      }
      expect(out).toMatchSnapshot();
    });
  }
});

/** A second person's history, different from the first: for a table of two (§6). */
function otherHistory(cat: readonly Synthetic[]): TasteProfile {
  const cooked: CookedEntry[] = [];
  const favorites: string[] = [];
  cat.forEach((c, i) => {
    const feedback: CookFeedback | null = i % 5 === 1 ? "again" : i % 9 === 2 ? "meh" : i % 17 === 3 ? "never" : null;
    if (feedback) cooked.push({ recipeId: c.id, category: c.category, feedback, cookedAt: daysAgo(5 + (i % 20)) });
    if (i % 7 === 4) favorites.push(c.id);
    if (i % 10 === 6) cooked.push({ recipeId: c.id, category: c.category, feedback: null, cookedAt: daysAgo(i % 3) });
  });
  return tasteProfile(cooked, favorites, NOW);
}

describe("fotografia: the rooms' suggestions (planRoomSuggestions)", () => {
  for (const size of SIZES) {
    it(`${size} recipes: nobody's taste, one person's, two people's`, () => {
      const cat = catalogue(size);
      const tables = [
        ["nobody", []],
        ["one", [tasteOf(cat)]],
        ["two", [tasteOf(cat), otherHistory(cat)]],
      ] as const;
      const out: string[] = [];
      for (const day of ["2026-12-18", "2026-07-15"]) {
        for (const [who, table] of tables) {
          // Like routes/rooms.ts: the room's seed, the day in Rome, who turned on «Usa i miei gusti».
          const plan = planRoomSuggestions(cat, `room:room-${size}:settings`, { day, table });
          out.push(`${day} ${who}: ${plan.picks.map((p) => `${p.candidate.id}${p.toCheck ? "?" : ""}×${Math.round(p.weight * 1000) / 1000}`).join(" ")} | hidden=${plan.incompatibleCount}`);
        }
      }
      expect(out).toMatchSnapshot();
    });
  }
});
