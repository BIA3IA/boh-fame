import { type ListCalendar, type ListedIn, type MealSlot, type ProposedItem, QuoteRecipeInput, type SelectionMeal } from "@boh/contracts";
import { recipeVisibleInHouse, recipeVisibleTo, schema as s, type Database, type Tx } from "@boh/db";
import { calendarChanges, comparesWithCalendar, freeEntriesOf, type ListedRecipe, mealRef, type MealTag, peopleToCookFor, relink, type ShoppingMeal, zonedDate } from "@boh/domain";
import { and, asc, eq, exists, inArray, isNull, ne, or, type SQL } from "drizzle-orm";
import type { z } from "zod";
import { cookForOf, leftoversCounted, leftoversOfLiveMeals } from "../calendar/leftovers.ts";
import { listVisible } from "../houses/access.ts";
import { dec } from "../pricing/visibility.ts";
import { earlierMeals } from "./reserved.ts";

/**
 * The meals of a calendar as a shopping list reads them (docs/algoritmi/calendario.md §8). The
 * caller has already checked the access to the calendar or to the list.
 */

type Db = Database | Tx;
type CalendarOwner = Pick<typeof s.calendars.$inferSelect, "id" | "ownerPrincipalId" | "houseId">;
type CalendarRow = typeof s.calendars.$inferSelect;
type ListRow = typeof s.shoppingLists.$inferSelect;
type ItemRow = typeof s.shoppingItems.$inferSelect;

/** A list no longer tied to a calendar (calendario.md §8.1). */
export const NO_CALENDAR = { calendarId: null, planDays: [] as string[], excludedMealIds: [] as string[], releasedMealIds: [] as string[], freeEntries: [] as unknown[] };

/**
 * A list with its calendar, or without one: never another owner's. A version of before the
 * calendar can hand a personal list to a house and leave these columns behind; read as they are,
 * the house would see the days and the free entries of a personal calendar (calendario.md §12).
 */
export async function withCalendar(db: Db, list: ListRow): Promise<{ list: ListRow; calendar: CalendarRow | null }> {
  const [calendar] = list.calendarId && !list.roomId ? await db.select().from(s.calendars).where(eq(s.calendars.id, list.calendarId)) : [];
  const same = calendar && (list.houseId ? calendar.houseId === list.houseId : calendar.houseId === null && calendar.ownerPrincipalId === list.ownerPrincipalId);
  return same ? { list, calendar } : { list: { ...list, ...NO_CALENDAR }, calendar: null };
}

/** The same rule in a query, for the lists of `shopping_lists`. */
export const tiedToItsCalendar = (db: Db): SQL =>
  exists(
    db
      .select({ id: s.calendars.id })
      .from(s.calendars)
      .where(and(eq(s.calendars.id, s.shoppingLists.calendarId), or(eq(s.calendars.houseId, s.shoppingLists.houseId), eq(s.calendars.ownerPrincipalId, s.shoppingLists.ownerPrincipalId)))),
  );

/** The tag of a stored recipe (calendario.md A.1): `meal_version` alone says it came from the calendar. */
const mealTagOf = (sel: Pick<typeof s.listRecipeSelections.$inferSelect, "mealId" | "mealVersion" | "mealServings">): MealTag | null =>
  sel.mealVersion === null ? null : { id: sel.mealId, version: sel.mealVersion, servings: sel.mealServings };

export interface StoredRecipe extends ListedRecipe<z.output<typeof QuoteRecipeInput>> {
  recipeVersionId: string | null;
  /** Where its meal is now, or was when it was deleted; null without a meal, or once it is deleted for good. */
  place: { date: string; slot: MealSlot } | null;
  /** «Ho cucinato» on its meal: it needs no more shopping, like one of a day gone by. */
  cooked: boolean;
}

export interface StoredRecipes {
  rows: StoredRecipe[];
  /** Meals the list may already have (`relink`). */
  unclear: ReadonlySet<string>;
}

/**
 * The recipes of a list as stored, in order, each with its meal; those that lost it are given it
 * back where there is one way only. `listed`: the answer about the others, null if it can't be.
 * The list and the calendar come from `withCalendar`.
 */
