import type { CompatibilityStatus } from "../rooms/constraints.ts";
import type { SurpriseCandidate } from "./draw.ts";
import { tasteReason } from "./explain.ts";
import { gate, splitQueued, type Readiness } from "./gate.ts";
import { pickSurprise } from "./surprise.ts";
import { justCooked, surpriseWeight, type TasteProfile } from "./taste.ts";

/**
 * «Riempila con qualcosa che potrebbe piacermi» for the personal wheel. Not a scoring of its
 * own: it is Sorprendimi's recommender (docs/decisions.md «Sorprendimi personale e senza fine»,
 * «Boh, sceglie la ruota») on the person's whole visible catalogue:
 * 1. the shared hard filters, only ready recipes and then allergies and foods not eaten, and the
 *    queue (`gate`);
 * 2. the taste profile's weighted, seeded draw with variety by category (`pickSurprise` with
 *    `surpriseWeight`: «non rifarei» never, liked and favourites more often);
 * 3. what was just cooked (the profile's «recently»: today and the two days before) is queued:
 *    it only takes the places the other safe ones leave empty (docs/algoritmi/consigli.md §5.1,
 *    decision 3);
 * 4. recipes to check against the allergies come only after every safe one, queued included,
 *    marked; among them too, the just cooked come last.
 */
export interface WheelFillCandidate extends SurpriseCandidate, Readiness {
  /** Against the person's allergies and foods not eaten; null without a profile. */
  dietary: CompatibilityStatus | null;
}

export interface WheelFillPick<T> {
  candidate: T;
  /** Sorprendimi's reason («Ti era piaciuta», «Tra i tuoi preferiti»…), null when none. */
  reason: string | null;
  /** To check against the allergies: never a safe proposal. */
  toCheck: boolean;
}

export function planWheelFill<T extends WheelFillCandidate>(
  candidates: readonly T[],
  count: number,
  seed: string,
  options: { onWheel?: readonly string[]; taste?: TasteProfile | null } = {},
): Array<WheelFillPick<T>> {
  const taste = options.taste ?? null;
  const onWheel = new Set(options.onWheel ?? []);
  const isQueued = (c: T) => taste !== null && justCooked(taste, c.id);
  const groups = gate(
    candidates.filter((c) => !onWheel.has(c.id)),
    (c) => c.dietary,
    isQueued,
  );
  const toCheck = splitQueued(groups.toCheck, isQueued);
  const weightOf = taste ? (c: T) => surpriseWeight(c, taste) : undefined;
  const history = { exclude: [], onScreen: [] };
  const safe = pickSurprise(groups.propose, seed, history, count, weightOf, groups.queued).picked;
  const checked = safe.length < count ? pickSurprise(toCheck.fresh, seed, history, count - safe.length, weightOf, toCheck.queued).picked : [];
  const reason = (c: T) => (taste ? (tasteReason(c, taste)?.text ?? null) : null);
  return [...safe.map((c) => ({ candidate: c, reason: reason(c), toCheck: false })), ...checked.map((c) => ({ candidate: c, reason: reason(c), toCheck: true }))];
}
