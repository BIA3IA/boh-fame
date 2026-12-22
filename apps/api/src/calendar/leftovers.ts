import type { Meal, MealSlot } from "@boh/contracts";
import { CALENDAR_LIMITS } from "@boh/contracts";
import { schema as s, type Database, type Tx } from "@boh/db";
import { countedLeftovers, leftoversPlaceProblem, leftoversProblem, leftoversTitle, peopleToCookFor } from "@boh/domain";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { AppError } from "../http/errors.ts";
import { recipeAllowedIn } from "./access.ts";

/**
 * «Avanzi» (docs/algoritmi/calendario.md §5): the meal some leftovers come from, and the leftovers a
 * meal is cooked for. `leftovers_of_meal_id` is read only on `kind = 'leftovers'`, and only within one
 * calendar. The caller has already checked the access to the meals.
 */

type Db = Database | Tx;
type MealRow = typeof s.meals.$inferSelect;
type OriginState = Pick<MealRow, "id" | "date" | "slot" | "kind" | "servings" | "cookedServings" | "cookedAt" | "skippedAt">;
export type Counted = { id: string; date: string; slot: MealSlot; position: number; servings: number };

const invalid = (field: string, message: string) => new AppError(422, "VALIDATION_FAILED", message, { fieldErrors: { [field]: [message] } });

const stateOf = (m: Pick<MealRow, "date" | "slot" | "kind" | "skippedAt">) => ({ date: m.date, slot: m.slot, kind: m.kind, skipped: m.skippedAt !== null });

/** The live leftovers each of these meals is cooked for too (§5); a meal without any is not there. */
export async function leftoversCounted(db: Db, origins: readonly OriginState[]): Promise<Map<string, Counted[]>> {
  const out = new Map<string, Counted[]>();
  const recipes = new Map(origins.filter((m) => m.kind === "recipe").map((m) => [m.id, m]));
  if (recipes.size === 0) return out;
  const rows = await db
    .select({ originId: s.meals.leftoversOfMealId, id: s.meals.id, date: s.meals.date, slot: s.meals.slot, position: s.meals.position, servings: s.meals.servings })
    .from(s.meals)
    .where(and(inArray(s.meals.leftoversOfMealId, [...recipes.keys()]), eq(s.meals.kind, "leftovers"), isNull(s.meals.deletedAt)));
  for (const [id, m] of recipes) {
    const mine = rows.filter((r) => r.originId === id).map(({ originId: _, servings, ...r }) => ({ ...r, servings: servings! }));
    const counted = countedLeftovers(stateOf(m), mine);
    if (counted.length) out.set(id, counted);
  }
  return out;
}

/** Which of these leftovers their meal still cooks for (§8.1); whether it is bought is up to the shopping. */
export async function leftoversOfLiveMeals(db: Db, meals: readonly MealRow[]): Promise<Set<string>> {
  const left = meals.filter((m) => m.kind === "leftovers" && m.leftoversOfMealId);
  if (left.length === 0) return new Set();
  const rows = await db.select().from(s.meals).where(and(inArray(s.meals.id, [...new Set(left.map((m) => m.leftoversOfMealId!))]), isNull(s.meals.deletedAt)));
  const byId = new Map(rows.map((m) => [m.id, stateOf(m)]));
  return new Set(left.filter((m) => leftoversProblem(m, byId.get(m.leftoversOfMealId!) ?? null) === null).map((m) => m.id));
}

/** The people a meal buys and cooks for: with its leftovers or, once cooked, those it was cooked for. */
export const cookForOf = (m: Pick<OriginState, "servings" | "cookedServings" | "cookedAt">, counted: readonly Counted[] = []): number | null =>
  peopleToCookFor({ servings: m.servings, cookedServings: m.cookedAt ? m.cookedServings : null }, counted);

/** The live origins of some leftovers, by the id of the leftovers, with the title one reads there (§3.3). */
async function originsOf(db: Db, principalId: string, left: readonly MealRow[]) {
  const wanted = left.filter((m) => m.kind === "leftovers" && m.leftoversOfMealId);
  if (wanted.length === 0) return new Map<string, { meal: MealRow; title: string; available: boolean }>();
  const rows = await db
    .select({ meal: s.meals, current: s.recipeVersions.title })
    .from(s.meals)
    .innerJoin(s.calendars, eq(s.calendars.id, s.meals.calendarId))
    .leftJoin(s.recipes, and(eq(s.recipes.id, s.meals.recipeId), recipeAllowedIn(principalId)))
    .leftJoin(s.recipeVersions, eq(s.recipeVersions.id, sql`case when ${s.recipes.id} is not null then coalesce(${s.meals.cookedRecipeVersionId}, ${s.recipes.currentVersionId}) end`))
    .where(and(inArray(s.meals.id, [...new Set(wanted.map((m) => m.leftoversOfMealId!))]), isNull(s.meals.deletedAt)));
  const byId = new Map(rows.map((r) => [r.meal.id, { meal: r.meal, title: r.current ?? r.meal.title, available: r.current !== null }]));
  return new Map(
    wanted.flatMap((m) => {
      const o = byId.get(m.leftoversOfMealId!);
      return o && o.meal.calendarId === m.calendarId ? [[m.id, o] as const] : [];
    }),
  );
}

