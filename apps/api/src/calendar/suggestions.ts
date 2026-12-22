import type { CalendarRule, CalendarSettings, CalendarSuggestionsResponse, MealSlot, Occasion } from "@boh/contracts";
import { effectiveIngredients, recipeVisibleInHouse, recipeVisibleTo, schema as s, type Database, type Tx } from "@boh/db";
import {
  addDays,
  isEmptyConstraints,
  planCalendarSuggestions,
  recipeCompatibility,
  splitTable,
  unionConstraints,
  zonedDate,
  type CalendarCandidate,
  type CompatibilityStatus,
  type HouseTableMember,
  type PantryExpiry,
  type RoomConstraintSet,
} from "@boh/domain";
import { and, asc, between, eq, inArray, isNotNull, isNull, ne, or, type SQL } from "drizzle-orm";
import { compatibilityData, dietaryConstraintsOf } from "../dietary/service.ts";
import { AppError, notFound } from "../http/errors.ts";
import { loadTable } from "../recommend/load.ts";
import { baseColumns, loadExtras, toSummary, type BaseRow } from "../routes/recipes.ts";
import { seasonalProduce } from "../routes/recommendations.ts";
import { eatenRecipeId } from "./leftovers.ts";
import { calendarPantry } from "./pantry.ts";
import { fishVersions } from "./rules.ts";
import { followNeeds, readNeeds } from "./table.ts";

/**
 * Suggestions for one place of a calendar (docs/algoritmi/calendario.md §4.1, §4.2, §14 step 5):
 * loads ready visible recipes (public + own in personal, public + shared in house), everyone at
 * the table (with their dietary union and taste profiles), recipes already present on that day (put,
 * or among the open options of a meal to be decided) or planned for the next two days, and confirmed pantry expiries relative to the meal's day.
 *
 * Privacy (§12, condivisione.md §7.1): dietary constraints of other members and guests are used
 * only to filter candidates on the server; `toSummary` receives only the caller's own `extras`, so
 * nobody else's allergies, avoided ingredients, ratings or favourites ever appear in the JSON.
 */

type CalendarRow = typeof s.calendars.$inferSelect;

interface SuggestionsInput {
  calendar: CalendarRow;
  settings: CalendarSettings;
  rules: readonly CalendarRule[];
  principalId: string;
  date: string;
  slot: MealSlot;
  draw: number;
  /** What was already shown in this round, when the caller keeps count of it. */
  seen?: readonly string[] | undefined;
  mealId?: string;
  now: Date;
  atMyHouseTables: SQL;
}

/**
 * Confirmed pantry expiries within [from, to + 3] for the meals of `from`…`to`, in the
 * calendar's pantry, plus required ingredient ids of candidate recipes when at least one expiring lot exists.
 */
