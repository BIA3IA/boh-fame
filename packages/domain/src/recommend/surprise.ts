import { drawOrder, fillInGroups, hash, rng, takeEndless, type ProposalHistory, type RoundResult, type SurpriseCandidate } from "./draw.ts";

/**
 * Sorprendimi: `count` candidates drawn with `weightOf` (1 for everybody when omitted: the
 * guests' uniform draw), never forever out of ideas. Variety by category comes after the
 * constraints: it only reorders compatible candidates, it never brings in one that failed a
 * filter or the budget. Candidates with weight 0 («non rifarei») are left out entirely.
 *
 * `queued` (what was just cooked, `gate`) is not part of the rounds: it only completes a page
 * when the round's pool, fresh and seen ones together, has fewer than `count` candidates
 * (docs/algoritmi/consigli.md §5.1, decision 3; appendix A.3 step 6). It never comes back at the
 * end of each round as "the last one left".
 */
export function pickSurprise<T extends SurpriseCandidate>(
  candidates: readonly T[],
  seed: string,
  history: ProposalHistory,
  count: number,
  weightOf: (c: T) => number = () => 1,
  queued: readonly T[] = [],
): RoundResult<T> {
  const pool = candidates.filter((c) => weightOf(c) > 0);
  const random = rng(hash(`${seed}:${[...history.exclude].sort().join(",")}:${[...history.onScreen].sort().join(",")}`));
  const order = (items: T[], n: number, before: readonly T[]) => drawOrder(items, n, random, weightOf, before);
  const round = takeEndless(pool, history, count, order);
  const later = pool.length < count ? queued.filter((c) => weightOf(c) > 0) : [];
  if (later.length === 0) return round;
  return { picked: fillInGroups(round.picked, [later], count, order), newRound: round.newRound, poolSize: pool.length + later.length };
}
