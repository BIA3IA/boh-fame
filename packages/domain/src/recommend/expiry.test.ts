import { describe, expect, it } from "vitest";
import { bestExpiry, expiryFactor, expiryIndex, expiryPhrase, expirySignalOn, type PantryExpiry } from "./expiry.ts";
import { surpriseReason } from "./explain.ts";
import { surpriseWeightAt } from "./surprise.ts";
import { tasteProfile } from "./taste.ts";
import { picksForToday, scoreForToday, type RecommendCandidate } from "./today.ts";
import { planWheelFill } from "./wheel-fill.ts";

/** A Friday. */
const DAY = "2026-12-18";
const NOW = new Date("2026-12-18T12:00:00Z");
const meal = { meal: "cena", day: DAY } as const;
const lot = (ingredientId: string, expiresOn: string): PantryExpiry => ({ ingredientId, name: ingredientId, expiresOn });
const cand = (id: string, uses: string[], over: Partial<RecommendCandidate> = {}): RecommendCandidate => ({
  id,
  category: null,
  categories: [],
  totalMinutes: null,
  occasions: [],
  produce: [],
  status: "ready",
  requiredIngredientIds: uses,
  ...over,
});
const cooked = (recipeId: string, daysAgo: number, feedback: "again" | "never" | null = null) => ({ recipeId, category: null, feedback, cookedAt: new Date(NOW.getTime() - daysAgo * 86_400_000) });

describe("food to use soon (consigli §5.5)", () => {
  it("counts from the day of the meal up to three days on, never past the date", () => {
    expect(["2026-12-17", "2026-12-18", "2026-12-19", "2026-12-20", "2026-12-21", "2026-12-22"].map((d) => expirySignalOn(DAY, d).signal)).toEqual([0, 1, 1, 0.6, 0.6, 0]);
    expect(expiryIndex([lot("spinaci", "2026-12-17")], DAY).size).toBe(0);
  });

  it("speaks of the closest date, of the same food and of the recipe, then by name", () => {
    const index = expiryIndex([lot("panna", "2026-12-21"), lot("panna", "2026-12-20"), lot("uova", "2026-12-20")], DAY);
    expect(index.get("panna")!.expiresOn).toBe("2026-12-20");
    expect(bestExpiry(cand("a", ["uova", "panna"]), index)!.name).toBe("panna");
    expect(bestExpiry(cand("a", ["riso"]), index)).toBeNull();
    expect(bestExpiry(cand("a", ["panna"]), undefined)).toBeNull();
  });

  it("is a factor of at most 1.8, neutral without anything to use", () => {
    expect(expiryFactor(null)).toBe(1);
    const index = expiryIndex([lot("spinaci", "2026-12-19"), lot("uova", "2026-12-21")], DAY);
    expect(expiryFactor(index.get("spinaci")!)).toBeCloseTo(1.8);
    expect(expiryFactor(index.get("uova")!)).toBeCloseTo(1.48);
  });

  it("says until when, from today, with the day of the month from a week on", () => {
    const say = (expiresOn: string) => expiryPhrase({ name: "spinaci", expiresOn }, DAY);
    expect(say("2026-12-18")).toBe("Usa spinaci, da finire oggi");
    expect(say("2026-12-19")).toBe("Usa spinaci, da finire entro domani");
    expect(say("2026-12-21")).toBe("Usa spinaci, da finire entro lunedì");
    expect(say("2026-12-25")).toBe("Usa spinaci, da finire entro venerdì 25");
  });
});

describe("the same signal on every page", () => {
  const soon = expiryIndex([lot("spinaci", "2026-12-19")], DAY);
  const text = "Usa spinaci, da finire entro domani";

  it("home: weighs and speaks before any other reason", () => {
    const c = cand("torta", ["spinaci"], { occasions: ["natale"] });
    const without = scoreForToday(c, DAY, null);
    const withSoon = scoreForToday(c, DAY, null, soon);
    expect(withSoon.weight).toBeCloseTo(without.weight * 1.8);
    expect(without.reason!.kind).toBe("occasion");
    expect(withSoon.reason).toEqual({ kind: "expiry", text });
  });

  it("Sorprendimi and the wheel: the same factor and the same sentence", () => {
    const c = cand("torta", ["spinaci"]);
    expect(surpriseWeightAt(c, null, meal, soon)).toBeCloseTo(surpriseWeightAt(c, null, meal) * 1.8);
    expect(surpriseReason(c, null, meal, soon)).toEqual({ kind: "expiry", text, tone: "good" });
    const [pick] = planWheelFill([{ ...c, dietary: null }], 1, "s", { meal, soon });
    expect(pick).toMatchObject({ reason: text, onlyToday: true });
  });

  it("never brings back «non rifarei», an allergy or a recipe that is not ready", () => {
    const taste = tasteProfile([cooked("never", 30, "never")], [], NOW);
    const never = cand("never", ["spinaci"]);
    const draft = cand("draft", ["spinaci"], { status: "draft" });
    expect(surpriseWeightAt(never, taste, meal, soon)).toBe(0);
    expect(picksForToday([never, draft, cand("ok", [])], DAY, "s", 9, taste, soon).map((p) => p.candidate.id)).toEqual(["ok"]);
    const pool = [never, draft, cand("allergy", ["spinaci"]), cand("ok", [])].map((c) => ({ ...c, dietary: c.id === "allergy" ? ("incompatible" as const) : null }));
    expect(planWheelFill(pool, 9, "s", { meal, taste, soon }).map((p) => p.candidate.id)).toEqual(["ok"]);
  });

  it("what was just cooked stays behind the others even when it would use it up", () => {
    const taste = tasteProfile([cooked("ieri", 1)], [], NOW);
    for (let i = 0; i < 30; i++) expect(picksForToday([cand("ieri", ["spinaci"]), cand("altra", [])], DAY, `s${i}`, 2, taste, soon).map((p) => p.candidate.id)).toEqual(["altra", "ieri"]);
  });
});