export async function loadPantryExpiries(
  db: Database,
  calendar: CalendarRow,
  principalId: string,
  from: string,
  to: string,
  versionIds: string[],
): Promise<{ expiring: PantryExpiry[]; requiredByVersion: Map<string, string[]> }> {
  const requiredByVersion = new Map<string, string[]>();
  const pantryId = (await calendarPantry(db, principalId, calendar))?.id;
  if (!pantryId || versionIds.length === 0) return { expiring: [], requiredByVersion };

  const eff = effectiveIngredients(principalId);
  const lots = await db
    .select({ ingredientId: eff.id, name: eff.canonicalName, expiresOn: s.pantryLots.expiresOn })
    .from(s.pantryLots)
    .innerJoin(eff, eq(eff.sourceId, s.pantryLots.ingredientId))
    .where(
      and(
        eq(s.pantryLots.pantryId, pantryId),
        ne(s.pantryLots.quantityState, "absent"),
        isNotNull(s.pantryLots.expiresOn),
        between(s.pantryLots.expiresOn, from, addDays(to, 3)),
      ),
    );
  if (lots.length === 0) return { expiring: [], requiredByVersion };

  // Include accepted parent family ids so e.g. expiring «latte intero» matches a recipe using «latte».
  const lotIds = [...new Set(lots.map((l) => l.ingredientId))];
  const parents = await db
    .select({ id: s.ingredients.id, parentId: s.ingredients.parentId, accepted: s.ingredients.acceptedByParent })
    .from(s.ingredients)
    .where(and(inArray(s.ingredients.id, lotIds), isNotNull(s.ingredients.parentId)));
  const parentOf = new Map<string, string>();
  for (const p of parents) if (p.accepted && p.parentId) parentOf.set(p.id, p.parentId);

  const expiring: PantryExpiry[] = [];
  for (const l of lots) {
    if (!l.expiresOn) continue;
    expiring.push({ ingredientId: l.ingredientId, name: l.name, expiresOn: l.expiresOn });
    const parentId = parentOf.get(l.ingredientId);
    if (parentId) expiring.push({ ingredientId: parentId, lotIngredientId: l.ingredientId, name: l.name, expiresOn: l.expiresOn });
  }

  const lines = await db
    .select({ versionId: s.recipeIngredients.recipeVersionId, ingredientId: eff.id })
    .from(s.recipeIngredients)
    .innerJoin(eff, eq(eff.sourceId, s.recipeIngredients.ingredientId))
    .where(
      and(
        inArray(s.recipeIngredients.recipeVersionId, versionIds),
        eq(s.recipeIngredients.optional, false),
        isNull(s.recipeIngredients.alternativeGroup),
      ),
    );
  for (const line of lines) {
    const list = requiredByVersion.get(line.versionId) ?? [];
    list.push(line.ingredientId);
    requiredByVersion.set(line.versionId, list);
  }
  return { expiring, requiredByVersion };
}

/** The ready recipes this calendar may hold: public and one's own, or public and shared with the house. */
export async function candidateRows(db: Database | Tx, calendar: CalendarRow, principalId: string, ids?: readonly string[]): Promise<BaseRow[]> {
  if (ids?.length === 0) return [];
  return (await db
    .select(baseColumns)
    .from(s.recipes)
    .innerJoin(s.recipeVersions, eq(s.recipeVersions.id, s.recipes.currentVersionId))
    .innerJoin(s.recipeSources, eq(s.recipeSources.id, s.recipes.sourceId))
    .where(
      and(
        ids ? inArray(s.recipes.id, [...ids]) : undefined,
        eq(s.recipes.status, "ready"),
        calendar.houseId ? recipeVisibleInHouse(calendar.houseId) : recipeVisibleTo(principalId),
      ),
    )) as BaseRow[];
}

/** Everyone who is or was in the house, with their days, for `splitTable`. */
export async function houseTable(db: Database | Tx, houseId: string): Promise<Array<HouseTableMember & { principalId: string }>> {
  const rows = await db
    .select({
      id: s.houseMembers.id,
      principalId: s.houseMembers.principalId,
      state: s.houseMembers.state,
      joinedAt: s.houseMembers.joinedAt,
      leftAt: s.houseMembers.leftAt,
      removedAt: s.houseMembers.removedAt,
    })
    .from(s.houseMembers)
    .where(eq(s.houseMembers.houseId, houseId))
    .orderBy(asc(s.houseMembers.joinedAt), asc(s.houseMembers.id));
  return rows.map((r) => {
    const end = r.state === "left" ? r.leftAt : r.state === "removed" ? r.removedAt : null;
    return { id: r.id, principalId: r.principalId, joinedOn: zonedDate(r.joinedAt), leftOn: end ? zonedDate(end) : null };
  });
}

export interface TableNeeds {
  constraints: RoomConstraintSet;
  names: ReadonlyArray<{ id: string; name: string }>;
}

/** Each recipe version against the union of a table's needs. Stays on the server: only the outcome filters. */
export function statusForTable(compat: Awaited<ReturnType<typeof compatibilityData>>, needs: readonly TableNeeds[]): Map<string, CompatibilityStatus> {
  const union = unionConstraints(needs.map((n) => n.constraints));
  const out = new Map<string, CompatibilityStatus>();
  if (isEmptyConstraints(union)) return out;
  const excludedNames = [...new Map(needs.flatMap((n) => n.names.map((x) => [x.id, x.name] as const)))].map(([id, name]) => ({ id, name }));
  for (const [versionId, recipe] of compat) out.set(versionId, recipeCompatibility(recipe, union, { excludedNames }).status);
  return out;
}

