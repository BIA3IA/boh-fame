import type { ListPantryChange, ProposedItem } from "@boh/contracts";
import { schema as s, type Database } from "@boh/db";
import { needsMoved, zonedDate } from "@boh/domain";
import { and, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import type { Config } from "../config.ts";
import { loadVisibleContext } from "../pricing/visibility.ts";
import { earlierOf } from "./reserved.ts";
import { existingOf, listPantryCondition, planFor, type ListRow } from "./service.ts";
import { storedRecipes, withCalendar } from "./week-meals.ts";
import { asStored, proposeRecipes, stillToCook } from "./week.ts";

/**
 * «La dispensa è cambiata» (docs/algoritmi/spesa.md §8): how many rows of the list ask for something
 * else with what is in its pantry now. Writes nothing: the change goes through the preview. The version
 * of the pantry is not enough, because it moves with a new name, or a food the list has nothing to do with.
 */
export async function listPantryChange(db: Database, config: Config, principalId: string, asked: ListRow, now: Date): Promise<ListPantryChange> {
  const none = { version: asked.version, rows: 0 };
  if (asked.status !== "active" || asked.roomId || !asked.pantryId) return none;
  const [pantry] = await db
    .select({ id: s.pantries.id, touched: sql<boolean>`${gt(s.pantries.updatedAt, asked.computedAt)}` })
    .from(s.pantries)
    .where(listPantryCondition(asked, asked.pantryId));
  if (!pantry) return none;
  const { list, calendar } = await withCalendar(db, asked);
  const { rows: stored, unclear } = await storedRecipes(db, list, calendar);
  const today = zonedDate(now);
  const items = await db.select().from(s.shoppingItems).where(eq(s.shoppingItems.listId, list.id));
  // Most of the times it ends here: nobody touched the pantry since the list was computed. What the meals
  // before the shopping keep of it moves with the calendar, and with the days (§4.4).
  const keeps = items.some((i) => (i.content as ProposedItem | null)?.reserved?.length);
  if (!pantry.touched && !keeps && !(await earlierOf(db, principalId, list, calendar, stored.flatMap((r) => (r.meal?.id ? [r.meal.id] : [])), today))?.meals.length) return none;
  // The preview would not open with a store this person can't use.
  if (asked.salesContextId && !(await loadVisibleContext(db, config, asked.salesContextId, principalId))) return none;

  const { live } = stillToCook(stored.map(asStored), stored, today);
  if (live.length === 0) return none;
  // Cooked, but the list can't know it was for this: it would ask to buy again what was just eaten.
  const byHand = stored.flatMap((r) => (r.recipeId && !r.meal?.id ? [r.recipeId] : []));
  if (byHand.length) {
    const [cooked] = await db
      .select({ id: s.cookingRecords.id })
      .from(s.cookingRecords)
      .where(and(eq(s.cookingRecords.pantryId, pantry.id), inArray(s.cookingRecords.recipeId, byHand), isNull(s.cookingRecords.mealId), gt(s.cookingRecords.cookedAt, list.computedAt)))
      .limit(1);
    if (cooked) return none;
  }

  const context = {
    pantryId: list.pantryId,
    salesContextId: list.salesContextId,
    loyaltyEligibility: list.loyaltyEligibility,
    shoppingDate: list.shoppingDate,
    sufficiencyConfirmations: [],
    houseId: list.houseId,
    dry: true,
  };
  const proposal = await proposeRecipes(db, config, principalId, stored.map(asStored), stored, context, { list, calendar, unclear }, now);
  // `unseen`: a row that only a day gone by left without a meal is not the pantry's doing.
  const plan = await planFor(db, list.id, items, proposal, { unseen: true });
  return { ...none, rows: needsMoved(items.map((i) => existingOf(i)), plan) };
}
