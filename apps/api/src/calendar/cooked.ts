import { CALENDAR_LIMITS } from "@boh/contracts";
import { schema as s, type Database, type Tx } from "@boh/db";
import { cookingOpenOn } from "@boh/domain";
import { and, desc, eq, gte, isNull, sql } from "drizzle-orm";
import { AppError, notFound } from "../http/errors.ts";
import { visibleRecipe, type CalendarRow } from "./access.ts";
import { cookForOf, leftoversCounted } from "./leftovers.ts";

/**
 * «Ho cucinato» on a calendar meal (docs/algoritmi/calendario.md §9): the state of the meal. The
 * history line and the pantry are those of cook mode (routes/cooking.ts), which calls this under
 * the calendar's lock: of two people pressing together the second finds the meal cooked.
 */

type Db = Database | Tx;
type MealRow = typeof s.meals.$inferSelect;

/** The pantry event of this cooking: one per meal and per count, so the pantry drops once (A.4). */
export const mealOperationId = (meal: { id: string; cookCount: number }) => `meal:${meal.id}:${meal.cookCount + 1}`;

export function assertCookingOpen(date: string, today: string) {
  if (!cookingOpenOn(date, today)) {
    throw new AppError(422, "DATE_OUT_OF_RANGE", `Puoi segnarlo dal giorno prima del pasto fino a ${CALENDAR_LIMITS.cookDaysBack} giorni dopo.`);
  }
}

/** Only a recipe one can still read where the meal is, on a day it could have been cooked. */
export async function assertCookable(db: Db, principalId: string, meal: MealRow, calendar: CalendarRow, today: string) {
  if (meal.kind === "undecided") throw new AppError(409, "MEAL_UNDECIDED", "Questo pasto è ancora da decidere: scegli prima cosa si mangia.");
  if (meal.kind !== "recipe") throw new AppError(422, "VALIDATION_FAILED", "Solo una ricetta si segna come cucinata.");
  assertCookingOpen(meal.date, today);
  const gone = () => new AppError(422, "RECIPE_UNAVAILABLE", "La ricetta di questo pasto non è più disponibile.");
  if (!meal.recipeId) throw gone();
  await visibleRecipe(db, principalId, meal.recipeId, calendar).catch((err: unknown) => {
    if (err instanceof AppError && err.status === 404) throw gone();
    throw err;
  });
}

/** The caller's history line for the cooking the meal is marked with: a second tab gets this one, not another. */
export async function recordOfCooking(tx: Tx, principalId: string, meal: MealRow) {
  if (!meal.cookedAt) return null;
  const [row] = await tx
    .select()
    .from(s.cookingRecords)
    .where(and(eq(s.cookingRecords.mealId, meal.id), eq(s.cookingRecords.ownerPrincipalId, principalId), gte(s.cookingRecords.cookedAt, meal.cookedAt)))
    .orderBy(desc(s.cookingRecords.cookedAt))
    .limit(1);
  return row ?? null;
}

/** Whether the cooking confirmed at that time is no longer the one the meal is marked with. A meal that is gone says nothing. */
export async function takenBack(tx: Tx, mealId: string, confirmedAt: Date): Promise<boolean> {
  const [meal] = await tx.select({ cookedAt: s.meals.cookedAt }).from(s.meals).where(eq(s.meals.id, mealId));
  return !!meal && (meal.cookedAt === null || meal.cookedAt > confirmedAt);
}

export async function markCooked(tx: Tx, principalId: string, meal: MealRow, cooked: { versionId: string; title: string; at: Date; servings: number | null }) {
  // What was confirmed is what left the pantry, also if leftovers were added while the form was open.
  const people = cooked.servings ?? cookForOf(meal, (await leftoversCounted(tx, [meal])).get(meal.id));
  const [row] = await tx
    .update(s.meals)
    .set({
      cookedAt: cooked.at,
      // Its leftovers too (§5): those written from now on don't make it cook more.
      cookedServings: people,
      cookedByPrincipalId: principalId,
      cookedRecipeVersionId: cooked.versionId,
      cookCount: sql`${s.meals.cookCount} + 1`,
      skippedAt: null,
      // What was cooked, should the recipe go.
      title: cooked.title,
      updatedByPrincipalId: principalId,
      version: sql`${s.meals.version} + 1`,
      updatedAt: sql`now()`,
    })
    .where(and(eq(s.meals.id, meal.id), isNull(s.meals.cookedAt)))
    .returning({ id: s.meals.id });
  // The calendar's lock makes it impossible; a pantry that dropped twice would be worse than an error.
  if (!row) throw notFound();
}

/** Who marked it, by the name used in the house; null in the personal calendar and for an account that is gone. */
export async function cookName(db: Db, calendar: CalendarRow, cookedBy: string | null): Promise<string | null> {
  if (!calendar.houseId || !cookedBy) return null;
  const [m] = await db
    .select({ name: s.houseMembers.displayName })
    .from(s.houseMembers)
    .where(and(eq(s.houseMembers.houseId, calendar.houseId), eq(s.houseMembers.principalId, cookedBy)));
  return m?.name ?? null;
}
