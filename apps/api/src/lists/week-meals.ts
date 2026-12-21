import type { ListCalendar, ListedIn } from "@boh/contracts";
import { recipeVisibleInHouse, recipeVisibleTo, schema as s, type Database, type Tx } from "@boh/db";
import { calendarChanges, comparesWithCalendar, type ListedRecipe, type ShoppingMeal, zonedDate } from "@boh/domain";
import { and, asc, eq, inArray, isNull, ne, or, type SQL } from "drizzle-orm";
import { listVisible } from "../houses/access.ts";
import { dec } from "../pricing/visibility.ts";

/**
 * The meals of a calendar as a shopping list reads them (docs/algoritmi/calendario.md §8). The
 * caller has already checked the access to the calendar or to the list.
 */

type Db = Database | Tx;
type CalendarOwner = Pick<typeof s.calendars.$inferSelect, "id" | "ownerPrincipalId" | "houseId">;
type ListRow = typeof s.shoppingLists.$inferSelect;

/**
 * Live meals of one calendar with the recipe they may hold there (A.2): in a house, public or
 * shared with it, whoever reads; in the personal one, public or its owner's. A recipe that is no
 * longer readable there says why, and its private title of now never comes out.
 */
export async function loadShoppingMeals(db: Db, calendar: CalendarOwner, where: SQL | undefined): Promise<ShoppingMeal[]> {
  const allowed = calendar.houseId ? recipeVisibleInHouse(calendar.houseId) : recipeVisibleTo(calendar.ownerPrincipalId);
  const rows = await db
    .select({
      meal: s.meals,
      recipeId: s.recipes.id,
      versionId: s.recipeVersions.id,
      title: s.recipeVersions.title,
      yieldKind: s.recipeVersions.yieldKind,
      yieldValue: s.recipeVersions.yieldValue,
    })
    .from(s.meals)
    .leftJoin(s.recipes, and(eq(s.recipes.id, s.meals.recipeId), allowed))
    .leftJoin(s.recipeVersions, eq(s.recipeVersions.id, s.recipes.currentVersionId))
    .where(and(eq(s.meals.calendarId, calendar.id), isNull(s.meals.deletedAt), where))
    .orderBy(asc(s.meals.date), asc(s.meals.slot), asc(s.meals.position), asc(s.meals.id));
  return rows.map(({ meal: m, recipeId, versionId, title, yieldKind, yieldValue }) => ({
    id: m.id,
    date: m.date,
    slot: m.slot,
    position: m.position,
    kind: m.kind,
    title: m.title,
    servings: m.servings,
    version: m.version,
    recipe: recipeId && versionId && title !== null && yieldKind ? { id: recipeId, versionId, title, yield: { kind: yieldKind, value: dec(yieldValue) } } : null,
    unavailable: recipeId && versionId ? null : m.recipeId === null || !calendar.houseId ? "gone" : "not_shared",
  }));
}

/** The open lists some meals are in, among those `where` lets through; archived lists don't count. */
async function openListsOf(db: Db, mealIds: string[], where: SQL | undefined): Promise<Map<string, ListedIn[]>> {
  const out = new Map<string, ListedIn[]>();
  if (mealIds.length === 0) return out;
  const rows = await db
    .selectDistinct({ mealId: s.listRecipeSelections.mealId, id: s.shoppingLists.id, name: s.shoppingLists.name, createdAt: s.shoppingLists.createdAt })
    .from(s.listRecipeSelections)
    .innerJoin(s.shoppingLists, eq(s.shoppingLists.id, s.listRecipeSelections.listId))
    .where(and(inArray(s.listRecipeSelections.mealId, mealIds), eq(s.shoppingLists.status, "active"), isNull(s.shoppingLists.roomId), where))
    .orderBy(asc(s.shoppingLists.createdAt), asc(s.shoppingLists.id));
  for (const r of rows) out.set(r.mealId!, [...(out.get(r.mealId!) ?? []), { id: r.id, name: r.name }]);
  return out;
}

/** «In lista: Spesa di sabato» on the meals of the calendar page: the lists the reader can open. */
export const listsOfMeals = (db: Db, principalId: string, mealIds: string[]) => openListsOf(db, mealIds, listVisible(principalId));

/** Same owner: the lists of the calendar's person, or of its house. */
export const ownedBy = (calendar: CalendarOwner): SQL =>
  calendar.houseId ? eq(s.shoppingLists.houseId, calendar.houseId) : eq(s.shoppingLists.ownerPrincipalId, calendar.ownerPrincipalId!);

/** The other open lists of the same owner some meals are already in (§8.1). */
export const listedElsewhere = (db: Db, calendar: CalendarOwner, mealIds: string[], listId: string | null) =>
  openListsOf(db, mealIds, and(ownedBy(calendar), listId ? ne(s.shoppingLists.id, listId) : undefined));

/** The calendar as a list compares itself with it: the meals of its days, and its own wherever they went. */
export async function calendarNow(db: Db, calendar: CalendarOwner, list: Pick<ListRow, "id" | "planDays">, mealIds: string[], today: string) {
  const inDays = list.planDays.length ? inArray(s.meals.date, list.planDays) : undefined;
  const mine = mealIds.length ? inArray(s.meals.id, mealIds) : undefined;
  const meals = inDays || mine ? await loadShoppingMeals(db, calendar, or(inDays, mine)) : [];
  const listed = await listedElsewhere(db, calendar, meals.map((m) => m.id), list.id);
  return { meals, listedElsewhere: new Set(listed.keys()), today };
}

/** The list's calendar with «Il calendario è cambiato» (§8.3); null for a list made of recipes. */
export async function listCalendar(db: Db, list: ListRow, rows: ListedRecipe<{ recipeVersionId: string }>[], now: Date): Promise<ListCalendar | null> {
  if (!list.calendarId) return null;
  const out: ListCalendar = { id: list.calendarId, days: list.planDays, changes: [] };
  const today = zonedDate(now);
  if (list.status !== "active" || !comparesWithCalendar(list.planDays, today)) return out;
  const [calendar] = await db.select().from(s.calendars).where(eq(s.calendars.id, list.calendarId));
  if (!calendar) return out;
  const mealIds = rows.flatMap((r) => (r.meal?.id ? [r.meal.id] : []));
  const changes = calendarChanges(rows, { days: list.planDays, excludedMealIds: list.excludedMealIds }, await calendarNow(db, calendar, list, mealIds, today));
  return { ...out, changes };
}
