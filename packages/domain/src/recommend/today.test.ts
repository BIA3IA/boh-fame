import type { Occasion, RecipeStatus } from "@boh/contracts";
import { describe, expect, it } from "vitest";
import { easterSunday, occasionsOn, recipeSeason, seasonOf, TODAY_WEIGHTS } from "./factors.ts";
import { picksForToday, scoreForToday, type RecommendCandidate } from "./today.ts";
import { SURPRISE_WEIGHTS, tasteProfile, type CookedEntry } from "./taste.ts";

const SUMMER = [6, 7, 8, 9];
const ZUCCA = [9, 10, 11, 12, 1];

function cand(id: string, o: { category?: string | null; occasions?: Occasion[]; produce?: number[][]; status?: RecipeStatus } = {}): RecommendCandidate {
  return { id, category: o.category === undefined ? "primi" : o.category, categories: [], totalMinutes: null, occasions: o.occasions ?? [], produce: (o.produce ?? []).map((months) => ({ months })), status: o.status ?? "ready" };
}

const names = (picks: Array<{ candidate: { id: string } }>) => picks.map((p) => p.candidate.id);

describe("easterSunday", () => {
  it("matches the Gregorian computus for known years", () => {
    expect(easterSunday(2024)).toEqual({ month: 3, day: 31 });
    expect(easterSunday(2025)).toEqual({ month: 4, day: 20 });
    expect(easterSunday(2026)).toEqual({ month: 4, day: 5 });
    expect(easterSunday(2027)).toEqual({ month: 3, day: 28 });
    expect(easterSunday(2038)).toEqual({ month: 4, day: 25 });
    expect(easterSunday(2285)).toEqual({ month: 3, day: 22 });
  });
});

describe("occasionsOn", () => {
  const on = (day: string) => occasionsOn(day).map((o) => o.occasion);

  it("Natale from 1 December to Epiphany, Capodanno from 26 December to 1 January, the narrower first", () => {
    expect(on("2026-11-30")).toEqual([]);
    expect(on("2026-12-01")).toEqual(["natale"]);
    expect(on("2026-12-25")).toEqual(["natale"]);
    expect(on("2026-12-26")).toEqual(["capodanno", "natale"]);
    expect(on("2027-01-01")).toEqual(["capodanno", "natale"]);
    expect(on("2027-01-02")).toEqual(["natale"]);
    expect(on("2027-01-06")).toEqual(["natale"]);
    expect(on("2027-01-07")).toEqual([]);
  });

  it("Pasqua from two weeks before Easter Sunday to Easter Monday", () => {
    // Easter 2026: 5 April.
    expect(on("2026-03-21")).toEqual([]);
    expect(on("2026-03-22")).toEqual(["pasqua"]);
    expect(on("2026-04-06")).toEqual(["pasqua", "picnic"]);
    expect(on("2026-04-07")).toEqual(["picnic"]);
    // Easter 2027: 28 March, before the picnic months.
    expect(on("2027-03-29")).toEqual(["pasqua"]);
    expect(on("2027-03-30")).toEqual([]);
  });

  it("Halloween, San Valentino and the picnic months", () => {
    expect(on("2026-10-19")).toEqual([]);
    expect(on("2026-10-20")).toEqual(["halloween"]);
    expect(on("2026-10-31")).toEqual(["halloween"]);
    expect(on("2026-11-01")).toEqual([]);
    expect(on("2027-02-06")).toEqual([]);
    expect(on("2027-02-07")).toEqual(["san_valentino"]);
    expect(on("2027-02-14")).toEqual(["san_valentino"]);
    expect(on("2027-02-15")).toEqual([]);
    expect(on("2027-03-31")).toEqual([]);
    expect(on("2026-09-30")).toEqual(["picnic"]);
    expect(on("2026-10-01")).toEqual([]);
  });

  it("refuses a malformed day", () => {
    expect(() => occasionsOn("18/12/2026")).toThrow();
  });
});

describe("season", () => {
  it("is in, near (the month before or after) or clearly out, across the new year", () => {
    expect(seasonOf(SUMMER, 7)).toBe("in");
    expect(seasonOf(SUMMER, 10)).toBe("near");
    expect(seasonOf(SUMMER, 5)).toBe("near");
    expect(seasonOf(SUMMER, 12)).toBe("out");
    expect(seasonOf(ZUCCA, 1)).toBe("in");
    expect(seasonOf(ZUCCA, 2)).toBe("near");
    expect(seasonOf(ZUCCA, 3)).toBe("out");
    expect(seasonOf([11, 12, 1], 12)).toBe("in");
    expect(seasonOf([12], 1)).toBe("near");
  });

  it("one produce clearly out of season puts the whole recipe out; unknown stays unknown", () => {
    expect(recipeSeason([], 12)).toBe("unknown");
    expect(recipeSeason([{ months: [] }], 12)).toBe("unknown");
    expect(recipeSeason([{ months: ZUCCA }], 12)).toBe("in");
    expect(recipeSeason([{ months: ZUCCA }, { months: SUMMER }], 12)).toBe("out");
    expect(recipeSeason([{ months: SUMMER }], 10)).toBe("unknown");
  });
});

