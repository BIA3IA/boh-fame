import { drawOrder, hash, rng, takeEndless, type ProposalHistory, type RoundResult, type SurpriseCandidate } from "./draw.ts";

/**
 * Sorprendimi: `count` candidates drawn with `weightOf` (1 for everybody when omitted: the
 * guests' uniform draw), never forever out of ideas. Variety by category comes after the
 * constraints: it only reorders compatible candidates, it never brings in one that failed a
 * filter or the budget. Candidates with weight 0 («non rifarei») are left out entirely.
 */
export function pickSurprise<T extends SurpriseCandidate>(
  candidates: readonly T[],
  seed: string,
  history: ProposalHistory,
  count: number,
  weightOf: (c: T) => number = () => 1,
): RoundResult<T> {
  const pool = candidates.filter((c) => weightOf(c) > 0);
  const random = rng(hash(`${seed}:${[...history.exclude].sort().join(",")}:${[...history.onScreen].sort().join(",")}`));
  return takeEndless(pool, history, count, (items, n, before) => drawOrder(items, n, random, weightOf, before));
}
