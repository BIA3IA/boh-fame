import type { MatchMethod } from "./matcher.ts";

/**
 * What the re-reading job does with one saved line when the catalogue improves
 * (docs/algoritmi/alimenti.md §6.8, decision 10). Pure: the caller reads the line
 * and runs the matcher; this only decides.
 *
 * - A line a person confirmed is never touched.
 * - A line with no ingredient that now has one sure match (alias or declared
 *   variety, no question) gets it, on its own.
 * - A line that already has an ingredient never moves to another one by itself: if
 *   the matcher would now give anything else (another ingredient, a question, nothing),
 *   it is marked «da rivedere» for whoever owns the recipe, with what the matcher
 *   would propose. When the matcher agrees again, the mark goes.
 */

export interface StoredLine {
  status: "confirmed" | "inferred" | "unresolved";
  /** Something is stored in `ingredient_id`, even if it reads as nothing now. */
  hasIngredient: boolean;
  /** The stored ingredient as it reads for the recipe (a merged one as its target); null when it reads as nothing. */
  ingredientId: string | null;
  /** The pending «da rivedere» proposals, null when the line is not marked. */
  reviewCandidateIds: readonly string[] | null;
}

/** The matcher's answer for the line today, as `resolve.ts` gives it. */
export interface RereadResult {
  status: "inferred" | "unresolved";
  /** Set only with `inferred`: the one sure ingredient. */
  ingredientId: string | null;
  method: MatchMethod | null;
  /** What it would ask about, the proposal first. */
  candidateIds: readonly string[];
}

export type RelinkAction =
  | { kind: "keep" }
  | { kind: "link"; ingredientId: string; method: MatchMethod }
  | { kind: "review"; candidateIds: string[] }
  | { kind: "clear" };

/** At most this many proposals on a marked line, like the approximate search (§6.4). */
export const REVIEW_CANDIDATES_MAX = 3;

const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((v, i) => v === b[i]);

export function relinkLine(stored: StoredLine, now: RereadResult): RelinkAction {
  if (stored.status === "confirmed") return { kind: "keep" };

  if (!stored.hasIngredient) {
    if (now.status === "inferred" && now.ingredientId && now.method) return { kind: "link", ingredientId: now.ingredientId, method: now.method };
    return stored.reviewCandidateIds ? { kind: "clear" } : { kind: "keep" };
  }

  if (stored.ingredientId !== null && now.status === "inferred" && now.ingredientId === stored.ingredientId) {
    return stored.reviewCandidateIds ? { kind: "clear" } : { kind: "keep" };
  }
  const proposals = [...new Set([...(now.status === "inferred" && now.ingredientId ? [now.ingredientId] : []), ...now.candidateIds])]
    .filter((id) => id !== stored.ingredientId)
    .slice(0, REVIEW_CANDIDATES_MAX);
  if (stored.reviewCandidateIds && sameList(stored.reviewCandidateIds, proposals)) return { kind: "keep" };
  return { kind: "review", candidateIds: proposals };
}
