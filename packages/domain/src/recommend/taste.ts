import type { CookFeedback } from "@boh/contracts";
import { DEFAULT_TIME_ZONE, zonedDate } from "../cost/time.ts";

/**
 * What a signed-in person told us about their taste, for a personal Sorprendimi
 * (docs/decisions.md «Sorprendimi personale e senza fine»). Pure: the caller loads the
 * principal's own cooking records and favourites and passes `now`.
 */
export interface CookedEntry {
  /** Null when the recipe was deleted after cooking: it still says what was eaten. */
  recipeId: string | null;
  /** Main category of what was cooked, for variety. */
  category: string | null;
  feedback: CookFeedback | null;
  cookedAt: Date;
}

export interface TasteProfile {
  /** Latest feedback given per recipe. */
  feedback: Map<string, CookFeedback>;
  /** Calendar days since each recipe was last cooked (0 = today). */
  lastCooked: Map<string, number>;
  /** Categories cooked recently, with the most recent day (0 = today). */
  recentCategories: Map<string, number>;
  favorites: Set<string>;
  /**
   * Every recipe the person ever cooked, in all their history: the rest are «mai provate», for the
   * untried quota (docs/algoritmi/consigli.md §7, decision 8). The cooking records of the taste
   * (60 days, and older ones with a feedback) are not enough: a recipe cooked 90 days ago without a
   * feedback would look untried. The API passes them with `tried` (appendix A.5).
   */
  tried: Set<string>;
}

/**
 * Starting weights, multiplied together. Explained in docs/decisions.md: the liked and the
 * favourites come out more often, «così così» less, «non rifarei» never. What was just cooked
 * has no weight of its own: it is queued (`justCooked`, gate.ts; docs/algoritmi/consigli.md
 * §5.1, decision 3).
 */
export const SURPRISE_WEIGHTS = {
  again: 2.5,
  favorite: 1.8,
  meh: 0.6,
  /** Same category as something cooked today, yesterday or the day before. */
  sameCategoryAsRecent: 0.5,
} as const;

/** "Recently" is today and the two days before, in calendar days. */
export const SURPRISE_RECENT_DAYS = 2;

/** Calendar days between two instants in a time zone (0 = same day). */
function daysBetween(earlier: Date, later: Date, timeZone: string): number {
  const a = Date.parse(`${zonedDate(earlier, timeZone)}T00:00:00Z`);
  const b = Date.parse(`${zonedDate(later, timeZone)}T00:00:00Z`);
  return Math.max(0, Math.round((b - a) / 86_400_000));
}

/**
 * `options.tried`: the ids of every recipe ever cooked (a `SELECT DISTINCT` over the whole
 * history); the ids in `cooked` count as tried anyway.
 */
export function tasteProfile(
  cooked: readonly CookedEntry[],
  favorites: Iterable<string>,
  now: Date,
  options: { timeZone?: string; tried?: Iterable<string> } = {},
): TasteProfile {
  const timeZone = options.timeZone ?? DEFAULT_TIME_ZONE;
  const tried = new Set(options.tried ?? []);
  const feedback = new Map<string, CookFeedback>();
  const lastCooked = new Map<string, number>();
  const recentCategories = new Map<string, number>();
  // Oldest first, so the latest feedback for a recipe wins.
  const ordered = [...cooked].sort((a, b) => a.cookedAt.getTime() - b.cookedAt.getTime());
  for (const e of ordered) {
    const days = daysBetween(e.cookedAt, now, timeZone);
    if (e.recipeId) {
      tried.add(e.recipeId);
      if (e.feedback) feedback.set(e.recipeId, e.feedback);
      lastCooked.set(e.recipeId, Math.min(days, lastCooked.get(e.recipeId) ?? days));
    }
    if (e.category && days <= SURPRISE_RECENT_DAYS) recentCategories.set(e.category, Math.min(days, recentCategories.get(e.category) ?? days));
  }
  return { feedback, lastCooked, recentCategories, favorites: new Set(favorites), tried };
}

/**
 * Never cooked by the person, in all their history: «mai provata», for the untried quota
 * (docs/algoritmi/consigli.md §7, decision 8). A favourite never cooked is untried too.
 */
export function neverCooked(p: TasteProfile, id: string): boolean {
  return !p.tried.has(id);
}

/**
 * Cooked today, yesterday or the day before (calendar days in Rome): the recipe is queued, it
 * comes out only when the other safe ones can't fill the page (docs/algoritmi/consigli.md §5.1,
 * decision 3).
 */
export function justCooked(p: TasteProfile, id: string): boolean {
  const days = p.lastCooked.get(id);
  return days !== undefined && days <= SURPRISE_RECENT_DAYS;
}

/**
 * How likely a candidate is to come out within its group; 0 means never («non rifarei»). Being
 * just cooked does not change it: that decides the group (queued), not the weight.
 */
export function surpriseWeight(c: { id: string; category: string | null }, p: TasteProfile): number {
  const fb = p.feedback.get(c.id);
  if (fb === "never") return 0;
  let w = 1;
  if (fb === "again") w *= SURPRISE_WEIGHTS.again;
  if (fb === "meh") w *= SURPRISE_WEIGHTS.meh;
  if (p.favorites.has(c.id)) w *= SURPRISE_WEIGHTS.favorite;
  if (c.category !== null && p.recentCategories.has(c.category)) w *= SURPRISE_WEIGHTS.sameCategoryAsRecent;
  return w;
}
