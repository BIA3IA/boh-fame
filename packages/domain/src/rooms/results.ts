/**
 * Group votes and results (spec §14.5, fixture F §25.6). Pure: the server is
 * the only authority that derives results; the browser only shows them.
 */

export type VoteValue = "yes" | "maybe" | "no";

/**
 * Non-overlapping outcome categories. A "no" is visible as soon as it is cast
 * (veto) even while other votes are missing; the missing count is separate.
 */
export type Outcome = "unanimous" | "compromise" | "shared_indecision" | "not_shared" | "pending";

/** Bumped whenever the classification or the tie-break changes (spec §14.4: frozen per round). */
export const RESULT_RULES_VERSION = "1";

/** Category order of the tie-break (spec §14.5): the first is the best. */
const OUTCOME_ORDER: Record<Outcome, number> = {
  unanimous: 0,
  compromise: 1,
  shared_indecision: 2,
  pending: 3,
  not_shared: 4,
};

export interface OutcomeCounts {
  outcome: Outcome;
  yes: number;
  maybe: number;
  no: number;
  /** Included members who have not voted on this candidate: never counted as yes. */
  missing: number;
  /** Only a complete agreement or compromise can be chosen (spec §14.5). */
  selectable: boolean;
}

/** Outcome of one candidate from the votes of the included members (null = not voted). */
export function outcomeOf(votes: ReadonlyArray<VoteValue | null>): OutcomeCounts {
  let yes = 0;
  let maybe = 0;
  let no = 0;
  let missing = 0;
  for (const v of votes) {
    if (v === "yes") yes++;
    else if (v === "maybe") maybe++;
    else if (v === "no") no++;
    else missing++;
  }
  let outcome: Outcome;
  if (no > 0) outcome = "not_shared";
  else if (missing > 0 || votes.length === 0) outcome = "pending";
  else if (yes === votes.length) outcome = "unanimous";
  else if (yes > 0) outcome = "compromise"; // everyone voted, no "no", at least one yes and one maybe
  else outcome = "shared_indecision"; // everyone voted maybe
  return { outcome, yes, maybe, no, missing, selectable: outcome === "unanimous" || outcome === "compromise" };
}

export interface ResultCandidate {
  id: string;
  /** Stable order of the round. */
  position: number;
  /** Comparable cost in cents (complete totals only), else null. */
  comparableCents: number | null;
  /** Known total time, else null. */
  totalMinutes: number | null;
}

export interface RoundVote {
  memberId: string;
  candidateId: string;
  value: VoteValue;
}

export interface CandidateResult extends OutcomeCounts {
  candidateId: string;
  /** 1 = best, following the tie-break of spec §14.5. */
  rank: number;
}

const nullLast = (a: number | null, b: number | null) => (a === b ? 0 : a === null ? 1 : b === null ? -1 : a - b);

/**
 * Results of a round: only the frozen members count, votes of anyone else are
 * ignored. Ordered by category → more yes → lower comparable cost → lower
 * known time → stable round order.
 */
export function deriveRoundResults(
  candidates: ReadonlyArray<ResultCandidate>,
  includedMemberIds: ReadonlyArray<string>,
  votes: ReadonlyArray<RoundVote>,
): CandidateResult[] {
  const included = new Set(includedMemberIds);
  const byCandidate = new Map<string, Map<string, VoteValue>>();
  for (const v of votes) {
    if (!included.has(v.memberId)) continue;
    let m = byCandidate.get(v.candidateId);
    if (!m) byCandidate.set(v.candidateId, (m = new Map()));
    m.set(v.memberId, v.value);
  }
  const rows = candidates.map((c) => {
    const m = byCandidate.get(c.id);
    const counts = outcomeOf(includedMemberIds.map((id) => m?.get(id) ?? null));
    return { c, counts };
  });
  rows.sort(
    (a, b) =>
      OUTCOME_ORDER[a.counts.outcome] - OUTCOME_ORDER[b.counts.outcome] ||
      b.counts.yes - a.counts.yes ||
      nullLast(a.c.comparableCents, b.c.comparableCents) ||
      nullLast(a.c.totalMinutes, b.c.totalMinutes) ||
      a.c.position - b.c.position,
  );
  return rows.map(({ c, counts }, i) => ({ candidateId: c.id, rank: i + 1, ...counts }));
}

/**
 * Who still has ballots to fill (spec §14.5): counts only, never what they voted.
 */
export function memberProgress(
  includedMemberIds: ReadonlyArray<string>,
  candidateIds: ReadonlyArray<string>,
  votes: ReadonlyArray<RoundVote>,
): Array<{ memberId: string; voted: number; total: number }> {
  const candidates = new Set(candidateIds);
  return includedMemberIds.map((memberId) => ({
    memberId,
    voted: new Set(votes.filter((v) => v.memberId === memberId && candidates.has(v.candidateId)).map((v) => v.candidateId)).size,
    total: candidateIds.length,
  }));
}

/** The "sorteggia" action of spec §14.5 works only on the selectable set. */
export function selectableIds(results: ReadonlyArray<CandidateResult>): string[] {
  return results.filter((r) => r.selectable).map((r) => r.candidateId);
}