export async function storedRecipes(db: Db, list: ListRow, calendar: CalendarRow | null): Promise<StoredRecipes>;
export async function storedRecipes(db: Db, list: ListRow, calendar: CalendarRow | null, listed: ReadonlySet<string>): Promise<StoredRecipes | null>;
export async function storedRecipes(db: Db, list: ListRow, calendar: CalendarRow | null, listed?: ReadonlySet<string>): Promise<StoredRecipes | null> {
  const found = await db
    .select({ sel: s.listRecipeSelections, yieldKind: s.recipeVersions.yieldKind, yieldValue: s.recipeVersions.yieldValue, date: s.meals.date, slot: s.meals.slot, cookedAt: s.meals.cookedAt })
    .from(s.listRecipeSelections)
    // A meal just deleted still has its row, and «Annulla»: the recipe still says which one it was for.
    .leftJoin(s.meals, eq(s.meals.id, s.listRecipeSelections.mealId))
    .leftJoin(s.recipeVersions, eq(s.recipeVersions.id, s.listRecipeSelections.recipeVersionId))
    .where(eq(s.listRecipeSelections.listId, list.id))
    .orderBy(asc(s.listRecipeSelections.position));
  const rows = found.map(({ sel, yieldKind, yieldValue, date, slot, cookedAt }): StoredRecipe => {
    const meal = calendar ? mealTagOf(sel) : null;
    return {
      title: sel.title,
      recipeId: sel.recipeId,
      recipeVersionId: sel.recipeVersionId,
      yield: yieldKind ? { kind: yieldKind, value: dec(yieldValue) } : null,
      input: QuoteRecipeInput.parse(sel.input),
      meal,
      lost: calendar !== null && meal === null && !sel.byHand,
      place: meal && date && slot ? { date, slot } : null,
      cooked: meal !== null && cookedAt !== null,
    };
  });
  if (!calendar || !rows.some((r) => r.lost)) return { rows, unclear: new Set() };
  const around = await mealsOf(db, calendar, list, rows.flatMap((r) => (r.meal?.id ? [r.meal.id] : [])));
  // Only what the other lists know for sure: they may be asking the same of this one.
  const elsewhere = await openListsOf(db, around.map((m) => m.id), otherLists(calendar, list.id));
  const again = relink(rows, { days: list.planDays, excludedMealIds: list.excludedMealIds }, { meals: around, listedElsewhere: new Set(elsewhere.keys()) }, listed);
  if (!again) return null;
  const meals = new Map(around.map((m) => [m.id, m]));
  return {
    rows: again.rows.map((r) => {
      const m = r.meal?.id && !r.place ? meals.get(r.meal.id) : undefined;
      return m ? { ...r, place: { date: m.date, slot: m.slot }, cooked: m.cooked } : r;
    }),
    unclear: again.unclear,
  };
}

/**
 * «2 + 2 per martedì» (calendario.md §5) on the recipes of a list, by meal: only while the calendar says
 * the people the list was made for; otherwise «Il calendario è cambiato» says it.
 */
export async function peopleSplit(db: Db, rows: readonly StoredRecipe[]): Promise<Map<string, NonNullable<SelectionMeal["split"]>>> {
  const people = new Map(rows.flatMap((r) => (r.meal?.id ? [[r.meal.id, r.meal.servings] as const] : [])));
  if (people.size === 0) return new Map();
  const meals = await db.select().from(s.meals).where(and(inArray(s.meals.id, [...people.keys()]), isNull(s.meals.deletedAt)));
  const counted = await leftoversCounted(db, meals);
  return new Map(
    meals.flatMap((m) => {
      const mine = counted.get(m.id);
      return mine && m.servings !== null && peopleToCookFor({ servings: m.servings, cookedServings: null }, mine) === people.get(m.id)
        ? [[m.id, { own: m.servings, leftovers: mine.map(({ date, slot, servings }) => ({ date, slot, servings })) }] as const]
        : [];
    }),
  );
}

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
  const counted = await leftoversCounted(db, rows.map((r) => r.meal));
  const withOrigin = await leftoversOfLiveMeals(db, rows.map((r) => r.meal));
  return rows.map(({ meal: m, recipeId, versionId, title, yieldKind, yieldValue }) => ({
    id: m.id,
    date: m.date,
    slot: m.slot,
    position: m.position,
    kind: m.kind,
    title: m.title,
    servings: m.kind === "recipe" ? cookForOf(m, counted.get(m.id)) : m.servings,
    version: m.version,
    recipe: recipeId && versionId && title !== null && yieldKind ? { id: recipeId, versionId, title, yield: { kind: yieldKind, value: dec(yieldValue) } } : null,
    unavailable: recipeId && versionId ? null : m.recipeId === null || !calendar.houseId ? "gone" : "not_shared",
    cooked: m.cookedAt !== null,
    skipped: m.skippedAt !== null,
    leftovers: counted.get(m.id) ?? [],
    cookedWith: withOrigin.has(m.id) ? m.leftoversOfMealId : null,
  }));
}

