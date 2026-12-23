import type { SearchReason } from "@boh/contracts";
import { bestExpiry, expiryPhrase, type ExpiryIndex, type UsesIngredients } from "./expiry.ts";
import { mealFactor, type MealCandidate, type MealContext } from "./factors.ts";
import { justCooked, SURPRISE_WEIGHTS, type TasteProfile } from "./taste.ts";

/**
 * The one sentence that says why a recipe is proposed (docs/algoritmi/consigli.md §8). Today
 * the reasons of Sorprendimi and the wheel live here (taste and meal); the home's reason is
 * chosen in `scoreForToday` (today.ts) together with its weight.
 */

const SINCE: Record<number, string> = { 0: "da oggi", 1: "da ieri", 2: "dall'altro ieri" };

/**
 * One short reason for a surprise card, from the same signals as the weight: liked first,
 * then favourite, then variety. Null when none applies, or when the recipe was just cooked
 * (praising it would push what the queue holds back).
 */
export function tasteReason(c: { id: string; category: string | null }, p: TasteProfile): SearchReason | null {
  const recent = justCooked(p, c.id);
  if (!recent && p.feedback.get(c.id) === "again") return { kind: "taste", text: "Ti era piaciuta", tone: "good" };
  if (!recent && p.favorites.has(c.id)) return { kind: "taste", text: "Tra i tuoi preferiti", tone: "good" };
  if (c.category !== null && p.recentCategories.size > 0 && !p.recentCategories.has(c.category)) {
    const latest = Math.min(...p.recentCategories.values());
    return { kind: "taste", text: `Qualcosa di diverso ${SINCE[latest] ?? "da ieri"}`, tone: "good" };
  }
  return null;
}

/**
 * How strongly the taste reason of `c` pushed it (§8): liked ×2.5, favourite ×1.8. Variety
 * («Qualcosa di diverso da ieri») holds the others back rather than pushing this one, so it has
 * strength 1: it only speaks when nothing else does. So does a recipe just cooked, which the
 * queue holds back.
 */
export function tasteStrength(c: { id: string }, p: TasteProfile): number {
  if (justCooked(p, c.id)) return 1;
  if (p.feedback.get(c.id) === "again") return SURPRISE_WEIGHTS.again;
  if (p.favorites.has(c.id)) return SURPRISE_WEIGHTS.favorite;
  return 1;
}

/**
 * Sorprendimi's and the wheel's one reason (§8): the factor that pushed the recipe the most,
 * taste (liked, favourite) or meal («Veloce per un pranzo in settimana», «Per colazione»…); on a
 * tie the taste, which comes first in the table. Variety speaks only when neither does. Nothing
 * praises a recipe just cooked: the queue holds it back. Food of the pantry to use soon always
 * speaks first: it is a fact, not praise.
 */
export function surpriseReason(c: { id: string; category: string | null } & MealCandidate & UsesIngredients, p: TasteProfile | null, meal: MealContext, soon?: ExpiryIndex): SearchReason | null {
  const expiry = bestExpiry(c, soon);
  if (expiry) return { kind: "expiry", text: expiryPhrase(expiry, meal.day), tone: "good" };
  const personal = p ? tasteReason(c, p) : null;
  if (p && justCooked(p, c.id)) return personal;
  const strength = personal && p ? tasteStrength(c, p) : 1;
  const m = mealFactor(c, meal);
  if (m.reason && m.value > strength) return { kind: "meal", text: m.reason, tone: "good" };
  return personal;
}
