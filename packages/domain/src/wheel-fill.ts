import type { CompatibilityStatus } from "./rooms/constraints.ts";

/**
 * «Riempila con qualcosa che potrebbe piacermi»: recipes for the personal
 * wheel. Pure and deterministic for a given random source. Hard rules first
 * (never a recipe rated «non rifarei», one cooked in the last days or one that
 * contains something the person doesn't eat), then taste (rated «rifarei» and
 * favourites first), then variety (one per category before any repeats).
 */

export const WHEEL_FILL_RECENT_DAYS = 4;

export interface WheelFillCandidate {
  id: string;
  /** Main category, for variety; null counts as its own category. */
  category: string | null;
  favorite: boolean;
  /** The person's latest verdict on it, if they cooked it. */
  feedback: "again" | "meh" | "never" | null;
  /** Days since they last cooked it; null if never. */
  cookedDaysAgo: number | null;
  /** Against their allergies and foods they don't eat; null without a profile. */
  dietary: CompatibilityStatus | null;
}

export type WheelFillReason = "again" | "favorite" | null;

export interface WheelFillPick<T> {
  candidate: T;
  /** Why it is there: rated «rifarei», a favourite, or nothing in particular. */
  reason: WheelFillReason;
}

/** 0 = rated «rifarei» and favourite, 1 = one of the two, 2 = nothing known, 3 = «così così» or to check. */
function tier(c: WheelFillCandidate): number {
  if (c.feedback === "meh" || c.dietary === "unverified") return 3;
  const liked = (c.feedback === "again" ? 1 : 0) + (c.favorite ? 1 : 0);
  return liked === 2 ? 0 : liked === 1 ? 1 : 2;
}

export function excludedFromFill(c: WheelFillCandidate, recentDays = WHEEL_FILL_RECENT_DAYS): boolean {
  if (c.feedback === "never") return true;
  if (c.dietary === "incompatible") return true;
  return c.cookedDaysAgo !== null && c.cookedDaysAgo < recentDays;
}

export function planWheelFill<T extends WheelFillCandidate>(
  candidates: readonly T[],
  count: number,
  random: () => number,
  options: { exclude?: readonly string[]; recentDays?: number } = {},
): Array<WheelFillPick<T>> {
  const skip = new Set(options.exclude ?? []);
  const seen = new Set<string>();
  const pool: Array<{ c: T; tier: number; r: number }> = [];
  // Sorted first, so the result does not depend on the order the database returned.
  for (const c of [...candidates].sort((a, b) => a.id.localeCompare(b.id))) {
    if (seen.has(c.id) || skip.has(c.id) || excludedFromFill(c, options.recentDays)) continue;
    seen.add(c.id);
    pool.push({ c, tier: tier(c), r: random() });
  }
  pool.sort((a, b) => a.tier - b.tier || a.r - b.r);

  // «Così così» and «da controllare» come only after everything else.
  const picked = [...roundRobin(pool.filter((p) => p.tier < 3), count)];
  picked.push(...roundRobin(pool.filter((p) => p.tier === 3), count - picked.length));
  return picked.map(({ c }) => ({ candidate: c, reason: c.feedback === "again" ? "again" : c.favorite ? "favorite" : null }));
}

/**
 * Round-robin over categories: each pass takes the best remaining recipe of
 * every category not used yet in that pass, so taste wins inside a category and
 * the wheel never piles up five pasta dishes while there are others.
 */
function roundRobin<P extends { c: WheelFillCandidate }>(ordered: readonly P[], count: number): P[] {
  const picked: P[] = [];
  const left = [...ordered];
  while (picked.length < count && left.length > 0) {
    const used = new Set<string>();
    for (let i = 0; i < left.length && picked.length < count; ) {
      const key = left[i]!.c.category ?? "∅";
      if (used.has(key)) {
        i++;
        continue;
      }
      used.add(key);
      picked.push(left[i]!);
      left.splice(i, 1);
    }
  }
  return picked;
}
