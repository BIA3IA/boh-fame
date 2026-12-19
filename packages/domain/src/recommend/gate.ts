import type { RecipeStatus } from "@boh/contracts";
import type { CompatibilityStatus } from "../rooms/constraints.ts";

/**
 * Filter 2 of docs/algoritmi/consigli.md §4: only ready recipes are proposed. Drafts, recipes to
 * review and archived ones are not ideas for tonight, the account's own included: they are not
 * candidates at all, so they are dropped before the other filters and counted nowhere (like a
 * recipe the viewer can't open, filter 1). Search and catalogue lists still show the owner's own
 * (they are search, not proposals); every surface that proposes goes through here: Sorprendimi and
 * «Altre idee» (routes/search.ts), the rooms' suggestions (routes/rooms.ts), the home
 * (`picksForToday`) and the wheel (`gate`, in `planWheelFill`).
 */
export interface Readiness {
  status: RecipeStatus;
}

export function isReady(item: Readiness): boolean {
  return item.status === "ready";
}

/** `items` without the ones that are not ready, keeping their order. */
export function readyOnly<T extends Readiness>(items: Iterable<T>): T[] {
  const out: T[] = [];
  for (const item of items) if (isReady(item)) out.push(item);
  return out;
}

/**
 * The one hard filter for allergies and foods not eaten, before anything is ranked or drawn
 * (spec §13.3 step 2; docs/decisions.md «Allergie e cibi che non mangi»). «Boh, scegli tu», the
 * rooms and the personal wheel all split their candidates here and only differ in what they do
 * with the ones to check:
 * - `incompatible` never comes out (callers count it, or name it in a refusal);
 * - `unverified` is kept apart: never a safe proposal, at most after the safe ones, marked;
 * - `compatible`, or no check at all (no profile, no room constraints), is proposed.
 */
export interface DietarySplit<T> {
  propose: T[];
  toCheck: T[];
  excluded: T[];
}

export function splitByDietary<T>(items: Iterable<T>, statusOf: (item: T) => CompatibilityStatus | null | undefined): DietarySplit<T> {
  const out: DietarySplit<T> = { propose: [], toCheck: [], excluded: [] };
  for (const item of items) {
    const status = statusOf(item);
    if (status === "incompatible") out.excluded.push(item);
    else if (status === "unverified") out.toCheck.push(item);
    else out.propose.push(item);
  }
  return out;
}

/**
 * The engine's groups (docs/algoritmi/consigli.md §3, appendix A.3), in the order they fill a
 * page: `propose`, then `queued`, then `toCheck`; a later group only takes the places the
 * earlier ones leave empty. `excluded` never comes out.
 * - `queued`: safe recipes that wait their turn. Today, what was just cooked (today, yesterday
 *   or the day before: decision 3); with the calendar (#29) also what is planned for the next
 *   two days.
 */
export interface Gate<T> extends DietarySplit<T> {
  queued: T[];
}

/** `items` split in two, keeping their order: what goes to the queue and the rest. */
export function splitQueued<T>(items: Iterable<T>, isQueued: (item: T) => boolean): { fresh: T[]; queued: T[] } {
  const out: { fresh: T[]; queued: T[] } = { fresh: [], queued: [] };
  for (const item of items) (isQueued(item) ? out.queued : out.fresh).push(item);
  return out;
}

/**
 * The hard filters, in the order of §4: only ready recipes (`readyOnly`), then allergies and foods
 * not eaten (`splitByDietary`); then the queue among the safe ones. A recipe to check
 * stays to check even when it was just cooked: it is never a safe proposal either way (the wheel
 * puts the just-cooked ones last among those to check, `planWheelFill`).
 */
export function gate<T extends Readiness>(items: Iterable<T>, statusOf: (item: T) => CompatibilityStatus | null | undefined, isQueued: (item: T) => boolean): Gate<T> {
  const { propose, toCheck, excluded } = splitByDietary(readyOnly(items), statusOf);
  const { fresh, queued } = splitQueued(propose, isQueued);
  return { propose: fresh, queued, toCheck, excluded };
}
