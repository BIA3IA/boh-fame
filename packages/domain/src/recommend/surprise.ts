import { drawOrder, hash, rng, takeEndless, untriedQuota, type ProposalHistory, type RoundResult, type SurpriseCandidate, type UntriedQuota } from "./draw.ts";
import { bestExpiry, expiryFactor, type ExpiryIndex, type UsesIngredients } from "./expiry.ts";
import { mealFactor, type MealCandidate, type MealContext } from "./factors.ts";
import { surpriseWeight, type TasteProfile } from "./taste.ts";

/**
 * Sorprendimi's and the wheel's weight (docs/algoritmi/consigli.md §5): an account's taste
 * (`surpriseWeight`; 1 for a guest) times the meal (§5.4: the next main meal, and the time on a
 * working-day lunch), for guests too, times the food of the pantry to use soon (§5.5; neutral
 * without `soon`). 0 («non rifarei») stays 0.
 */
export function surpriseWeightAt(c: SurpriseCandidate & MealCandidate & UsesIngredients, taste: TasteProfile | null, meal: MealContext, soon?: ExpiryIndex): number {
  const personal = taste ? surpriseWeight(c, taste) : 1;
  return personal === 0 ? 0 : personal * mealFactor(c, meal).value * expiryFactor(bestExpiry(c, soon));
}

/**
 * Sorprendimi: `count` candidates drawn with `weightOf` (1 for everybody when omitted: a
 * uniform draw; the routes pass `surpriseWeightAt`), never forever out of ideas. Variety by category comes after the
 * constraints: it only reorders compatible candidates, it never brings in one that failed a
 * filter or the budget. Candidates with weight 0 («non rifarei») are left out entirely.
 *
 * `queued` (what was just cooked, `gate`) is not part of the rounds: it only completes a page
 * when the round's pool, fresh and seen ones together, has fewer than `count` candidates
 * (docs/algoritmi/consigli.md §5.1, decision 3; appendix A.3 step 6). It never comes back at the
 * end of each round as "the last one left". When it does complete pages, it has rounds of its
 * own: two pages in a row are never identical if the queue has another recipe.
 *
 * `untried` (an account: `neverCooked`) turns on the quota of recipes never cooked
 * (docs/algoritmi/consigli.md §7, decision 8): at least one card in three, as long as the round
 * still has some. It works among the fresh ones of the round: it brings the untried earlier in
 * the round, never back into a round that already showed them, never from the queue.
 */
export function pickSurprise<T extends SurpriseCandidate>(
  candidates: readonly T[],
  seed: string,
  history: ProposalHistory,
  count: number,
  weightOf: (c: T) => number = () => 1,
  queued: readonly T[] = [],
  untried?: (c: T) => boolean,
): RoundResult<T> {
  const pool = candidates.filter((c) => weightOf(c) > 0);
  const random = rng(hash(`${seed}:${[...history.exclude].sort().join(",")}:${[...history.onScreen].sort().join(",")}`));
  const quota: UntriedQuota<T> | undefined = untried ? { isUntried: untried, min: untriedQuota(count) } : undefined;
  const order = (items: T[], n: number, before: readonly T[]) => drawOrder(items, n, random, weightOf, before, undefined, quota);
  const plain = (items: T[], n: number, before: readonly T[]) => drawOrder(items, n, random, weightOf, before);
  const round = takeEndless(pool, history, count, order);
  const later = pool.length < count ? queued.filter((c) => weightOf(c) > 0) : [];
  if (later.length === 0) return round;
  // The round's pool is all on the page; the queue fills the rest and goes round on its own,
  // with the same history, so the page still changes by at least one card whenever it can.
  const tail = takeEndless(later, history, count - round.picked.length, (items, n, before) => plain(items, n, [...round.picked, ...before]));
  return { picked: [...round.picked, ...tail.picked], newRound: round.newRound || tail.newRound, poolSize: pool.length + later.length };
}