export type RowCandidate = CalendarCandidate & { row: BaseRow };

export function toCandidates(
  rows: readonly BaseRow[],
  extras: Awaited<ReturnType<typeof loadExtras>>,
  produce: Awaited<ReturnType<typeof seasonalProduce>>,
  requiredByVersion: ReadonlyMap<string, string[]>,
  dietary: ReadonlyMap<string, CompatibilityStatus>,
  fish: ReadonlySet<string>,
): RowCandidate[] {
  return rows.map((row) => {
    const tags = extras.tags.get(row.versionId) ?? [];
    const categories = tags.filter((t) => t.type === "category").map((t) => t.slug);
    return {
      id: row.id,
      category: categories[0] ?? null,
      categories,
      totalMinutes: row.totalMinutes,
      occasions: tags.filter((t) => t.type === "occasion").map((t) => t.slug as Occasion),
      produce: produce.get(row.versionId) ?? [],
      dietary: dietary.get(row.versionId) ?? null,
      status: row.status,
      requiredIngredientIds: requiredByVersion.get(row.versionId),
      fish: fish.has(row.versionId),
      row,
    };
  });
}

export async function calendarSuggestions(db: Database, input: SuggestionsInput): Promise<CalendarSuggestionsResponse> {
  const { calendar, settings, rules, principalId, date, slot, draw, mealId, now, atMyHouseTables } = input;
  const today = zonedDate(now);

  // If `mealId` is given («Cambia»), verify it belongs to this calendar, is live, and matches `date` & `slot`.
  if (mealId) {
    const [meal] = await db
      .select({ id: s.meals.id, date: s.meals.date, slot: s.meals.slot })
      .from(s.meals)
      .where(and(eq(s.meals.id, mealId), eq(s.meals.calendarId, calendar.id), isNull(s.meals.deletedAt)));
    if (!meal) throw notFound();
    if (meal.date !== date || meal.slot !== slot) {
      throw new AppError(422, "VALIDATION_FAILED", "Il pasto indicato non corrisponde al giorno o al posto scelti.", {
        fieldErrors: { mealId: ["Il pasto indicato non corrisponde al giorno o al posto scelti."] },
      });
    }
  }

  // 1. Candidate recipes: ready only, visible in this calendar (public + own in personal;
  //    public + shared with the house in a house calendar, never unshared private recipes).
  const rows = await candidateRows(db, calendar, principalId);

  if (rows.length === 0) {
    return { date, slot, draw, hasMore: false, poolSize: 0, items: [], ruleExcludes: false };
  }

  // 2. Who is at the table: in personal only the caller; in a house, everyone in the house on
  //    `date` (`splitTable`, joined by `date` and not left before it), minus absences and plus
  //    guests when `mealId` is passed.
  let tablePrincipalIds: string[];
  const guestNeeds: Array<{ allergens: RoomConstraintSet["allergens"]; avoided: Array<{ id: string; name: string }> }> = [];

  if (!calendar.houseId) {
    tablePrincipalIds = [principalId];
  } else {
    const members = await houseTable(db, calendar.houseId);

    let absentSet = new Set<string>();
    if (mealId) {
      const [absences, guests] = await Promise.all([
        db.select({ memberId: s.mealAbsences.houseMemberId }).from(s.mealAbsences).where(eq(s.mealAbsences.mealId, mealId)),
        db.select({ needs: s.mealGuests.needs }).from(s.mealGuests).where(eq(s.mealGuests.mealId, mealId)),
      ]);
      absentSet = new Set(absences.map((a) => a.memberId));
      for (const needs of await followNeeds(db, guests.map((g) => readNeeds(g.needs)))) {
        if (needs) guestNeeds.push({ allergens: needs.allergens, avoided: needs.avoidedIngredients });
      }
    }
    tablePrincipalIds = splitTable(members, absentSet, date).present.map((m) => m.principalId);
  }

  const versionIds = rows.map((r) => r.versionId);

  // 3. Load extras (for the caller only), season, table tastes, planned meals (date..date+2), and pantry expiries.
  const inThisCalendar = calendar.houseId ? eq(s.meals.calendarId, calendar.id) : or(eq(s.meals.calendarId, calendar.id), atMyHouseTables);
  const [extras, produce, table, plannedRows, optionRows, pantryData, fish] = await Promise.all([
    loadExtras(db, rows, principalId),
    seasonalProduce(db, versionIds, principalId),
    loadTable(db, tablePrincipalIds, now),
    db
      .select({ date: s.meals.date, recipeId: eatenRecipeId })
      .from(s.meals)
      .innerJoin(s.calendars, eq(s.calendars.id, s.meals.calendarId))
      .where(
        and(
          inThisCalendar,
          isNull(s.meals.deletedAt),
          isNotNull(eatenRecipeId),
          between(s.meals.date, date, addDays(date, 2)),
        ),
      ),
    // The open options of that day's meals to be decided count as already there (calendario-proposte.md
    // §9.1). Not those of the next two days: nobody has chosen them yet.
    db
      .select({ recipeId: s.mealOptions.recipeId })
      .from(s.mealOptions)
      .innerJoin(s.meals, eq(s.meals.id, s.mealOptions.mealId))
      .innerJoin(s.calendars, eq(s.calendars.id, s.meals.calendarId))
      .where(and(inThisCalendar, isNull(s.meals.deletedAt), eq(s.meals.kind, "undecided"), eq(s.meals.date, date), eq(s.mealOptions.status, "open"), isNotNull(s.mealOptions.recipeId))),
    loadPantryExpiries(db, calendar, principalId, date, date, versionIds),
    fishVersions(db, principalId, rules, versionIds),
  ]);

  const alreadyPresent = new Set<string>();
  const plannedSoon = new Set<string>();
  for (const o of optionRows) if (o.recipeId) alreadyPresent.add(o.recipeId);
  for (const m of plannedRows) {
    if (!m.recipeId) continue;
    if (m.date === date) alreadyPresent.add(m.recipeId);
    else plannedSoon.add(m.recipeId);
  }

  // 4. Dietary union of everyone at the table (members + guests), evaluated on the server only.
  const dietaryStatus = new Map<string, CompatibilityStatus>();
  if (!calendar.houseId) {
    for (const [versionId, check] of extras.dietary) dietaryStatus.set(versionId, check.status);
  } else {
    const profiles = await Promise.all(tablePrincipalIds.map((pid) => dietaryConstraintsOf(db, pid)));
    const guests = guestNeeds.map((g) => ({ constraints: { diet: null, excludedIngredientIds: g.avoided.map((i) => i.id), allergens: g.allergens ?? [] }, names: g.avoided }));
    const needs = [...profiles.filter((p) => p !== null), ...guests];
    if (needs.some((n) => !isEmptyConstraints(n.constraints))) {
      for (const [v, status] of statusForTable(await compatibilityData(db, versionIds, principalId), needs)) dietaryStatus.set(v, status);
    }
  }

  const candidates = toCandidates(rows, extras, produce, pantryData.requiredByVersion, dietaryStatus, fish);

  const ownerId = calendar.houseId ?? calendar.ownerPrincipalId!;
  const plan = planCalendarSuggestions(candidates, {
    day: date,
    today,
    slot,
    ownerId,
    draw,
    seen: input.seen,
    table,
    alreadyPresent,
    plannedSoon,
    weekdayMaxMinutes: settings.weekdayMaxMinutes,
    rules,
    expiring: pantryData.expiring,
  });

  return {
    date,
    slot,
    draw,
    hasMore: plan.hasMore,
    poolSize: plan.poolSize,
    items: plan.picks.map((p) => ({
      recipe: toSummary(p.candidate.row, extras, principalId),
      reason: p.reason,
    })),
    ruleExcludes: plan.ruleExcludes,
  };
}
