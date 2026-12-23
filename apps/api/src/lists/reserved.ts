import type { PurchaseAdjustment, Quantity } from "@boh/contracts";
import { schema as s, type Database, type Tx } from "@boh/db";
import { addBase, compareMeals, fromBase, isToBuy, mealTarget, toBase } from "@boh/domain";
import { and, eq, gte, lt, sql } from "drizzle-orm";
import { calendarPantry } from "../calendar/pantry.ts";
import { pantryVisible } from "../houses/access.ts";
import type { EarlierMeals } from "../pricing/quote-service.ts";
import { loadShoppingMeals } from "./week-meals.ts";

/**
 * The meals between today and a list, still to cook, that use the same pantry: they take their part
 * of it before the list does (docs/algoritmi/spesa.md §4.4).
 */

type Db = Database | Tx;
type CalendarRow = typeof s.calendars.$inferSelect;

/** The purchases of a list. By prefix, and with these operators, so that `inventory_events_operation_idx` is used (';' comes after ':'). */
export const ofList = (listId: string) =>
  and(sql`${s.inventoryEvents.operationId} ~>=~ ${`list:${listId}:`}`, sql`${s.inventoryEvents.operationId} ~<~ ${`list:${listId};`}`, eq(s.inventoryEvents.type, "purchase"));

export interface Upcoming {
  /** The list's own calendar (`withCalendar`), or the one it is being made from. */
  calendar: CalendarRow;
  planDays: readonly string[];
  pantryId: string | null;
  /** Its own meals: they are what it buys for. */
  inList: readonly string[];
}

/** For a list with a calendar; `released`: the meals told to keep nothing aside. */
export interface Ahead extends Pick<Upcoming, "calendar" | "planDays"> {
  released: readonly string[];
  /** The open list they are bought in; null for a new one. */
  listId: string | null;
}

/** In the order they are cooked. A meal being bought for in another list counts too: until then the food is this one. */
export async function earlierMeals(db: Db, principalId: string, { calendar, planDays, pantryId, inList }: Upcoming, today: string) {
  const firstDay = [...planDays].sort().find((d) => d >= today);
  if (!pantryId || !firstDay || firstDay === today) return [];
  const calendars = [calendar];
  if (!calendar.houseId) {
    // One's own list on the pantry of a house: what the house cooks from it counts too. Never the other
    // way round: the list of a house would tell the others what one eats on their own.
    const [house] = await db
      .select({ calendar: s.calendars })
      .from(s.pantries)
      .innerJoin(s.calendars, eq(s.calendars.houseId, s.pantries.houseId))
      .where(and(eq(s.pantries.id, pantryId), pantryVisible(principalId)));
    if (house) calendars.push(house.calendar);
  }
  const mine = new Set(inList);
  const meals = [];
  for (const c of calendars) {
    const uses = await calendarPantry(db, principalId, c);
    // With more than one and none chosen, the list's own calendar uses the one of the list.
    if (uses ? uses.id !== pantryId : c !== calendar) continue;
    const between = await loadShoppingMeals(db, c, and(gte(s.meals.date, today), lt(s.meals.date, firstDay)));
    meals.push(...between.filter(isToBuy).filter((m) => !m.cooked && !m.skipped && !mine.has(m.id)));
  }
  return meals.sort(compareMeals);
}

/** What of a list went in this pantry, by lot: `purchased` of an event has the lots in the order of its lines. */
async function boughtFor(db: Db, listId: string, pantryId: string): Promise<Map<string, Quantity>> {
  const events = await db
    .select({ adjustments: s.inventoryEvents.adjustments, result: s.inventoryEvents.result })
    .from(s.inventoryEvents)
    .where(and(eq(s.inventoryEvents.pantryId, pantryId), ofList(listId)));
  const out = new Map<string, Quantity>();
  for (const e of events) {
    const lots = (e.result as { purchased?: Array<{ lotId: string }> }).purchased ?? [];
    (e.adjustments as PurchaseAdjustment[]).forEach(({ quantity }, n) => {
      const lotId = lots[n]?.lotId;
      if (!lotId || !quantity) return;
      const [had, more] = [out.get(lotId), toBase(quantity)];
      out.set(lotId, had && toBase(had).dimension === more.dimension ? fromBase(addBase(toBase(had), more)) : quantity);
    });
  }
  return out;
}

/** The same as the engine takes them, without those that keep nothing aside. */
export async function earlierInputs(db: Db, principalId: string, upcoming: Upcoming & Ahead, today: string): Promise<EarlierMeals> {
  const released = new Set(upcoming.released);
  const meals = await earlierMeals(db, principalId, upcoming, today);
  const keeping = meals
    .filter((m) => !released.has(m.id))
    .map((m) => ({ mealId: m.id, input: { recipeVersionId: m.recipe.versionId, targetYield: mealTarget(m.servings, m.recipe.yield), selectedAlternativeIds: [], selectedOptionalIngredientIds: [], quantityOverrides: [] } }));
  const { listId, pantryId } = upcoming;
  return { meals: keeping, bought: keeping.length && listId && pantryId ? await boughtFor(db, listId, pantryId) : new Map() };
}

/** For an open list as it is. */
export const earlierOf = async (db: Db, principalId: string, list: typeof s.shoppingLists.$inferSelect, calendar: CalendarRow | null, inList: readonly string[], today: string): Promise<EarlierMeals | undefined> =>
  calendar ? earlierInputs(db, principalId, { calendar, planDays: list.planDays, released: list.releasedMealIds, listId: list.id, pantryId: list.pantryId, inList }, today) : undefined;
