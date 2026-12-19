import type { CompatibilityStatus } from "../rooms/constraints.ts";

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
