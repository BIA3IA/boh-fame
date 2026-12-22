import { CALENDAR_LIMITS, type MemberRef } from "@boh/contracts";
import { recipeVisibleInHouse, recipeVisibleTo, schema as s, type Database, type Tx } from "@boh/db";
import { and, eq, inArray, or, sql, type SQL } from "drizzle-orm";
import { activeHouseIds } from "../houses/access.ts";
import { notFound } from "../http/errors.ts";

/**
 * Who sees a calendar and which recipes it may hold (docs/algoritmi/calendario.md A.2): the same
 * rules for the meals (routes/calendars.ts) and for the options of a meal to be decided
 * (calendar/options.ts).
 */

type Db = Database | Tx;
export type CalendarRow = typeof s.calendars.$inferSelect;

/** Someone by the name they use in the house: none once the account is gone; who left keeps theirs, marked. */
export const memberRef = (principalId: string | null, name: string | null, state: string | null): MemberRef => ({ name: principalId ? name : null, inHouse: principalId !== null && state === "active" });

/** «Posso vedere questo calendario» (A.2, condivisione.md A.1): mine, or of a house I am an active member of. */
export const calendarVisible = (principalId: string): SQL =>
  or(eq(s.calendars.ownerPrincipalId, principalId), inArray(s.calendars.houseId, activeHouseIds(principalId)))!;

/**
 * The recipes a meal of this calendar may hold (A.2): in the personal one public and my own,
 * in a house one public and shared with the house (condivisione.md §8.6), for whoever reads it.
 */
export const recipeAllowedIn = (principalId: string): SQL =>
  sql`((${s.calendars.houseId} is null and ${recipeVisibleTo(principalId)}) or (${s.calendars.houseId} is not null and ${recipeVisibleInHouse(sql`${s.calendars.houseId}`)}))`;

export type RecipeInfo = { id: string; title: string; slug: string; yieldKind: string; yieldValue: string | null };

/**
 * A recipe the writer may put in a meal of this calendar (A.2): in the personal one public or
 * their own; in a house one public or shared with the house, so one's own private recipe needs
 * «Condividi con la casa» first (calendario.md §3.4). Anything else answers 404.
 */
export async function visibleRecipe(db: Db, principalId: string, recipeId: string, calendar: CalendarRow): Promise<RecipeInfo> {
  const [row] = await db
    .select({ id: s.recipes.id, slug: s.recipes.slug, title: s.recipeVersions.title, yieldKind: s.recipeVersions.yieldKind, yieldValue: s.recipeVersions.yieldValue })
    .from(s.recipes)
    .innerJoin(s.recipeVersions, eq(s.recipeVersions.id, s.recipes.currentVersionId))
    .where(and(eq(s.recipes.id, recipeId), calendar.houseId ? recipeVisibleInHouse(calendar.houseId) : recipeVisibleTo(principalId)));
  if (!row) throw notFound();
  return row;
}

/** The people when none are given (§3.3): the recipe's own when its yield is in people, otherwise 2. */
export function recipeServings(r: RecipeInfo): number {
  if (r.yieldKind === "servings" && r.yieldValue !== null) {
    const n = Math.round(Number(r.yieldValue));
    if (Number.isFinite(n)) return Math.min(CALENDAR_LIMITS.servingsMax, Math.max(CALENDAR_LIMITS.servingsMin, n));
  }
  return 2;
}
