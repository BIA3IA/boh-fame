import type { SearchReason } from "@boh/contracts";
import { SURPRISE_RECENT_DAYS, type TasteProfile } from "./taste.ts";

/**
 * The one sentence that says why a recipe is proposed (docs/algoritmi/consigli.md §8). Today
 * only the taste reasons of Sorprendimi and the wheel live here; the home's reason is chosen in
 * `scoreForToday` (today.ts) together with its weight.
 */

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
