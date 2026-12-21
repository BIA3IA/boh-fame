import type { CalendarSettings, CalendarSuggestionsResponse, MealSlot, Occasion } from "@boh/contracts";
import { effectiveIngredients, recipeVisibleInHouse, recipeVisibleTo, schema as s, type Database } from "@boh/db";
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
 * Default pantry of the calendar until step 7 adds `calendars.pantry_id` (calendario.md §9.2):
 * the house's only pantry for a house calendar, or the user's only personal pantry for «Mie».
 */
async function defaultPantryId(db: Database, calendar: CalendarRow, principalId: string): Promise<string | null> {
  const rows = await db
    .select({ id: s.pantries.id })
    .from(s.pantries)
    .where(calendar.houseId ? eq(s.pantries.houseId, calendar.houseId) : eq(s.pantries.ownerPrincipalId, principalId))
    .limit(2);
  return rows.length === 1 ? rows[0]!.id : null;
}

/**
 * Confirmed pantry expiries within [date, date + 3] for the calendar's pantry, plus required
 * ingredient ids of candidate recipes when at least one expiring lot exists.
 */
async function loadPantryExpiries(
  db: Database,
  calendar: CalendarRow,
  principalId: string,
  date: string,
  versionIds: string[],
): Promise<{ expiring: PantryExpiry[]; requiredByVersion: Map<string, string[]> }> {
  const requiredByVersion = new Map<string, string[]>();
  const pantryId = await defaultPantryId(db, calendar, principalId);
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
        between(s.pantryLots.expiresOn, date, addDays(date, 3)),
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
    if (parentId) expiring.push({ ingredientId: parentId, name: l.name, expiresOn: l.expiresOn });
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

export async function calendarSuggestions(db: Database, input: SuggestionsInput): Promise<CalendarSuggestionsResponse> {
  const { calendar, settings, principalId, date, slot, draw, mealId, now, atMyHouseTables } = input;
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
  const rows = (await db
    .select(baseColumns)
    .from(s.recipes)
    .innerJoin(s.recipeVersions, eq(s.recipeVersions.id, s.recipes.currentVersionId))
    .innerJoin(s.recipeSources, eq(s.recipeSources.id, s.recipes.sourceId))
    .where(and(eq(s.recipes.status, "ready"), calendar.houseId ? recipeVisibleInHouse(calendar.houseId) : recipeVisibleTo(principalId)))) as BaseRow[];

  if (rows.length === 0) {
    return { date, slot, draw, hasMore: false, poolSize: 0, items: [] };
  }

  // 2. Who is at the table: in personal only the caller; in a house, everyone in the house on
  //    `date` (`splitTable`, joined by `date` and not left before it), minus absences and plus
  //    guests when `mealId` is passed.
  let tablePrincipalIds: string[];
  const guestNeeds: Array<{ allergens: RoomConstraintSet["allergens"]; avoided: Array<{ id: string; name: string }> }> = [];

  if (!calendar.houseId) {
    tablePrincipalIds = [principalId];
  } else {
    const memberRows = await db
      .select({
        id: s.houseMembers.id,
        principalId: s.houseMembers.principalId,
        state: s.houseMembers.state,
        joinedAt: s.houseMembers.joinedAt,
        leftAt: s.houseMembers.leftAt,
        removedAt: s.houseMembers.removedAt,
      })
      .from(s.houseMembers)
      .where(eq(s.houseMembers.houseId, calendar.houseId))
      .orderBy(asc(s.houseMembers.joinedAt), asc(s.houseMembers.id));

    type MemberEntry = HouseTableMember & { principalId: string };
    const mapped: MemberEntry[] = memberRows.map((r) => {
      const end = r.state === "left" ? r.leftAt : r.state === "removed" ? r.removedAt : null;
      return { id: r.id, principalId: r.principalId, joinedOn: zonedDate(r.joinedAt), leftOn: end ? zonedDate(end) : null };
    });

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
    tablePrincipalIds = splitTable(mapped, absentSet, date).present.map((m) => m.principalId);
  }

  const versionIds = rows.map((r) => r.versionId);

  // 3. Load extras (for the caller only), season, table tastes, planned meals (date..date+2), and pantry expiries.
  const inThisCalendar = calendar.houseId ? eq(s.meals.calendarId, calendar.id) : or(eq(s.meals.calendarId, calendar.id), atMyHouseTables);
  const [extras, produce, table, plannedRows, optionRows, pantryData] = await Promise.all([
    loadExtras(db, rows, principalId),
    seasonalProduce(db, versionIds, principalId),
    loadTable(db, tablePrincipalIds, now),
    db
      .select({ date: s.meals.date, recipeId: s.meals.recipeId })
      .from(s.meals)
      .innerJoin(s.calendars, eq(s.calendars.id, s.meals.calendarId))
      .where(
        and(
          inThisCalendar,
          isNull(s.meals.deletedAt),
          isNotNull(s.meals.recipeId),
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
    loadPantryExpiries(db, calendar, principalId, date, versionIds),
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
    const sets: RoomConstraintSet[] = [];
    const nameMap = new Map<string, string>();
    const profiles = await Promise.all(tablePrincipalIds.map((pid) => dietaryConstraintsOf(db, pid)));
    for (const p of profiles) {
      if (!p) continue;
      sets.push(p.constraints);
      for (const n of p.names) nameMap.set(n.id, n.name);
    }
    for (const g of guestNeeds) {
      sets.push({ diet: null, excludedIngredientIds: g.avoided.map((i) => i.id), allergens: g.allergens ?? [] });
      for (const n of g.avoided) nameMap.set(n.id, n.name);
    }
    const union = unionConstraints(sets);
    if (!isEmptyConstraints(union)) {
      const compat = await compatibilityData(db, versionIds, principalId);
      const excludedNames = [...nameMap.entries()].map(([id, name]) => ({ id, name }));
      for (const [v, recipe] of compat) {
        dietaryStatus.set(v, recipeCompatibility(recipe, union, { excludedNames }).status);
      }
    }
  }

  type Cand = CalendarCandidate & { row: BaseRow };
  const candidates: Cand[] = rows.map((row) => {
    const tags = extras.tags.get(row.versionId) ?? [];
    const categories = tags.filter((t) => t.type === "category").map((t) => t.slug);
    return {
      id: row.id,
      category: categories[0] ?? null,
      categories,
      totalMinutes: row.totalMinutes,
      occasions: tags.filter((t) => t.type === "occasion").map((t) => t.slug as Occasion),
      produce: produce.get(row.versionId) ?? [],
      dietary: dietaryStatus.get(row.versionId) ?? null,
      status: row.status,
      requiredIngredientIds: pantryData.requiredByVersion.get(row.versionId),
      row,
    };
  });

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
  };
}