/**
 * What one eats at a meal, for the variety of the proposals: its recipe or, for leftovers, the one of the
 * meal they come from. A query on `meals` joined with another table, so that its columns keep their name.
 */
export const eatenRecipeId = sql<string | null>`case when ${s.meals.kind} = 'leftovers'
  then (select o.recipe_id from meals o where o.id = ${s.meals.leftoversOfMealId} and o.deleted_at is null and o.kind = 'recipe')
  else ${s.meals.recipeId} end`;

/** What the page says about leftovers, on both sides (A.5). */
export async function loadLeftovers(db: Db, principalId: string, meals: readonly MealRow[]) {
  const origins = await originsOf(db, principalId, meals);
  const counted = await leftoversCounted(db, meals);
  return (m: MealRow): Pick<Meal, "leftoversOf" | "leftoversProblem" | "leftovers" | "cookFor"> & { title?: string } => {
    if (m.kind === "recipe") {
      const mine = counted.get(m.id) ?? [];
      return { leftoversOf: null, leftoversProblem: null, leftovers: mine.map(({ position: _, ...l }) => l), cookFor: cookForOf(m, mine) };
    }
    if (m.kind !== "leftovers") return { leftoversOf: null, leftoversProblem: null, leftovers: [], cookFor: null };
    const origin = origins.get(m.id) ?? null;
    const problem = leftoversProblem(m, origin && stateOf(origin.meal));
    return {
      leftoversOf: origin && problem !== "gone" ? { id: origin.meal.id, date: origin.meal.date, slot: origin.meal.slot, title: origin.title, cooked: origin.meal.cookedAt !== null, available: origin.available } : null,
      leftoversProblem: problem,
      leftovers: [],
      cookFor: null,
      // They are called after what their meal is now; without it, as it was last.
      ...(origin?.meal.kind === "recipe" ? { title: leftoversTitle(origin.title) } : {}),
    };
  };
}

/** The meal chosen for some leftovers, in the locked calendar, checked against where they go (§5). */
export async function requireOrigin(tx: Tx, principalId: string, calendarId: string, originId: string, place: { date: string; slot: MealSlot }): Promise<{ id: string; title: string }> {
  const [row] = await tx
    .select({ meal: s.meals, current: s.recipeVersions.title })
    .from(s.meals)
    .innerJoin(s.calendars, eq(s.calendars.id, s.meals.calendarId))
    .leftJoin(s.recipes, and(eq(s.recipes.id, s.meals.recipeId), recipeAllowedIn(principalId)))
    .leftJoin(s.recipeVersions, eq(s.recipeVersions.id, s.recipes.currentVersionId))
    .where(and(eq(s.meals.id, originId), eq(s.meals.calendarId, calendarId), isNull(s.meals.deletedAt)));
  if (!row) throw new AppError(404, "NOT_FOUND", "Il pasto d'origine non c'è più.");
  const { meal, current } = row;
  if (meal.kind === "undecided") throw new AppError(409, "MEAL_UNDECIDED", "Il pasto d'origine è ancora da decidere: scegli prima cosa si mangia.");
  if (meal.kind !== "recipe") throw invalid("leftoversOfMealId", "Gli avanzi vengono da un pasto con una ricetta.");
  if (meal.skippedAt) throw invalid("leftoversOfMealId", "Il pasto d'origine è saltato: non ci sono avanzi.");
  // Cooked, what is in the pot is there whatever became of the recipe.
  if (current === null && !meal.cookedAt) throw invalid("leftoversOfMealId", "La ricetta del pasto d'origine non è più disponibile.");
  const problem = leftoversPlaceProblem(place, meal);
  if (problem === "after") throw invalid("date", "Gli avanzi si mangiano dopo il pasto d'origine.");
  if (problem === "too_far") throw invalid("date", `Gli avanzi si mettono al massimo ${CALENDAR_LIMITS.leftoversDays} giorni dopo il pasto d'origine.`);
  return { id: meal.id, title: leftoversTitle(current ?? meal.title) };
}

/**
 * Before a meal goes away (deleted, back to be decided), its leftovers keep the name they have now:
 * later there may be nobody to ask. It isn't an edit of theirs: their version stays.
 */
export async function keepLeftoversTitle(tx: Tx, principalId: string, meal: MealRow) {
  if (meal.kind !== "recipe") return;
  const left = await tx.select().from(s.meals).where(and(eq(s.meals.leftoversOfMealId, meal.id), eq(s.meals.kind, "leftovers")));
  const [first] = left;
  if (!first) return;
  const title = (await originsOf(tx, principalId, [first])).get(first.id)?.title;
  if (title) await tx.update(s.meals).set({ title: leftoversTitle(title) }).where(inArray(s.meals.id, left.map((l) => l.id)));
}