/**
 * «Non nella spesa» for these days, as the calendar says now (§8.1). What the list has is in the
 * shopping, also when its recipe is no longer shared.
 */
export async function freeEntriesNow(db: Db, calendar: CalendarOwner, days: readonly string[], listed: ReadonlyArray<Pick<StoredRecipe, "meal">> = []) {
  if (days.length === 0) return [];
  const inList = new Set(listed.flatMap((r) => (r.meal?.id ? [r.meal.id] : [])));
  return freeEntriesOf(await loadShoppingMeals(db, calendar, inArray(s.meals.date, [...days])), inList);
}

/** The open lists some meals are in, among those `where` lets through; archived lists don't count. */
async function openListsOf(db: Db, mealIds: string[], where: SQL | undefined): Promise<Map<string, ListedIn[]>> {
  const out = new Map<string, ListedIn[]>();
  if (mealIds.length === 0) return out;
  const rows = await db
    .selectDistinct({ mealId: s.listRecipeSelections.mealId, id: s.shoppingLists.id, name: s.shoppingLists.name, createdAt: s.shoppingLists.createdAt })
    .from(s.listRecipeSelections)
    .innerJoin(s.shoppingLists, eq(s.shoppingLists.id, s.listRecipeSelections.listId))
    .where(and(inArray(s.listRecipeSelections.mealId, mealIds), eq(s.shoppingLists.status, "active"), isNull(s.shoppingLists.roomId), tiedToItsCalendar(db), where))
    .orderBy(asc(s.shoppingLists.createdAt), asc(s.shoppingLists.id));
  for (const r of rows) out.set(r.mealId!, [...(out.get(r.mealId!) ?? []), { id: r.id, name: r.name }]);
  return out;
}

/** «In lista: Spesa di sabato» on the meals of the calendar page: the lists the reader can open. */
export const listsOfMeals = (db: Db, principalId: string, mealIds: string[]) => openListsOf(db, mealIds, listVisible(principalId));

/** Same owner: the lists of the calendar's person, or of its house. */
export const ownedBy = (calendar: CalendarOwner): SQL =>
  calendar.houseId ? eq(s.shoppingLists.houseId, calendar.houseId) : eq(s.shoppingLists.ownerPrincipalId, calendar.ownerPrincipalId!);

const otherLists = (calendar: CalendarOwner, listId: string | null) => and(ownedBy(calendar), listId ? ne(s.shoppingLists.id, listId) : undefined);

export interface Elsewhere {
  /** The other open lists of the same owner each meal is already in (§8.1). */
  sure: Map<string, ListedIn[]>;
  /** Those that may have it: they lost the meals of their recipes, and more than one fits (`relink`). */
  maybe: Map<string, ListedIn[]>;
}