describe("scoreForToday", () => {
  const DAY = "2026-12-18";

  it("is neutral without data: weight 1, no reason, never zero", () => {
    expect(scoreForToday(cand("a"), DAY, null)).toMatchObject({ weight: 1, reason: null });
  });

  it("raises a feast near and produce in season, lowers produce clearly out of season", () => {
    expect(scoreForToday(cand("xmas", { occasions: ["natale"] }), DAY, null)).toMatchObject({ weight: TODAY_WEIGHTS.feast, reason: { kind: "occasion", text: "Per Natale" } });
    expect(scoreForToday(cand("zucca", { produce: [ZUCCA] }), DAY, null)).toMatchObject({ weight: TODAY_WEIGHTS.inSeason, reason: { kind: "season", text: "Di stagione" } });
    expect(scoreForToday(cand("zucchine", { produce: [[5, 6, 7, 8, 9]] }), DAY, null)).toMatchObject({ weight: TODAY_WEIGHTS.outOfSeason, reason: null });
    // An occasion not near counts for nothing.
    expect(scoreForToday(cand("pic", { occasions: ["picnic", "halloween"] }), DAY, null)).toMatchObject({ weight: 1, reason: null });
  });

  it("several occasions near count once, the most specific speaks", () => {
    const s = scoreForToday(cand("feste", { occasions: ["natale", "capodanno"] }), "2026-12-30", null);
    expect(s.weight).toBe(TODAY_WEIGHTS.feast);
    expect(s.reason?.text).toBe("Per Capodanno");
  });

  it("multiplies the taste weights; the strongest factor gives the reason", () => {
    const now = new Date("2026-12-18T19:00:00Z");
    const cooked: CookedEntry[] = [
      { recipeId: "liked", category: "dolci", feedback: "again", cookedAt: new Date("2026-11-01T12:00:00Z") },
      { recipeId: "no", category: "dolci", feedback: "never", cookedAt: new Date("2026-11-01T12:00:00Z") },
    ];
    const taste = tasteProfile(cooked, ["fav"], now);
    const liked = scoreForToday(cand("liked", { produce: [ZUCCA] }), DAY, taste);
    expect(liked.weight).toBeCloseTo(SURPRISE_WEIGHTS.again * TODAY_WEIGHTS.inSeason);
    expect(liked.reason).toEqual({ kind: "taste", text: "Ti era piaciuta" });
    const favXmas = scoreForToday(cand("fav", { occasions: ["natale"] }), DAY, taste);
    expect(favXmas.weight).toBeCloseTo(SURPRISE_WEIGHTS.favorite * TODAY_WEIGHTS.feast);
    expect(favXmas.reason?.text).toBe("Per Natale");
    const favSeason = scoreForToday(cand("fav", { produce: [ZUCCA] }), DAY, taste);
    expect(favSeason.reason?.text).toBe("Tra i tuoi preferiti");
    expect(scoreForToday(cand("no", { occasions: ["natale"] }), DAY, taste).weight).toBe(0);
  });

  it("variety speaks only when nothing else does", () => {
    const now = new Date("2026-12-18T19:00:00Z");
    const taste = tasteProfile([{ recipeId: "x", category: "primi", feedback: null, cookedAt: new Date("2026-12-17T12:00:00Z") }], [], now);
    expect(scoreForToday(cand("d", { category: "dolci" }), DAY, taste).reason?.text).toBe("Qualcosa di diverso da ieri");
    expect(scoreForToday(cand("d", { category: "dolci", produce: [ZUCCA] }), DAY, taste).reason?.text).toBe("Di stagione");
    // Same category as yesterday: held back.
    expect(scoreForToday(cand("p", { category: "primi" }), DAY, taste).weight).toBeCloseTo(SURPRISE_WEIGHTS.sameCategoryAsRecent);
  });
});

