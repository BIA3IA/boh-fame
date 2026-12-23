import type { Occasion, RecommendationReason } from "@boh/contracts";
import { seededDraw, untriedQuota } from "./draw.ts";
import { bestExpiry, expiryFactor, expiryPhrase, type ExpiryIndex, type UsesIngredients } from "./expiry.ts";
import { tasteReason, tasteStrength } from "./explain.ts";
import { readyOnly, type Readiness } from "./gate.ts";
import { mainMealAllDay, mealFactor, occasionsOn, parseDay, recipeSeason, TODAY_WEIGHTS, type MealCandidate } from "./factors.ts";
import { justCooked, neverCooked, surpriseWeight, type TasteProfile } from "./taste.ts";

/**
 * The home's picks of the day (docs/decisions.md «La ricetta di oggi»): a score from the time of
 * year (occasions near, produce in or out of season), the main meal all day (docs/algoritmi/
 * consigli.md §5.4, decision 5) and, for an account, the same taste weights as Sorprendimi; then a seeded weighted draw among the best, with variety by category. Pure and
 * deterministic: the caller passes the day in Rome and the seed.
 */

export interface RecommendCandidate extends Readiness, MealCandidate, UsesIngredients {
  id: string;
  /** Main category, for variety among the picks. */
  category: string | null;
  occasions: readonly Occasion[];
  /**
   * The season (months 1–12) of each required ingredient that has one. Ingredients without
   * seasonality data are left out: unknown stays neutral.
   */
  produce: ReadonlyArray<{ months: readonly number[] }>;
}

/**
 * The recipe of the day, the first pick, is drawn with the weights raised to this power: what
 * the time of year or your taste pushes leads more often (three Christmas recipes among
 * thirty-six lead almost one day in two, against one in twelve by chance), yet every recipe can
 * still come out. No hard cut to "the best N": that made the neutral recipes vanish for months
 * whenever enough of them were in season (PR review).
 */
export const TODAY_FIRST_POWER = 2;

export interface Scored<T> {
  candidate: T;
  /** 0 means never («non rifarei»). */
  weight: number;
  reason: RecommendationReason | null;
}

/**
 * The weight of a candidate today and its one reason: the factor that pushed it up the most
 * (a feast ×3, liked ×2.5, favourite ×1.8, in season or picnic ×1.5), then, for an account,
 * «Qualcosa di diverso da ieri». Null when nothing pushed it. `soon`, only with an account and a
 * pantry: the food to use up, whose reason always speaks first (docs/algoritmi/consigli.md §8).
 */
export function scoreForToday<T extends RecommendCandidate>(c: T, day: string, taste: TasteProfile | null, soon?: ExpiryIndex): Scored<T> {
  const { month } = parseDay(day);
  const taken = taste ? surpriseWeight(c, taste) : 1;
  if (taken === 0) return { candidate: c, weight: 0, reason: null };

  const reasons: Array<{ strength: number; reason: RecommendationReason }> = [];
  const expiry = bestExpiry(c, soon);
  let weight = taken * expiryFactor(expiry);

  const feast = occasionsOn(day).find((o) => c.occasions.includes(o.occasion));
  if (feast) {
    weight *= feast.weight;
    reasons.push({ strength: feast.weight, reason: { kind: "occasion", text: feast.reason } });
  }

  const season = recipeSeason(c.produce, month);
  if (season === "in") {
    weight *= TODAY_WEIGHTS.inSeason;
    reasons.push({ strength: TODAY_WEIGHTS.inSeason, reason: { kind: "season", text: "Di stagione" } });
  } else if (season === "out") weight *= TODAY_WEIGHTS.outOfSeason;

  // The main meal, all day, without the clock and without the time (decision 5): it never goes
  // above 1 (lunch or dinner at most ×1), so it only holds back and never speaks.
  weight *= mealFactor(c, mainMealAllDay(day)).value;

  if (taste) {
    const personal = tasteReason(c, taste);
    if (personal) {
      // Variety ("diverso da ieri") holds the others back rather than pushing this one: it
      // only speaks when nothing else does (`tasteStrength`).
      reasons.push({ strength: tasteStrength(c, taste), reason: { kind: "taste", text: personal.text } });
    }
  }

  if (expiry) return { candidate: c, weight, reason: { kind: "expiry", text: expiryPhrase(expiry, day) } };
  // The strongest factor speaks; on a tie the first pushed wins (occasion, season, taste).
  let best: { strength: number; reason: RecommendationReason } | null = null;
  for (const r of reasons) if (!best || r.strength > best.strength) best = r;
  return { candidate: c, weight, reason: best?.reason ?? null };
}

/**
 * `count` picks for `day`: only the ready candidates (docs/algoritmi/consigli.md §4, filter 2), every
 * one scored, then seeded weighted draws over all of them.
 * The first pick, the recipe of the day, uses the weights to the power TODAY_FIRST_POWER; the
 * others the plain weights, with one per category first (the first pick's included). The seed
 * is the day, plus the account for a personal ranking: the same page all day, until the data
 * changes.
 *
 * What the account just cooked is queued (docs/algoritmi/consigli.md §5.1, decision 3): it is
 * never the recipe of the day while another one can be, and it only takes the places the others
 * leave empty, after them. The draw keys every candidate as before: the queue only moves the
 * just cooked to the end, it does not change the others' keys.
 *
 * For an account, at least a third of the page (3 of 9) are recipes never cooked, as long as
 * there are some (docs/algoritmi/consigli.md §7, decision 8): the quota only chooses which of the
 * other picks are on the page, never the recipe of the day, which stays the first drawn with the
 * squared weights, untried or not (and counts for the quota when untried).
 */
export function picksForToday<T extends RecommendCandidate>(candidates: readonly T[], day: string, seed: string, count: number, taste: TasteProfile | null, soon?: ExpiryIndex): Array<Scored<T>> {
  if (count <= 0) return [];
  const scored = readyOnly(candidates)
    .map((c) => scoreForToday(c, day, taste, soon))
    .filter((s) => s.weight > 0);
  if (scored.length === 0) return [];
  const byId = new Map(scored.map((s) => [s.candidate.id, s]));
  const weightOf = (c: T) => byId.get(c.id)!.weight;
  const queued = (c: T) => (taste !== null && justCooked(taste, c.id) ? 1 : 0);
  const all = scored.map((s) => s.candidate);
  const [first] = seededDraw(all, 1, `${seed}:first`, (c) => weightOf(c) ** TODAY_FIRST_POWER, [], queued);
  const quota = taste ? { isUntried: (c: T) => neverCooked(taste, c.id), min: untriedQuota(count) } : undefined;
  const rest = seededDraw(
    all.filter((c) => c !== first),
    count - 1,
    seed,
    weightOf,
    [first!],
    queued,
    quota,
  );
  return [first!, ...rest].map((c) => byId.get(c.id)!);
}
