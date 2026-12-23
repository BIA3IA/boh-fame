import type { z } from "zod";
import type { CalendarRule, CalendarFillPreview, CalendarFillPreviewRequest, CalendarFillRequest, CalendarFillResult, MealSlot } from "@boh/contracts";
import { CALENDAR_LIMITS } from "@boh/contracts";
import { schema as s, type Database, type Tx } from "@boh/db";
import { addDays, compareMeals, daysFrom, isEmptyConstraints, mondayOf, planCalendarFill, splitTable, tableSizeOn, zonedDate, type CompatibilityStatus, type FilledMeal, type TasteProfile } from "@boh/domain";
import { and, asc, between, eq, isNull, or, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { compatibilityData, dietaryConstraintsOf } from "../dietary/service.ts";
import { loadTable } from "../recommend/load.ts";
import { loadExtras, toSummary } from "../routes/recipes.ts";
import { seasonalProduce } from "../routes/recommendations.ts";
import { holdRecipes } from "../transaction.ts";
import { eatenRecipeId } from "./leftovers.ts";
import { recipeServings, type CalendarRow } from "./access.ts";
import { fishVersions } from "./rules.ts";
import { candidateRows, houseTable, loadPantryExpiries, statusForTable, toCandidates, type TableNeeds } from "./suggestions.ts";

/**
 * «Riempi i giorni vuoti» (docs/algoritmi/calendario.md §4.3, §14 step 8). The preview loads once
 * what the suggestions of a place load, for all the days together, and the domain draws
 * (`planCalendarFill`). Saving trusts nothing of the preview: under the calendar's lock it looks
 * again at which places are empty and at each recipe.
 *
 * Privacy (§12): the needs of who is at the table stay here; an answer says at most that a recipe
 * doesn't suit the table, never whom or why.
 */

type Db = Database | Tx;
const author = alias(s.houseMembers, "fill_author");

/**
 * The live meals of some days that hold a place of this calendar: its own, of any kind (to be
 * decided, skipped and cooked ones too), and in the personal one the house meals I am at the
 * table of: that evening I already eat there.
 */
async function mealsHoldingPlaces(db: Db, calendar: CalendarRow, atMyHouseTables: SQL, from: string, to: string) {
  return db
    .select({
      date: s.meals.date,
      slot: s.meals.slot,
      kind: s.meals.kind,
      recipeId: eatenRecipeId,
      calendarId: s.meals.calendarId,
      cookedAt: s.meals.cookedAt,
      skippedAt: s.meals.skippedAt,
      createdBy: s.meals.createdByPrincipalId,
      authorName: author.displayName,
    })
    .from(s.meals)
    .innerJoin(s.calendars, eq(s.calendars.id, s.meals.calendarId))
    .leftJoin(author, and(eq(author.houseId, s.calendars.houseId), eq(author.principalId, s.meals.createdByPrincipalId)))
    .where(and(calendar.houseId ? eq(s.meals.calendarId, calendar.id) : or(eq(s.meals.calendarId, calendar.id), atMyHouseTables), isNull(s.meals.deletedAt), between(s.meals.date, from, to)))
    .orderBy(asc(s.meals.date), asc(s.meals.position), asc(s.meals.createdAt), asc(s.meals.id));
}

const placeKey = (p: { date: string; slot: MealSlot }) => `${p.date} ${p.slot}`;

/**
 * Who is at the table each day, and how each recipe version stands with their needs. In a house
 * the table changes as people join and leave, so days with the same people share one answer.
 */
async function tablesOf(db: Db, calendar: CalendarRow, principalId: string, dates: readonly string[], versionIds: string[]) {
  const members = calendar.houseId ? await houseTable(db, calendar.houseId) : null;
  const peopleOn = new Map([...new Set(dates)].map((date) => [date, members ? splitTable(members, new Set(), date).present.map((m) => m.principalId) : [principalId]]));
  const people = [...new Set([...peopleOn.values()].flat())];
  const needs = new Map<string, TableNeeds>();
  for (const person of people) {
    const profile = await dietaryConstraintsOf(db, person);
    if (profile && !isEmptyConstraints(profile.constraints)) needs.set(person, profile);
  }
  const compat = needs.size > 0 ? await compatibilityData(db, versionIds, principalId) : null;
  const known = new Map<string, Map<string, CompatibilityStatus>>();
  const statusOn = (date: string): Map<string, CompatibilityStatus> => {
    const present = peopleOn.get(date) ?? [];
    const key = present.join(" ");
    let status = known.get(key);
    if (!status) known.set(key, (status = compat ? statusForTable(compat, present.flatMap((p) => needs.get(p) ?? [])) : new Map()));
    return status;
  };
  return { people, peopleOn, statusOn, sizeOn: (date: string) => (members ? Math.min(CALENDAR_LIMITS.servingsMax, tableSizeOn(members, date)) : 0) };
}

interface PreviewInput {
  calendar: CalendarRow;
  weekdayMaxMinutes: number | null;
  rules: readonly CalendarRule[];
  principalId: string;
  request: z.output<typeof CalendarFillPreviewRequest>;
  now: Date;
  atMyHouseTables: SQL;
}

export async function previewFill(db: Database, input: PreviewInput): Promise<CalendarFillPreview> {
  const { calendar, principalId, request, now, atMyHouseTables } = input;
  const { from, to, regenerate } = request;
  // Whole weeks, for «once a week», and two days around them, for what is just before or after.
  const around = await mealsHoldingPlaces(db, calendar, atMyHouseTables, addDays(mondayOf(from), -2), addDays(mondayOf(to), 8));
  const taken = new Set(around.map(placeKey));
  const asked = regenerate ? [{ date: regenerate.date, slot: regenerate.slot }] : daysFrom(from, to).flatMap((date) => [...new Set(request.slots)].map((slot) => ({ date, slot })));
  const empty = asked.filter((p) => !taken.has(placeKey(p)));
  if (empty.length === 0) return { places: [] };

  const rows = await candidateRows(db, calendar, principalId);
  const versionIds = rows.map((r) => r.versionId);
  // A meal to be decided holds its place, but nobody knows yet which recipe wins: its options
  // don't count for variety (calendario-proposte.md §9.2).
  // Leftovers are the dish of the meal they come from, and take nothing from the pantry (§5).
  // A meal of the past never marked as cooked says nothing of what is still in the pantry.
  const today = zonedDate(now);
  const placed: FilledMeal[] = around.flatMap((m) =>
    m.recipeId && (m.kind === "recipe" || m.kind === "leftovers") ? [{ day: m.date, slot: m.slot, recipeId: m.recipeId, usesPantry: m.kind === "recipe" && m.calendarId === calendar.id && m.date >= today && !m.cookedAt && !m.skippedAt }] : [],
  );
  for (const k of regenerate?.kept ?? []) if (!taken.has(placeKey(k)) && !(k.date === regenerate!.date && k.slot === regenerate!.slot)) placed.push({ day: k.date, slot: k.slot, recipeId: k.recipeId, proposed: true });

  const [extras, produce, pantry, tables, fish] = await Promise.all([
    loadExtras(db, rows, principalId),
    seasonalProduce(db, versionIds, principalId),
    loadPantryExpiries(db, calendar, principalId, from, to, versionIds),
    // The table of a kept proposal's day counts too: is that recipe new for who is there?
    tablesOf(db, calendar, principalId, [...empty, ...(regenerate?.kept ?? [])].map((p) => p.date), versionIds),
    fishVersions(db, principalId, input.rules, versionIds),
  ]);
  const profiles = await loadTable(db, tables.people, now);
  const profileOf = new Map<string, TasteProfile>(tables.people.map((p, i) => [p, profiles[i]!]));
  const tableOn = new Map([...tables.peopleOn].map(([date, present]) => [date, present.map((p) => profileOf.get(p)!)]));

  const plan = planCalendarFill(toCandidates(rows, extras, produce, pantry.requiredByVersion, new Map(), fish), {
    places: empty.map((p) => ({ day: p.date, slot: p.slot })),
    placed,
    ownerId: calendar.houseId ?? calendar.ownerPrincipalId!,
    today,
    tableOn: (day) => tableOn.get(day) ?? [],
    dietaryOn: (day, c) => tables.statusOn(day).get(c.row.versionId) ?? null,
    weekdayMaxMinutes: regenerate?.anyTime ? null : input.weekdayMaxMinutes,
    rules: input.rules,
    expiring: pantry.expiring,
    step: regenerate?.step ?? 0,
    seen: regenerate?.seen ?? [],
  });
  return {
    places: plan.map((p) => ({
      date: p.day,
      slot: p.slot,
      suggestion: p.pick ? { recipe: toSummary(p.pick.candidate.row, extras, principalId), reason: p.pick.reason } : null,
      longerExist: p.longerExist,
      ruleExcludes: p.ruleExcludes,
    })),
  };
}

interface FillInput {
  calendar: CalendarRow;
  principalId: string;
  items: z.output<typeof CalendarFillRequest>["items"];
  atMyHouseTables: SQL;
}

/** Inside the caller's transaction, with the calendar locked. */
export async function fillCalendar(tx: Tx, { calendar, principalId, items, atMyHouseTables }: FillInput): Promise<CalendarFillResult> {
  const inOrder = [...items].sort((a, b) => compareMeals({ ...a, position: 0 }, { ...b, position: 0 }));
  const dates = inOrder.map((i) => i.date);
  const holders = new Map<string, Awaited<ReturnType<typeof mealsHoldingPlaces>>[number]>();
  for (const m of await mealsHoldingPlaces(tx, calendar, atMyHouseTables, dates[0]!, dates.at(-1)!)) if (!holders.has(placeKey(m))) holders.set(placeKey(m), m);

  const recipeIds = [...new Set(inOrder.map((i) => i.recipeId))];
  await holdRecipes(tx, recipeIds);
  const rows = new Map((await candidateRows(tx, calendar, principalId, recipeIds)).map((r) => [r.id, r]));
  const tables = await tablesOf(tx, calendar, principalId, dates, [...rows.values()].map((r) => r.versionId));

  const skipped: CalendarFillResult["skipped"] = [];
  const values: Array<typeof s.meals.$inferInsert & { date: string; slot: MealSlot }> = [];
  for (const { date, slot, recipeId, servings } of inOrder) {
    const holder = holders.get(placeKey({ date, slot }));
    const recipe = rows.get(recipeId);
    const status = recipe ? tables.statusOn(date).get(recipe.versionId) : undefined;
    if (holder) skipped.push({ date, slot, reason: "occupied", by: holder.createdBy !== principalId ? holder.authorName : null });
    else if (!recipe) skipped.push({ date, slot, reason: "gone", by: null });
    else if (status === "incompatible" || status === "unverified") skipped.push({ date, slot, reason: "not_for_table", by: null });
    else {
      values.push({
        calendarId: calendar.id,
        date,
        slot,
        position: 0,
        kind: "recipe",
        recipeId,
        title: recipe.title,
        // As for a meal put by hand (§3.3): in a house, no number means «follow who is at the table».
        servings: servings ?? (tables.sizeOn(date) || recipeServings(recipe)),
        servingsFollowTable: calendar.houseId !== null && servings === null,
        createdByPrincipalId: principalId,
        updatedByPrincipalId: principalId,
      });
    }
  }
  const created = values.length ? await tx.insert(s.meals).values(values).returning({ mealId: s.meals.id, date: s.meals.date, slot: s.meals.slot }) : [];
  return { created, skipped };
}