describe("picksForToday", () => {
  const CATS = ["primi", "secondi", "dolci", "contorni", "antipasti", "piatti_unici"];
  const catalog = Array.from({ length: 40 }, (_, i) => cand(`r${String(i).padStart(2, "0")}`, { category: CATS[i % CATS.length]! }));

  it("is the same all day and for any input order, and changes with the day", () => {
    const a = picksForToday(catalog, "2026-12-18", "today:2026-12-18", 9, null);
    const b = picksForToday([...catalog].reverse(), "2026-12-18", "today:2026-12-18", 9, null);
    expect(names(a)).toEqual(names(b));
    expect(new Set(names(a)).size).toBe(9);
    expect(names(picksForToday(catalog, "2026-12-19", "today:2026-12-19", 9, null))).not.toEqual(names(a));
  });

  it("an account's seed gives its own picks", () => {
    const guest = picksForToday(catalog, "2026-12-18", "today:2026-12-18", 9, null);
    const mine = picksForToday(catalog, "2026-12-18", "today:2026-12-18:someone", 9, null);
    expect(names(mine)).not.toEqual(names(guest));
  });

  it("puts different categories first among the picks", () => {
    const picks = picksForToday(catalog, "2026-12-18", "today:2026-12-18", 6, null);
    expect(new Set(picks.map((p) => p.candidate.category)).size).toBe(6);
  });

  it("brings feasts near to the top far more often than chance, and holds the out of season back", () => {
    const pool = [
      ...Array.from({ length: 3 }, (_, i) => cand(`xmas${i}`, { category: CATS[i]!, occasions: ["natale"] })),
      ...Array.from({ length: 3 }, (_, i) => cand(`summer${i}`, { category: CATS[i]!, produce: [SUMMER] })),
      ...Array.from({ length: 30 }, (_, i) => cand(`plain${i}`, { category: CATS[i % CATS.length]! })),
    ];
    const days = 300;
    let firstIsXmas = 0;
    const shown = { xmas: 0, summer: 0, plain: 0 };
    for (let d = 0; d < days; d++) {
      const picks = picksForToday(pool, "2026-12-18", `today:${d}`, 9, null);
      if (picks[0]!.candidate.id.startsWith("xmas")) firstIsXmas++;
      for (const p of picks) shown[p.candidate.id.replace(/\d+$/, "") as keyof typeof shown]++;
    }
    // Chance would be 3 / 36 ≈ 8%; with the squared weights about 45%.
    expect(firstIsXmas / days).toBeGreaterThan(0.3);
    // Per recipe: Christmas ones come out more than the plain ones, the out of season ones less.
    const per = { xmas: shown.xmas / 3, summer: shown.summer / 3, plain: shown.plain / 30 };
    expect(per.xmas).toBeGreaterThan(per.plain * 1.5);
    expect(per.summer).toBeLessThan(per.plain * 0.7);
  });

  it("no hard cut: recipes without a signal still come out when many are in season", () => {
    const pool = [
      ...Array.from({ length: 20 }, (_, i) => cand(`zucca${i}`, { category: CATS[i % CATS.length]!, produce: [ZUCCA] })),
      ...Array.from({ length: 60 }, (_, i) => cand(`plain${i}`, { category: CATS[i % CATS.length]! })),
    ];
    let plain = 0;
    let total = 0;
    for (let d = 1; d <= 31; d++) {
      const day = `2026-12-${String(d).padStart(2, "0")}`;
      for (const p of picksForToday(pool, day, `today:${day}`, 9, null)) {
        total++;
        if (p.candidate.id.startsWith("plain")) plain++;
      }
    }
    // The 60 plain ones are three quarters of the catalogue: they must be a good part of the
    // picks, though less than their share.
    expect(plain / total).toBeGreaterThan(0.4);
    expect(plain / total).toBeLessThan(0.75);
  });

  it("does not always lead with the same recipe", () => {
    const pool = Array.from({ length: 12 }, (_, i) => cand(`x${i}`, { category: CATS[i % CATS.length]!, occasions: ["natale"] }));
    const firsts = new Set<string>();
    for (let d = 1; d <= 20; d++) {
      const day = `2026-12-${String(d).padStart(2, "0")}`;
      firsts.add(picksForToday(pool, day, `today:${day}`, 3, null)[0]!.candidate.id);
    }
    expect(firsts.size).toBeGreaterThan(3);
  });

  it("never proposes «non rifarei»", () => {
    const now = new Date("2026-12-18T19:00:00Z");
    const taste = tasteProfile([{ recipeId: "r00", category: "primi", feedback: "never", cookedAt: new Date("2026-10-01T12:00:00Z") }], [], now);
    for (let d = 1; d <= 10; d++) {
      const day = `2026-12-${String(d).padStart(2, "0")}`;
      expect(names(picksForToday(catalog, day, `today:${day}:me`, 12, taste))).not.toContain("r00");
    }
  });

  it("works with a small or empty catalogue", () => {
    expect(picksForToday([], "2026-12-18", "s", 9, null)).toEqual([]);
    expect(picksForToday(catalog.slice(0, 2), "2026-12-18", "s", 9, null)).toHaveLength(2);
    expect(picksForToday(catalog, "2026-12-18", "s", 0, null)).toEqual([]);
  });
});
