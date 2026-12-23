import type { CompatibilityStatus } from "../rooms/constraints.ts";
import type { SurpriseCandidate } from "./draw.ts";
import type { ExpiryIndex, UsesIngredients } from "./expiry.ts";
import { surpriseReason } from "./explain.ts";
import type { MealCandidate, MealContext } from "./factors.ts";
import { gate, splitQueued, type Readiness } from "./gate.ts";
import { pickSurprise, surpriseWeightAt } from "./surprise.ts";
import { justCooked, neverCooked, type TasteProfile } from "./taste.ts";

/**
 * «Riempila con qualcosa che potrebbe piacermi» for the personal wheel. Not a scoring of its
 * own: it is Sorprendimi's recommender (docs/decisions.md «Sorprendimi personale e senza fine»,
 * «Boh, sceglie la ruota») on the person's whole visible catalogue:
 * 1. the shared hard filters, only ready recipes and then allergies and foods not eaten, and the
 *    queue (`gate`);
 * 2. the weighted, seeded draw with variety by category (`pickSurprise` with `surpriseWeightAt`):
 *    the taste profile («non rifarei» never, liked and favourites more often) and, for guests
 *    too, the meal (the next main meal from the clock, docs/algoritmi/consigli.md §5.4);
 * 3. what was just cooked (the profile's «recently»: today and the two days before) is queued:
 *    it only takes the places the other safe ones leave empty (docs/algoritmi/consigli.md §5.1,
 *    decision 3);
 * 4. recipes to check against the allergies come only after every safe one, queued included,
 *    marked; among them too, the just cooked come last;
 * 5. with an account, at least a third of what it adds (3 of 8, 4 of 12) are recipes never
 *    cooked, as long as the safe ones have some (docs/algoritmi/consigli.md §7, decision 8):
 *    never from the queue or the ones to check;
 * 6. with a pantry, what uses its food close to its date comes out more often (§5.5).
 */
export interface WheelFillCandidate extends SurpriseCandidate, Readiness, MealCandidate, UsesIngredients {
  /** Against the person's allergies and foods not eaten; null without a profile. */
  dietary: CompatibilityStatus | null;
}

export interface WheelFillPick<T> {
  candidate: T;
  /** Sorprendimi's reason («Ti era piaciuta», «Veloce per un pranzo in settimana»…), null when none. */
  reason: string | null;
  /** The reason is a date («da finire entro domani»): it is true only today. */
  onlyToday: boolean;
  /** To check against the allergies: never a safe proposal. */
  toCheck: boolean;
}

export function planWheelFill<T extends WheelFillCandidate>(
  candidates: readonly T[],
  count: number,
  seed: string,
  options: { onWheel?: readonly string[]; taste?: TasteProfile | null; meal: MealContext; soon?: ExpiryIndex },
): Array<WheelFillPick<T>> {
  const { meal, soon } = options;
  const taste = options.taste ?? null;
  const onWheel = new Set(options.onWheel ?? []);
  const isQueued = (c: T) => taste !== null && justCooked(taste, c.id);
  const groups = gate(
    candidates.filter((c) => !onWheel.has(c.id)),
    (c) => c.dietary,
    isQueued,
  );
  const toCheck = splitQueued(groups.toCheck, isQueued);
  const weightOf = (c: T) => surpriseWeightAt(c, taste, meal, soon);
  const history = { exclude: [], onScreen: [] };
  const untried = taste ? (c: T) => neverCooked(taste, c.id) : undefined;
  const safe = pickSurprise(groups.propose, seed, history, count, weightOf, groups.queued, untried).picked;
  const checked = safe.length < count ? pickSurprise(toCheck.fresh, seed, history, count - safe.length, weightOf, toCheck.queued).picked : [];
  const pick = (c: T, toCheck: boolean): WheelFillPick<T> => {
    const why = surpriseReason(c, taste, meal, soon);
    return { candidate: c, reason: why?.text ?? null, onlyToday: why?.kind === "expiry", toCheck };
  };
  return [...safe.map((c) => pick(c, false)), ...checked.map((c) => pick(c, true))];
}
