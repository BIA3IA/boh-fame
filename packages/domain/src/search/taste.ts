import type { CookFeedback, SearchReason } from "@boh/contracts";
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
}

/**
 * Starting weights, multiplied together. Explained in docs/decisions.md: the liked and the
 * favourites come out more often, what was just eaten and «così così» less, «non rifarei» never.
 */
export const SURPRISE_WEIGHTS = {
  again: 2.5,
  favorite: 1.8,
  meh: 0.6,
  /** Cooked today, yesterday or the day before. */
  cookedRecently: 0.15,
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

export function tasteProfile(cooked: readonly CookedEntry[], favorites: Iterable<string>, now: Date, timeZone = DEFAULT_TIME_ZONE): TasteProfile {
  const feedback = new Map<string, CookFeedback>();
  const lastCooked = new Map<string, number>();
  const recentCategories = new Map<string, number>();
  // Oldest first, so the latest feedback for a recipe wins.
  const ordered = [...cooked].sort((a, b) => a.cookedAt.getTime() - b.cookedAt.getTime());
  for (const e of ordered) {
    const days = daysBetween(e.cookedAt, now, timeZone);
    if (e.recipeId) {
      if (e.feedback) feedback.set(e.recipeId, e.feedback);
      lastCooked.set(e.recipeId, Math.min(days, lastCooked.get(e.recipeId) ?? days));
    }
    if (e.category && days <= SURPRISE_RECENT_DAYS) recentCategories.set(e.category, Math.min(days, recentCategories.get(e.category) ?? days));
  }
  return { feedback, lastCooked, recentCategories, favorites: new Set(favorites) };
}

/** How likely Sorprendimi is to propose a candidate; 0 means never («non rifarei»). */
export function surpriseWeight(c: { id: string; category: string | null }, p: TasteProfile): number {
  const fb = p.feedback.get(c.id);
  if (fb === "never") return 0;
  let w = 1;
  if (fb === "again") w *= SURPRISE_WEIGHTS.again;
  if (fb === "meh") w *= SURPRISE_WEIGHTS.meh;
  if (p.favorites.has(c.id)) w *= SURPRISE_WEIGHTS.favorite;
  const days = p.lastCooked.get(c.id);
  if (days !== undefined && days <= SURPRISE_RECENT_DAYS) w *= SURPRISE_WEIGHTS.cookedRecently;
  if (c.category !== null && p.recentCategories.has(c.category)) w *= SURPRISE_WEIGHTS.sameCategoryAsRecent;
  return w;
}

const SINCE: Record<number, string> = { 0: "da oggi", 1: "da ieri", 2: "dall'altro ieri" };

/**
 * One short reason for a surprise card, from the same signals as the weight: liked first,
 * then favourite, then variety. Null when none applies, or when the recipe was just cooked
 * (praising it would push what the weight holds back).
 */
export function tasteReason(c: { id: string; category: string | null }, p: TasteProfile): SearchReason | null {
  const days = p.lastCooked.get(c.id);
  const justCooked = days !== undefined && days <= SURPRISE_RECENT_DAYS;
  if (!justCooked && p.feedback.get(c.id) === "again") return { kind: "taste", text: "Ti era piaciuta", tone: "good" };
  if (!justCooked && p.favorites.has(c.id)) return { kind: "taste", text: "Tra i tuoi preferiti", tone: "good" };
  if (c.category !== null && p.recentCategories.size > 0 && !p.recentCategories.has(c.category)) {
    const latest = Math.min(...p.recentCategories.values());
    return { kind: "taste", text: `Qualcosa di diverso ${SINCE[latest] ?? "da ieri"}`, tone: "good" };
  }
  return null;
}