/** Where else some meals are being bought, also in the lists a version of before wrote without them. */
export async function listedElsewhere(db: Db, calendar: CalendarRow, mealIds: string[], listId: string | null): Promise<Elsewhere> {
  const sure = await openListsOf(db, mealIds, otherLists(calendar, listId));
  const maybe: Elsewhere["maybe"] = new Map();
  if (mealIds.length === 0) return { sure, maybe };
  const lost = await db
    .select()
    .from(s.shoppingLists)
    .where(
      and(
        otherLists(calendar, listId),
        eq(s.shoppingLists.calendarId, calendar.id),
        eq(s.shoppingLists.status, "active"),
        isNull(s.shoppingLists.roomId),
        exists(
          db
            .select({ id: s.listRecipeSelections.id })
            .from(s.listRecipeSelections)
            .where(and(eq(s.listRecipeSelections.listId, s.shoppingLists.id), isNull(s.listRecipeSelections.mealVersion), isNull(s.listRecipeSelections.byHand))),
        ),
      ),
    )
    .orderBy(asc(s.shoppingLists.createdAt), asc(s.shoppingLists.id));
  const asked = new Set(mealIds);
  for (const list of lost) {
    const { rows, unclear } = await storedRecipes(db, list, calendar);
    const add = (to: Map<string, ListedIn[]>, id: string) => {
      const had = to.get(id) ?? [];
      if (asked.has(id) && !had.some((l) => l.id === list.id)) to.set(id, [...had, { id: list.id, name: list.name }]);
    };
    for (const r of rows) if (r.meal?.id) add(sure, r.meal.id);
    for (const id of unclear) add(maybe, id);
  }
  return { sure, maybe };
}

/** The meals of the list's days, and its own wherever they went. */
async function mealsOf(db: Db, calendar: CalendarOwner, list: Pick<ListRow, "planDays">, mealIds: string[]): Promise<ShoppingMeal[]> {
  const inDays = list.planDays.length ? inArray(s.meals.date, list.planDays) : undefined;
  const mine = mealIds.length ? inArray(s.meals.id, mealIds) : undefined;
  return inDays || mine ? loadShoppingMeals(db, calendar, or(inDays, mine)) : [];
}

/** The calendar as a list compares itself with it. */
export async function calendarNow(db: Db, calendar: CalendarRow, list: Pick<ListRow, "id" | "planDays">, mealIds: string[], today: string) {
  const meals = await mealsOf(db, calendar, list, mealIds);
  const { sure } = await listedElsewhere(db, calendar, meals.map((m) => m.id), list.id);
  return { meals, listedElsewhere: new Set(sure.keys()), today };
}

/** The meals the rows of an open list keep food for, and those told not to, as the calendar says now. */
async function reservedMeals(db: Db, principalId: string, list: ListRow, calendar: CalendarRow, inList: string[], items: readonly ItemRow[], today: string): Promise<NonNullable<ListCalendar["reserved"]>> {
  const released = new Set(list.releasedMealIds);
  const kept = new Set(items.flatMap((i) => ((i.content as ProposedItem | null)?.reserved ?? []).map((r) => r.mealId)));
  if (released.size + kept.size === 0) return [];
  const meals = await earlierMeals(db, principalId, { calendar, planDays: list.planDays, pantryId: list.pantryId, inList }, today);
  return meals.filter((m) => released.has(m.id) || kept.has(m.id)).map((m) => ({ ...mealRef(m), released: released.has(m.id) }));
}

/** The list's calendar with «Il calendario è cambiato» (§8.3); null for a list made of recipes. */
export async function listCalendar(db: Db, list: ListRow, calendar: CalendarRow | null, { rows, unclear }: StoredRecipes, { principalId, items }: { principalId: string | null; items: readonly ItemRow[] }, now: Date): Promise<ListCalendar | null> {
  if (!calendar) return null;
  const out: ListCalendar = { id: calendar.id, days: list.planDays, changes: [] };
  const today = zonedDate(now);
  if (list.status !== "active") return out;
  const mealIds = rows.flatMap((r) => (r.meal?.id ? [r.meal.id] : []));
  if (principalId) out.reserved = await reservedMeals(db, principalId, list, calendar, mealIds, items, today);
  if (!comparesWithCalendar(list.planDays, today)) return out;
  const state = await calendarNow(db, calendar, list, mealIds, today);
  return { ...out, changes: calendarChanges(rows, { days: list.planDays, excludedMealIds: list.excludedMealIds }, { ...state, unclear }) };
}
