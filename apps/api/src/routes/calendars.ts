import { createHash } from "node:crypto";
import {
  CALENDAR_LIMITS,
  CalendarDaysQuery,
  CalendarFillPreviewRequest,
  CalendarFillRequest,
  CalendarPatch,
  CalendarRulePut,
  CalendarSettings,
  CalendarSuggestionsRequest,
  MealCopy,
  MealCreate,
  MealGuestCreate,
  MealSwap,
  MealTablePut,
  MealUpdate,
  type Category,
  type CalendarDays,
  type CalendarRule,
  type CalendarRules,
  type CalendarSummary,
  type Meal,
  type MealSlot,
} from "@boh/contracts";
import { loadEffectiveIngredients, recipeVisibleInHouse, recipeVisibleTo, schema as s, type Database, type Tx } from "@boh/db";
import { atTableOn, commentsOpenOn, compareMeals, daysBetween, daysFrom, inWriteWindow, placeInSlot, readRangeProblem, skippingOpenOn, slotHasRoom, tableSizeOn, unreadFloor, writeWindow, zonedDate } from "@boh/domain";
import { and, asc, between, eq, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { Hono, type Context } from "hono";
import { calendarVisible, memberRef, recipeAllowedIn, recipeServings, visibleRecipe, type CalendarRow, type RecipeInfo } from "../calendar/access.ts";
import { commentCountSql, commentUnreadSql, lastComment, lastCommentSql, noteMealChange, undecidedByHouse, withoutLastComment } from "../calendar/comments.ts";
import { CLEAR_DECISION, deadlineOfRound, exportOptions, holdOpenRecipes, holdOptionRecipes, loadMealChoices, optionsToCopy, startVote, resolveOption, UNDECIDED_TITLE, type NewOption } from "../calendar/options.ts";
import { closeDueVotes, closeIfDue } from "../calendar/deadline.ts";
import { assertCookingOpen } from "../calendar/cooked.ts";
import { fillCalendar, previewFill } from "../calendar/fill.ts";
import { exportDraws } from "../calendar/draws.ts";
import { calendarPantry, PANTRY_LEFT_HOUSE, requireCalendarPantry } from "../calendar/pantry.ts";
import { deleteRule, loadRules, putRule } from "../calendar/rules.ts";
import { calendarSuggestions } from "../calendar/suggestions.ts";
import { keepLeftoversTitle, loadLeftovers, requireOrigin } from "../calendar/leftovers.ts";
import { loadTables, syncTableServings } from "../calendar/table.ts";
import { chosenDeadline, moveDeadline, noDeadlineHere, setDeadline } from "../calendar/votes.ts";
import { listsOfMeals } from "../lists/week-meals.ts";
import { AppError, notFound, zodFieldErrors } from "../http/errors.ts";
import type { AppEnv } from "../http/env.ts";
import { jsonBody, uuidParam } from "../http/validate.ts";
import { withIdempotency } from "../security/idempotency.ts";
import { enforceLimit, LIMITS } from "../security/rate-limit.ts";
import { requireAccount } from "../security/session.ts";
import { holdRecipes, inTransaction } from "../transaction.ts";

/**
 * The calendar (docs/algoritmi/calendario.md). Step 1: the personal calendar; step 2: the
 * house calendars, which every active member reads and changes (condivisione.md §6.1), and
 * the house meals shown read-only in the personal one (§3.1), table and guest needs (§6),
 * comments and their counters (§7), and system lines on moving or replacing a meal.
 * Every query reaches a meal through its calendar and the access filter below, so an id
 * of someone else's calendar or meal, or of a house one left, answers 404 like one that
 * does not exist (§12). Every write locks the calendar row first, then checks (three per
 * place, the window of the days), then writes (A.4): two people adding the third meal at
 * once can't both win.
 */

export { calendarVisible, type CalendarRow } from "../calendar/access.ts";

type Db = Database | Tx;
type MealRow = typeof s.meals.$inferSelect;

export const nowOf = (c: { get: (k: "deps") => { now?: () => Date } }) => c.get("deps").now?.() ?? new Date();

const slotFull = () => new AppError(409, "SLOT_FULL", "Il posto è pieno: ci sono già tre pasti.");
const isUndecided = (meal: { kind: string }) => meal.kind === "undecided";
const mealUndecided = () =>
  new AppError(409, "MEAL_UNDECIDED", "Questo pasto è ancora da decidere: scegli un'opzione o aggiungine una.");
/** What was cooked stays what and when it was (§4.4): only its note, its comments and its order in the place change. */
const mealCooked = async (db: Db, principalId: string, meal: MealRow, now: Date) =>
  new AppError(409, "MEAL_COOKED", meal.kind === "leftovers" ? "Questi avanzi sono già mangiati: per cambiarli segna prima che non li avete mangiati." : "Questo pasto è già cucinato: per cambiarlo segnalo prima come non cucinato.", {
    currentVersion: meal.version,
    details: { meal: await loadMeal(db, principalId, meal.id, now) },
  });
/** Deciding is about what will be eaten: a past day gets its recipe or text directly (calendario-proposte.md §3.4). */
function assertDecidable(date: string, today: string) {
  if (date < today) throw invalid("date", "Un pasto da decidere si mette da oggi in poi.");
}
const dateOutOfRange = () =>
  new AppError(422, "DATE_OUT_OF_RANGE", `Il calendario si cambia da ${CALENDAR_LIMITS.writeDaysBack} giorni fa a ${CALENDAR_LIMITS.writeDaysAhead} giorni da oggi.`);
const invalid = (field: string, message: string) => new AppError(422, "VALIDATION_FAILED", message, { fieldErrors: { [field]: [message] } });

const cutTo = (text: string, max: number) => (text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`);

function readSettings(raw: unknown): CalendarSummary["settings"] {
  const parsed = CalendarSettings.safeParse(raw);
  return parsed.success ? parsed.data : { pinnedSlots: [], weekdayMaxMinutes: null };
}

const toSummary = (row: CalendarRow, houseName: string | null, pantry: CalendarSummary["pantry"], rules: CalendarRule[]): CalendarSummary => ({
  id: row.id,
  owner: row.houseId ? { kind: "house", houseId: row.houseId, houseName: houseName ?? "" } : { kind: "me" },
  settings: readSettings(row.settings),
  rules,
  pantry,
  pantryNotice: pantry === null && row.notice === PANTRY_LEFT_HOUSE ? "left_house" : null,
  version: row.version,
});

async function summaryOf(db: Db, principalId: string, row: CalendarRow): Promise<CalendarSummary> {
  const pantry = await calendarPantry(db, principalId, row);
  const rules = await loadRules(db, row.id);
  if (!row.houseId) return toSummary(row, null, pantry, rules);
  const [house] = await db.select({ name: s.houses.name }).from(s.houses).where(eq(s.houses.id, row.houseId));
  return toSummary(row, house?.name ?? null, pantry, rules);
}

export async function requireCalendar(db: Db, principalId: string, id: string, lock = false): Promise<CalendarRow> {
  const q = db.select().from(s.calendars).where(and(eq(s.calendars.id, id), calendarVisible(principalId)));
  const [row] = lock ? await q.for("update") : await q;
  if (!row) throw notFound();
  // Whoever held it may have taken this person out of the house: looked at again, now that it's ours.
  return lock ? requireCalendar(db, principalId, id) : row;
}

/**
 * A live meal and its calendar, locked: the calendar row first (the lock every write takes),
 * then the meal read again under it. `withDeleted` for «Annulla».
 */
export async function lockMeal(tx: Tx, principalId: string, mealId: string, withDeleted = false): Promise<{ meal: MealRow; calendar: CalendarRow }> {
  const [found] = await tx
    .select({ calendarId: s.meals.calendarId })
    .from(s.meals)
    .innerJoin(s.calendars, eq(s.calendars.id, s.meals.calendarId))
    .where(and(eq(s.meals.id, mealId), calendarVisible(principalId)));
  if (!found) throw notFound();
  const calendar = await requireCalendar(tx, principalId, found.calendarId, true);
  const [meal] = await tx.select().from(s.meals).where(and(eq(s.meals.id, mealId), eq(s.meals.calendarId, calendar.id)));
  if (!meal || (!withDeleted && meal.deletedAt)) throw notFound();
  return { meal, calendar };
}

/** The live meals of one place, in their order. */
async function slotIds(tx: Tx, calendarId: string, date: string, slot: MealSlot): Promise<string[]> {
  const rows = await tx
    .select({ id: s.meals.id })
    .from(s.meals)
    .where(and(eq(s.meals.calendarId, calendarId), eq(s.meals.date, date), eq(s.meals.slot, slot), isNull(s.meals.deletedAt)))
    .orderBy(asc(s.meals.position), asc(s.meals.createdAt), asc(s.meals.id));
  return rows.map((r) => r.id);
}

/**
 * Order inside a place is not part of anyone's edit: closing a hole or reordering moves the
 * others without touching their version, so it never makes someone else's save conflict.
 */
async function writePositions(tx: Tx, positions: Map<string, number>, except: string | null = null) {
  for (const [id, position] of positions) {
    if (id !== except) await tx.update(s.meals).set({ position }).where(eq(s.meals.id, id));
  }
}

/**
 * How many are at a house table that day by default (§6, A.1): who had joined by then and had
 * not left before. A new meal has no absences and no guests yet.
 */
async function tableMembers(db: Db, houseId: string) {
  const rows = await db
    .select({ state: s.houseMembers.state, joinedAt: s.houseMembers.joinedAt, leftAt: s.houseMembers.leftAt, removedAt: s.houseMembers.removedAt })
    .from(s.houseMembers)
    .where(eq(s.houseMembers.houseId, houseId));
  return rows.map((m) => {
    const end = m.state === "left" ? m.leftAt : m.state === "removed" ? m.removedAt : null;
    return { joinedOn: zonedDate(m.joinedAt), leftOn: end ? zonedDate(end) : null };
  });
}

const tableOf = (members: Awaited<ReturnType<typeof tableMembers>>, date: string) => Math.min(CALENDAR_LIMITS.servingsMax, tableSizeOn(members, date));

async function tableSize(db: Db, houseId: string, date: string): Promise<number> {
  return tableOf(await tableMembers(db, houseId), date);
}

/**
 * The people of a new recipe meal without a number (§3.3): in a house who is at the table that
 * day (and from then on they follow it); in the personal calendar, or a house day nobody was in
 * yet, the recipe's own or 2.
 */
async function defaultServings(db: Db, calendar: CalendarRow, date: string, r: RecipeInfo): Promise<number> {
  if (calendar.houseId) {
    const n = await tableSize(db, calendar.houseId, date);
    if (n > 0) return n;
  }
  return recipeServings(r);
}

const author = alias(s.houseMembers, "author");
const cook = alias(s.houseMembers, "cook");

const mealColumns = (principalId: string, today: string) => ({
  meal: s.meals,
  houseId: s.calendars.houseId,
  houseName: s.houses.name,
  authorName: author.displayName,
  authorState: author.state,
  cookName: cook.displayName,
  cookState: cook.state,
  inMyHistory: sql<boolean>`(${s.meals.cookedAt} is not null and exists (select 1 from ${s.cookingRecords} cr where cr.meal_id = ${s.meals.id} and cr.owner_principal_id = ${principalId} and cr.cooked_at >= ${s.meals.cookedAt}))`,
  recipeVisibleId: s.recipes.id,
  recipeSlug: s.recipes.slug,
  currentTitle: s.recipeVersions.title,
  currentVersionId: s.recipeVersions.id,
  yieldKind: s.recipeVersions.yieldKind,
  imageUrl: s.recipeVersions.imageUrl,
  imageAlt: s.recipeVersions.imageAlt,
  categories: sql<Category[]>`coalesce((
    select json_agg(t.slug order by t.slug)
    from ${s.recipeVersionTags} rvt join ${s.tags} t on t.id = rvt.tag_id
    where rvt.recipe_version_id = ${s.recipeVersions.id} and t.type = 'category'
  ), '[]'::json)`,
  photoAllowed: sql<boolean>`(${s.recipes.ownerPrincipalId} = ${principalId} or coalesce((${s.recipeSources.permissions}->>'publishImagesAllowed')::boolean, false))`,
  commentCount: commentCountSql(),
  commentUnread: commentUnreadSql(principalId, today),
  commentUnreadWritten: commentUnreadSql(principalId, today, true),
  lastComment: lastCommentSql(principalId),
});

type MealSelectRow = {
  meal: MealRow;
  houseId: string | null;
  houseName: string | null;
  authorName: string | null;
  authorState: "active" | "left" | "removed" | null;
  cookName: string | null;
  cookState: "active" | "left" | "removed" | null;
  inMyHistory: boolean;
  recipeVisibleId: string | null;
  recipeSlug: string | null;
  currentTitle: string | null;
  currentVersionId: string | null;
  yieldKind: string | null;
  imageUrl: string | null;
  imageAlt: string | null;
  categories: Category[] | null;
  photoAllowed: boolean | null;
  commentCount: number;
  commentUnread: number;
  commentUnreadWritten: number;
  lastComment: Parameters<typeof lastComment>[0];
};

/**
 * Meals as the reader sees them: a recipe meal follows the recipe's latest title while the
 * recipe is still there and allowed where the meal is (§3.3); otherwise it keeps the saved
 * title and says «non più disponibile» or, in a house, «non più condivisa». A house meal says
 * who put it, by the name they use in the house, and its table with the warning as this reader
 * sees it (§6). `viewing`: the calendar on screen; meals of other calendars in it (house meals
 * in «Mie») are read-only.
 */
async function selectMeals(db: Db, principalId: string, where: SQL | undefined, viewing: string | null, now: Date): Promise<Meal[]> {
  const today = zonedDate(now);
  const rows = await db
    .select(mealColumns(principalId, today))
    .from(s.meals)
    .innerJoin(s.calendars, eq(s.calendars.id, s.meals.calendarId))
    .leftJoin(s.houses, eq(s.houses.id, s.calendars.houseId))
    .leftJoin(author, and(eq(author.houseId, s.calendars.houseId), eq(author.principalId, s.meals.createdByPrincipalId)))
    .leftJoin(cook, and(eq(cook.houseId, s.calendars.houseId), eq(cook.principalId, s.meals.cookedByPrincipalId)))
    .leftJoin(s.recipes, and(eq(s.recipes.id, s.meals.recipeId), recipeAllowedIn(principalId)))
    // A cooked meal stays on the version that was cooked (§9.1), the others follow the latest.
    .leftJoin(s.recipeVersions, eq(s.recipeVersions.id, sql`coalesce(${s.meals.cookedRecipeVersionId}, ${s.recipes.currentVersionId})`))
    .leftJoin(s.recipeSources, eq(s.recipeSources.id, s.recipes.sourceId))
    .where(and(where, calendarVisible(principalId), isNull(s.meals.deletedAt)));
  const choices = await loadMealChoices(db, principalId, rows, now);
  const tables = await loadTables(
    db,
    principalId,
    rows.map((r) => ({
      id: r.meal.id,
      houseId: r.houseId,
      date: r.meal.date,
      recipeVersionId: r.meal.kind === "recipe" && r.recipeVisibleId !== null ? r.currentVersionId : null,
      optionVersionIds: choices.versionsOf(r.meal.id),
    })),
  );
  const lists = await listsOfMeals(db, principalId, rows.map((r) => r.meal.id));
  const leftovers = await loadLeftovers(db, principalId, rows.map((r) => r.meal));
  return rows
    .map((r): Meal => {
      const at = tables.get(r.meal.id);
      return { ...toMeal(r, viewing, today), ...leftovers(r.meal), ...choices.choiceOf(r.meal, r.houseId, at), table: at?.table ?? null, warning: at?.warning ?? null, inLists: lists.get(r.meal.id) ?? [] };
    })
    // In «Mie» a place shows one's own meals first, then the houses' (each in its own order):
    // positions of two calendars don't interleave.
    .sort(
      (a, b) =>
        compareMeals({ ...a, position: 0 }, { ...b, position: 0 }) ||
        Number(a.readOnly) - Number(b.readOnly) ||
        (a.houseId ?? "").localeCompare(b.houseId ?? "") ||
        a.position - b.position ||
        a.createdAt.localeCompare(b.createdAt) ||
        a.id.localeCompare(b.id),
    );
}

/** The meal's own row; its options, table and warning are read apart (`selectMeals`). */
function toMeal(r: MealSelectRow, viewing: string | null, today: string): Omit<Meal, "vote" | "decided" | "discardedCount" | "wheel" | "table" | "warning"> {
  const m = r.meal;
  const available = r.recipeVisibleId !== null;
  const unavailable = available ? null : m.recipeId === null || r.houseId === null ? "gone" : "not_shared";
  return {
    id: m.id,
    calendarId: m.calendarId,
    date: m.date,
    slot: m.slot,
    position: m.position,
    kind: m.kind,
    title: available && r.currentTitle ? r.currentTitle : m.title,
    recipe:
      m.kind === "recipe"
        ? {
            id: m.recipeId,
            available,
            unavailable,
            slug: available ? r.recipeSlug : null,
            yieldInServings: available ? r.yieldKind === "servings" : true,
            imageUrl: available && r.photoAllowed ? r.imageUrl : null,
            imageAlt: available && r.photoAllowed ? r.imageAlt : null,
            categories: available ? (r.categories ?? []) : [],
          }
        : null,
    servings: m.servings,
    followTable: m.servingsFollowTable,
    note: m.note,
    // Gone accounts leave no name (condivisione.md decision 8); who left keeps theirs, marked.
    createdBy: r.houseId ? { name: m.createdByPrincipalId ? r.authorName : null, inHouse: m.createdByPrincipalId !== null && r.authorState === "active" } : null,
    // A personal meal's comments are private notes: never «nuovi» (calendario-giornaliero.md §7).
    comments: { count: r.commentCount, unread: r.houseId ? r.commentUnread : 0, unreadWritten: r.houseId ? r.commentUnreadWritten : 0, open: commentsOpenOn(m.date, today), last: lastComment(r.lastComment, r.houseId) },
    cooked: m.cookedAt ? { at: m.cookedAt.toISOString(), by: r.houseId ? memberRef(m.cookedByPrincipalId, r.cookName, r.cookState) : null, inMyHistory: r.inMyHistory } : null,
    skipped: m.skippedAt !== null,
    readOnly: viewing !== null && m.calendarId !== viewing,
    houseId: r.houseId,
    houseName: r.houseName,
    version: m.version,
    createdAt: m.createdAt.toISOString(),
    updatedAt: m.updatedAt.toISOString(),
  };
}

export async function loadMeal(db: Db, principalId: string, id: string, now: Date): Promise<Meal> {
  const [meal] = await selectMeals(db, principalId, eq(s.meals.id, id), null, now);
  if (!meal) throw notFound();
  return meal;
}

/** 409 with the meal as it is now, so the page can show what the other person did (§10). */
export async function mealConflict(db: Db, principalId: string, row: MealRow, now: Date): Promise<AppError> {
  return new AppError(409, "VERSION_CONFLICT", "Questo pasto è appena cambiato. Ricarica e riprova.", {
    currentVersion: row.version,
    retryable: true,
    details: { meal: await loadMeal(db, principalId, row.id, now) },
  });
}

export function assertWritable(date: string, today: string) {
  if (!inWriteWindow(date, today)) throw dateOutOfRange();
}

/**
 * In «Mie», the meals of my houses where I am at the table (§3.1, A.2): days from the one I
 * joined (in Rome) on, as for everyone who joins (§6), without those I said «Non ci sono» to.
 */
const atMyHouseTables = (principalId: string): SQL =>
  sql`exists (select 1 from ${s.houseMembers} hm where hm.house_id = ${s.calendars.houseId} and hm.principal_id = ${principalId} and hm.state = 'active' and (hm.joined_at at time zone 'Europe/Rome')::date <= ${s.meals.date} and not exists (select 1 from ${s.mealAbsences} a where a.meal_id = ${s.meals.id} and a.house_member_id = hm.id))`;

const notInHouse = () => notFound();

/** A new day for a meal empties «Non ci sono»: who is there is a fact of the day (§4.4). */
async function resetAbsences(tx: Tx, mealIds: string[]) {
  if (mealIds.length) await tx.delete(s.mealAbsences).where(inArray(s.mealAbsences.mealId, mealIds));
}

export async function loadDays(db: Db, principalId: string, calendar: CalendarRow, from: string, to: string, now: Date): Promise<CalendarDays> {
  const which = calendar.houseId ? eq(s.meals.calendarId, calendar.id) : or(eq(s.meals.calendarId, calendar.id), atMyHouseTables(principalId));
  const today = zonedDate(now);
  const meals = await selectMeals(db, principalId, and(which, between(s.meals.date, from, to)), calendar.id, now);
  const window = writeWindow(today);
  const members = calendar.houseId ? await tableMembers(db, calendar.houseId) : null;
  return {
    calendar: await summaryOf(db, principalId, calendar),
    from,
    to,
    today,
    writableFrom: window.from,
    writableTo: window.to,
    days: daysFrom(from, to).map((date) => ({ date, meals: meals.filter((m) => m.date === date), tableSize: members ? tableOf(members, date) : null })),
    unreadComments: calendar.houseId ? await unreadComments(db, principalId, calendar.id, today) : null,
    leftUndecided: await leftUndecided(db, calendar.id, today),
    toConfirm: await toConfirm(db, principalId, calendar.id, today),
    toDecide: calendar.houseId ? ((await undecidedByHouse(db, principalId, [calendar.houseId], now)).get(calendar.houseId) ?? null) : null,
  };
}

/** «Giovedì cena è rimasta da decidere» (calendario-proposte.md §5.6), for 7 days after the meal, the latest first. */
async function leftUndecided(db: Db, calendarId: string, today: string): Promise<CalendarDays["leftUndecided"]> {
  const rows = await db
    .select({ id: s.meals.id, date: s.meals.date, slot: s.meals.slot, position: s.meals.position })
    .from(s.meals)
    .where(and(eq(s.meals.calendarId, calendarId), eq(s.meals.kind, "undecided"), isNull(s.meals.deletedAt), sql`${s.meals.date} < ${today}::date`, sql`${s.meals.date} >= ${today}::date - ${CALENDAR_LIMITS.leftUndecidedDays}::int`));
  return rows.sort((a, b) => compareMeals(b, a)).map((m) => ({ mealId: m.id, date: m.date, slot: m.slot }));
}

/** «Lunedì: carbonara. L'hai cucinato?» (§9.3): the recipes still readable here, for 7 days after the meal, the latest first. */
async function toConfirm(db: Db, principalId: string, calendarId: string, today: string): Promise<NonNullable<CalendarDays["toConfirm"]>> {
  const rows = await db
    .select({ id: s.meals.id, date: s.meals.date, slot: s.meals.slot, position: s.meals.position, title: s.recipeVersions.title })
    .from(s.meals)
    .innerJoin(s.calendars, eq(s.calendars.id, s.meals.calendarId))
    .innerJoin(s.recipes, and(eq(s.recipes.id, s.meals.recipeId), recipeAllowedIn(principalId)))
    .innerJoin(s.recipeVersions, eq(s.recipeVersions.id, s.recipes.currentVersionId))
    .where(
      and(
        eq(s.meals.calendarId, calendarId),
        eq(s.meals.kind, "recipe"),
        isNull(s.meals.deletedAt),
        isNull(s.meals.cookedAt),
        isNull(s.meals.skippedAt),
        sql`${s.meals.date} < ${today}::date`,
        sql`${s.meals.date} >= ${today}::date - ${CALENDAR_LIMITS.cookDaysBack}::int`,
      ),
    );
  return rows.sort((a, b) => compareMeals(b, a)).map((m) => ({ mealId: m.id, date: m.date, slot: m.slot, title: m.title }));
}

/**
 * The comments new for the reader in a house calendar, in any week (§7.6): how many, and the
 * first meal holding some, for «Vedi».
 */
async function unreadComments(db: Db, principalId: string, calendarId: string, today: string): Promise<NonNullable<CalendarDays["unreadComments"]>> {
  const unread = commentUnreadSql(principalId, today);
  const rows = await db
    .select({ id: s.meals.id, date: s.meals.date, slot: s.meals.slot, position: s.meals.position, n: unread, written: commentUnreadSql(principalId, today, true) })
    .from(s.meals)
    .innerJoin(s.calendars, eq(s.calendars.id, s.meals.calendarId))
    .where(and(eq(s.meals.calendarId, calendarId), isNull(s.meals.deletedAt), sql`${s.meals.date} >= ${unreadFloor(today)}::date`, sql`${unread} > 0`));
  const first = rows.sort(compareMeals)[0];
  return { total: rows.reduce((sum, r) => sum + r.n, 0), written: rows.reduce((sum, r) => sum + r.written, 0), first: first ? { mealId: first.id, date: first.date } : null };
}

/** The personal calendar with every meal in it, for «Scarica i tuoi dati» (§12). */
export async function exportCalendar(db: Db, principalId: string) {
  const [calendar] = await db.select().from(s.calendars).where(eq(s.calendars.ownerPrincipalId, principalId));
  if (!calendar) return null;
  return {
    settings: readSettings(calendar.settings),
    rules: await loadRules(db, calendar.id),
    pantry: await calendarPantry(db, principalId, calendar),
    meals: await selectMeals(db, principalId, eq(s.meals.calendarId, calendar.id), calendar.id, new Date()),
    // Every option of every round, the discarded ones too (calendario-proposte.md §11).
    mealOptions: await exportOptions(db, { ownerPrincipalId: principalId }),
    wheelDraws: await exportDraws(db, principalId),
  };
}

/** `?expectedVersion=`, digits only: Number("") is 0 and would pass for a meal at version 0. */
function expectedVersionOf(c: Context<AppEnv>): number {
  const raw = c.req.query("expectedVersion") ?? "";
  if (!/^\d{1,9}$/.test(raw)) throw invalid("expectedVersion", "Manca la versione del pasto.");
  return Number(raw);
}

async function setSkipped(c: Context<AppEnv>, skipped: boolean) {
  const session = requireAccount(c);
  const id = uuidParam(c, "id");
  const { db } = c.get("deps");
  const now = nowOf(c);
  await inTransaction(db, async (tx) => {
    const { meal, calendar } = await lockMeal(tx, session.principalId, id);
    if ((meal.skippedAt !== null) === skipped) return;
    if (skipped) {
      if (isUndecided(meal)) throw mealUndecided();
      if (meal.kind !== "recipe") throw new AppError(422, "VALIDATION_FAILED", "Solo una ricetta si segna come saltata.");
      // Someone in the house may have just cooked it.
      if (meal.cookedAt) throw await mealCooked(tx, session.principalId, meal, now);
    }
    if (!skippingOpenOn(meal.date, zonedDate(now))) {
      throw new AppError(422, "DATE_OUT_OF_RANGE", `Un pasto si segna come saltato dal suo giorno a ${CALENDAR_LIMITS.cookDaysBack} giorni dopo.`);
    }
    await tx
      .update(s.meals)
      .set({ skippedAt: skipped ? now : null, updatedByPrincipalId: session.principalId, version: sql`${s.meals.version} + 1`, updatedAt: sql`now()` })
      .where(eq(s.meals.id, id));
    if (!skipped && calendar.houseId) await syncTableServings(tx, { mealIds: [id] });
  });
  return c.json(await loadMeal(db, session.principalId, id, now));
}

export const calendarRoutes = new Hono<AppEnv>()
  /** Mine first, then my houses' in the order I joined them, as the selector «Mie · Casa Milano» (§3.1). */
  .get("/calendars", async (c) => {
    const session = requireAccount(c);
    const me = alias(s.houseMembers, "me");
    const rows = await c
      .get("deps")
      .db.select({ calendar: s.calendars, houseName: s.houses.name })
      .from(s.calendars)
      .leftJoin(s.houses, eq(s.houses.id, s.calendars.houseId))
      .leftJoin(me, and(eq(me.houseId, s.calendars.houseId), eq(me.principalId, session.principalId), eq(me.state, "active")))
      .where(calendarVisible(session.principalId))
      .orderBy(sql`${s.calendars.houseId} is not null`, asc(me.joinedAt), asc(s.calendars.id));
    c.header("Cache-Control", "private, no-store");
    const { db } = c.get("deps");
    const items = await Promise.all(rows.map(async (r) => toSummary(r.calendar, r.houseName, await calendarPantry(db, session.principalId, r.calendar), await loadRules(db, r.calendar.id))));
    return c.json({ items });
  })
  .patch("/calendars/:id", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const body = await jsonBody(c, CalendarPatch);
    const { db } = c.get("deps");
    const row = await inTransaction(db, async (tx) => {
      const calendar = await requireCalendar(tx, session.principalId, id, true);
      if (calendar.version !== body.expectedVersion) {
        throw new AppError(409, "VERSION_CONFLICT", "Le impostazioni del calendario sono appena cambiate. Ricarica e riprova.", { currentVersion: calendar.version, retryable: true });
      }
      const current = readSettings(calendar.settings);
      const settings = {
        ...current,
        ...(body.pinnedSlots !== undefined ? { pinnedSlots: body.pinnedSlots } : {}),
        ...(body.weekdayMaxMinutes !== undefined ? { weekdayMaxMinutes: body.weekdayMaxMinutes } : {}),
      };
      if (body.pantryId) await requireCalendarPantry(tx, session.principalId, calendar, body.pantryId, true);
      const [updated] = await tx
        .update(s.calendars)
        .set({ settings, ...(body.pantryId !== undefined ? { pantryId: body.pantryId, notice: null } : {}), version: sql`${s.calendars.version} + 1`, updatedAt: sql`now()` })
        .where(eq(s.calendars.id, id))
        .returning();
      return updated!;
    });
    return c.json(await summaryOf(db, session.principalId, row));
  })
  /**
   * «Regole dei pasti» (§14 step 10): one per place and day, so the same PUT twice is one rule.
   * Meals already there and recipes put by hand don't look at them. Both answer all the rules.
   */
  .put("/calendars/:id/rules", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const body = await jsonBody(c, CalendarRulePut);
    const { db } = c.get("deps");
    const result = await inTransaction(db, async (tx) => {
      const calendar = await requireCalendar(tx, session.principalId, id, true);
      return withIdempotency(c, session.principalId, `calendars.rules.put:${id}`, body, async () => {
        await putRule(tx, calendar.id, body);
        return { status: 200 as const, body: { rules: await loadRules(tx, calendar.id) } satisfies CalendarRules };
      }, tx);
    });
    return c.json(result.body);
  })
  .delete("/calendars/:id/rules/:ruleId", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const ruleId = uuidParam(c, "ruleId");
    const { db } = c.get("deps");
    const rules = await inTransaction(db, async (tx) => {
      const calendar = await requireCalendar(tx, session.principalId, id, true);
      if (!(await deleteRule(tx, calendar.id, ruleId))) throw notFound();
      return loadRules(tx, calendar.id);
    });
    return c.json({ rules } satisfies CalendarRules);
  })
  /** The days of the range with their meals, at most 42 days. The ETag is the body's own fingerprint (A.4). */
  .get("/calendars/:id/days", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const parsed = CalendarDaysQuery.safeParse({ from: c.req.query("from"), to: c.req.query("to") });
    if (!parsed.success) throw new AppError(422, "VALIDATION_FAILED", "Scegli dei giorni validi.", { fieldErrors: zodFieldErrors(parsed.error) });
    const { from, to } = parsed.data;
    const problem = readRangeProblem(from, to);
    if (problem === "order") throw invalid("to", "L'ultimo giorno viene prima del primo.");
    if (problem === "too_long") throw invalid("to", `Si leggono al massimo ${CALENDAR_LIMITS.readDays} giorni alla volta.`);
    const { db } = c.get("deps");
    const calendar = await requireCalendar(db, session.principalId, id);
    const body = JSON.stringify(await loadDays(db, session.principalId, calendar, from, to, nowOf(c)));
    const etag = `"${createHash("sha256").update(body).digest("base64url").slice(0, 27)}"`;
    c.header("ETag", etag);
    c.header("Cache-Control", "private, no-cache");
    if (c.req.header("if-none-match") === etag) return c.body(null, 304);
    return c.body(body, 200, { "content-type": "application/json; charset=utf-8" });
  })
  /** «Proposte per questo posto» (calendario.md §4.1, §4.2, A.3): three recipes from the engine. */
  .post("/calendars/:id/suggestions", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const body = await jsonBody(c, CalendarSuggestionsRequest);
    const { db } = c.get("deps");
    const calendar = await requireCalendar(db, session.principalId, id);
    const res = await calendarSuggestions(db, {
      calendar,
      settings: readSettings(calendar.settings),
      rules: await loadRules(db, calendar.id),
      principalId: session.principalId,
      date: body.date,
      slot: body.slot,
      draw: body.draw,
      seen: body.seen,
      mealId: body.mealId,
      now: nowOf(c),
      atMyHouseTables: atMyHouseTables(session.principalId),
    });
    c.header("Cache-Control", "private, no-store");
    return c.json(res);
  })
  /** «Riempi i giorni vuoti» (calendario.md §4.3): the proposals for every empty place. Saves nothing. */
  .post("/calendars/:id/fill/preview", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const body = await jsonBody(c, CalendarFillPreviewRequest);
    const { db } = c.get("deps");
    const now = nowOf(c);
    const today = zonedDate(now);
    const calendar = await requireCalendar(db, session.principalId, id);
    assertWritable(body.from, today);
    assertWritable(body.to, today);
    if (body.to < body.from) throw invalid("to", "L'ultimo giorno viene prima del primo.");
    if (daysBetween(body.from, body.to) >= CALENDAR_LIMITS.fillDays) throw invalid("to", `Al massimo ${CALENDAR_LIMITS.fillDays} giorni alla volta.`);
    const again = body.regenerate;
    if (again && (again.date < body.from || again.date > body.to || !body.slots.includes(again.slot))) throw invalid("regenerate", "Questo posto non è tra quelli scelti.");
    enforceLimit(c, LIMITS.planFill);
    const res = await previewFill(db, { calendar, weekdayMaxMinutes: readSettings(calendar.settings).weekdayMaxMinutes, rules: await loadRules(db, calendar.id), principalId: session.principalId, request: body, now, atMyHouseTables: atMyHouseTables(session.principalId) });
    c.header("Cache-Control", "private, no-store");
    return c.json(res);
  })
  /** Puts the chosen proposals in the places still empty (§4.3, step 4): all in one go, once per key. */
  .post("/calendars/:id/fill", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const body = await jsonBody(c, CalendarFillRequest);
    const { db } = c.get("deps");
    const today = zonedDate(nowOf(c));
    const result = await inTransaction(db, async (tx) => {
      const calendar = await requireCalendar(tx, session.principalId, id, true);
      enforceLimit(c, LIMITS.planFillSave);
      return withIdempotency(c, session.principalId, `calendars.fill:${id}`, body, async () => {
        for (const item of body.items) assertWritable(item.date, today);
        return { status: 201 as const, body: await fillCalendar(tx, { calendar, principalId: session.principalId, items: body.items, atMyHouseTables: atMyHouseTables(session.principalId) }) };
      }, tx);
    });
    return c.json(result.body, result.status);
  })
  .post("/calendars/:id/meals", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const body = await jsonBody(c, MealCreate);
    const { db } = c.get("deps");
    const now = nowOf(c);
    const today = zonedDate(now);
    const result = await inTransaction(db, async (tx) => {
      const calendar = await requireCalendar(tx, session.principalId, id, true);
      // Under the lock, like the comments: access first, then the key, the meal and the stored answer together.
      return withIdempotency(c, session.principalId, `calendars.meals.create:${id}`, body, async () => {
        assertWritable(body.date, today);
        const ids = await slotIds(tx, calendar.id, body.date, body.slot);
        if (!slotHasRoom(ids.length)) throw slotFull();
        const base = { calendarId: calendar.id, date: body.date, slot: body.slot, position: ids.length, note: body.note, createdByPrincipalId: session.principalId, updatedByPrincipalId: session.principalId };
        await holdOptionRecipes(tx, body.kind === "undecided" ? body.options : [], body.kind === "recipe" ? body.recipeId : null);
        let values: typeof s.meals.$inferInsert;
        if (body.kind === "undecided") {
          assertDecidable(body.date, today);
          // In a house, no number means «follow who is at the table», as for a recipe.
          const atTable = calendar.houseId ? await tableSize(tx, calendar.houseId, body.date) : null;
          values = { ...base, kind: "undecided", title: UNDECIDED_TITLE, voteRound: 1, servings: body.servings ?? (atTable === null ? null : atTable || 2), servingsFollowTable: atTable !== null && body.servings === null };
        } else if (body.kind === "recipe") {
          const recipe = await visibleRecipe(tx, session.principalId, body.recipeId, calendar);
          // In a house, no number means «follow who is at the table» (§3.3); a number is by hand.
          const follow = calendar.houseId !== null && body.servings === null;
          values = { ...base, kind: "recipe", recipeId: recipe.id, title: recipe.title, servings: body.servings ?? (await defaultServings(tx, calendar, body.date, recipe)), servingsFollowTable: follow };
        } else if (body.kind === "leftovers") {
          const origin = await requireOrigin(tx, session.principalId, calendar.id, body.leftoversOfMealId, body);
          values = { ...base, kind: "leftovers", leftoversOfMealId: origin.id, title: origin.title, servings: body.servings };
        } else {
          values = { ...base, kind: "free", title: body.text };
        }
        const [row] = await tx.insert(s.meals).values(values).returning({ id: s.meals.id });
        if (body.kind === "undecided") {
          if (body.options.length) enforceLimit(c, LIMITS.mealOptions, body.options.length);
          const ctx = { mealId: row!.id, calendar, principalId: session.principalId, now, today };
          const options: NewOption[] = [];
          for (const o of body.options) options.push(await resolveOption(tx, ctx, o));
          await startVote(tx, ctx, options, { field: "options", deadline: deadlineOfRound(ctx, body, body.closeRule), voting: true });
        }
        return { status: 201 as const, body: await loadMeal(tx, session.principalId, row!.id, now) };
      }, tx);
    });
    return c.json(result.body, result.status);
  })
  .patch("/meals/:id", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const body = await jsonBody(c, MealUpdate);
    const { db } = c.get("deps");
    const now = nowOf(c);
    const today = zonedDate(now);
    await closeDueVotes(db, session.principalId, [id], now);
    await inTransaction(db, async (tx) => {
      const { meal, calendar } = await lockMeal(tx, session.principalId, id);
      if (isUndecided(meal) && (body.recipeId !== undefined || body.text !== undefined)) throw mealUndecided();
      if (meal.version !== body.expectedVersion) throw await mealConflict(tx, session.principalId, meal, now);
      if (meal.cookedAt) {
        const elsewhere = (body.date ?? meal.date) !== meal.date || (body.slot ?? meal.slot) !== meal.slot;
        const other = body.recipeId !== undefined && body.recipeId !== meal.recipeId;
        const others = body.leftoversOfMealId !== undefined && body.leftoversOfMealId !== meal.leftoversOfMealId;
        if (elsewhere || other || others || body.kind !== undefined || body.servings !== undefined || body.followTable !== undefined) throw await mealCooked(tx, session.principalId, meal, now);
      }
      if (body.recipeId !== undefined && meal.kind !== "recipe") throw invalid("recipeId", "Questo pasto non è una ricetta.");
      if (body.servings !== undefined && meal.kind === "free") throw invalid("servings", "Una voce libera non ha persone.");
      if (body.leftoversOfMealId !== undefined && meal.kind !== "leftovers") throw invalid("leftoversOfMealId", "Questo pasto non è di avanzi.");
      if (body.kind !== undefined && meal.kind !== "leftovers") throw invalid("kind", "Solo gli avanzi diventano una voce libera.");
      if (body.text !== undefined && meal.kind !== "free" && body.kind !== "free") throw invalid("text", "Solo una voce libera ha un testo.");
      if (body.followTable === true && calendar.houseId === null) throw invalid("followTable", "Nel calendario personale le persone si scelgono a mano.");
      if (body.followTable !== undefined && meal.kind === "free") throw invalid("followTable", "Una voce libera non ha persone.");
      if (body.closeRule !== undefined) {
        if (calendar.houseId === null) throw noDeadlineHere();
        if (!isUndecided(meal)) throw invalid("closeRule", "Solo un pasto da decidere ha una scadenza.");
      }
      assertWritable(meal.date, today);
      await holdRecipes(tx, [body.recipeId]);

      const date = body.date ?? meal.date;
      const slot = body.slot ?? meal.slot;
      const moved = date !== meal.date || slot !== meal.slot;
      let position = meal.position;
      if (moved) {
        assertWritable(date, today);
        const target = await slotIds(tx, calendar.id, date, slot);
        if (!slotHasRoom(target.length)) throw slotFull();
        const placed = placeInSlot(target, id, body.position ?? null);
        position = placed.get(id)!;
        await writePositions(tx, placed, id);
        // The place it leaves closes its hole.
        await writePositions(tx, placeInSlot((await slotIds(tx, calendar.id, meal.date, meal.slot)).filter((x) => x !== id), null));
      } else if (body.position !== undefined) {
        const placed = placeInSlot(await slotIds(tx, calendar.id, date, slot), id, body.position);
        position = placed.get(id)!;
        await writePositions(tx, placed, id);
      }

      const values: Partial<typeof s.meals.$inferInsert> = { date, slot, position };
      if (body.recipeId !== undefined && body.recipeId !== meal.recipeId) {
        const recipe = await visibleRecipe(tx, session.principalId, body.recipeId, calendar);
        // Changed by hand: the meal no longer says how it was decided (calendario-proposte.md §3.3).
        Object.assign(values, { recipeId: recipe.id, title: recipe.title, ...CLEAR_DECISION });
        // «Bianca ha cambiato la ricetta: prima era Carbonara» (§7.4), with the title the reader saw.
        const [before] = meal.recipeId
          ? await tx.select({ title: s.recipeVersions.title }).from(s.recipes).innerJoin(s.recipeVersions, eq(s.recipeVersions.id, s.recipes.currentVersionId)).where(and(eq(s.recipes.id, meal.recipeId), calendar.houseId ? recipeVisibleInHouse(calendar.houseId) : recipeVisibleTo(session.principalId)))
          : [];
        await noteMealChange(tx, calendar.houseId, id, session.principalId, { kind: "recipe_changed", previousTitle: before?.title ?? meal.title });
      }
      // «Giulia ha spostato il pasto da giovedì 24 a venerdì 25» (§7.4): a new place, not a new order.
      if (moved) await noteMealChange(tx, calendar.houseId, id, session.principalId, { kind: "moved", from: { date: meal.date, slot: meal.slot }, to: { date, slot } });
      // People by hand detach them from the table; «Segui chi è a tavola» attaches them again (§3.3).
      if (body.servings !== undefined) Object.assign(values, { servings: body.servings, servingsFollowTable: false });
      if (body.followTable !== undefined) values.servingsFollowTable = body.followTable;
      if (date !== meal.date) await resetAbsences(tx, [id]);
      // «Saltato» was said of that recipe on that day (§9.3).
      if (date !== meal.date || values.recipeId) values.skippedAt = null;
      if (body.closeRule !== undefined) await setDeadline(tx, meal, chosenDeadline(body.closeRule, { date, slot }, now));
      else if (moved && isUndecided(meal)) await moveDeadline(tx, meal, { date, slot }, now);
      if (body.leftoversOfMealId !== undefined && body.leftoversOfMealId !== meal.leftoversOfMealId) {
        const origin = await requireOrigin(tx, session.principalId, calendar.id, body.leftoversOfMealId, { date, slot });
        Object.assign(values, { leftoversOfMealId: origin.id, title: origin.title });
      }
      if (body.kind === "free") {
        const text = body.text ?? cutTo((await loadMeal(tx, session.principalId, id, now)).title, CALENDAR_LIMITS.freeText);
        Object.assign(values, { kind: "free", title: text, servings: null, servingsFollowTable: false, leftoversOfMealId: null });
      } else if (body.text !== undefined && body.text !== meal.title) Object.assign(values, { title: body.text, ...CLEAR_DECISION });
      if (body.note !== undefined) values.note = body.note;
      await tx
        .update(s.meals)
        .set({ ...values, updatedByPrincipalId: session.principalId, version: sql`${s.meals.version} + 1`, updatedAt: sql`now()` })
        .where(eq(s.meals.id, id));
      if (calendar.houseId) await syncTableServings(tx, { mealIds: [id] });
    });
    return c.json(await loadMeal(db, session.principalId, id, now));
  })
  /** Two meals trade day, place and position in one go: both or neither (§4.4). */
  .post("/meals/swap", async (c) => {
    const session = requireAccount(c);
    const body = await jsonBody(c, MealSwap);
    const { db } = c.get("deps");
    const now = nowOf(c);
    const today = zonedDate(now);
    await closeDueVotes(db, session.principalId, [body.first.id, body.second.id], now);
    await inTransaction(db, async (tx) => {
      const a = await lockMeal(tx, session.principalId, body.first.id);
      // The calendar is locked once, and that lock serializes every writer of its meals; both must be in it.
      const [other] = await tx.select().from(s.meals).where(and(eq(s.meals.id, body.second.id), eq(s.meals.calendarId, a.calendar.id), isNull(s.meals.deletedAt)));
      if (!other) throw notFound();
      if (a.meal.version !== body.first.expectedVersion) throw await mealConflict(tx, session.principalId, a.meal, now);
      if (other.version !== body.second.expectedVersion) throw await mealConflict(tx, session.principalId, other, now);
      assertWritable(a.meal.date, today);
      assertWritable(other.date, today);
      // Two meals of one place only trade order, and that a cooked one can do too (§4.4).
      if (a.meal.date !== other.date || a.meal.slot !== other.slot) {
        for (const m of [a.meal, other]) if (m.cookedAt) throw await mealCooked(tx, session.principalId, m, now);
      }
      const newDay = a.meal.date !== other.date ? { skippedAt: null } : {};
      const bump = { ...newDay, updatedByPrincipalId: session.principalId, version: sql`${s.meals.version} + 1`, updatedAt: sql`now()` };
      await tx.update(s.meals).set({ date: other.date, slot: other.slot, position: other.position, ...bump }).where(eq(s.meals.id, a.meal.id));
      await tx.update(s.meals).set({ date: a.meal.date, slot: a.meal.slot, position: a.meal.position, ...bump }).where(eq(s.meals.id, other.id));
      // Each meal with comments says where it went (§7.4); two meals of the same place only trade order.
      if (a.meal.date !== other.date || a.meal.slot !== other.slot) {
        const from = (m: MealRow) => ({ date: m.date, slot: m.slot });
        await noteMealChange(tx, a.calendar.houseId, a.meal.id, session.principalId, { kind: "moved", from: from(a.meal), to: from(other) });
        await noteMealChange(tx, a.calendar.houseId, other.id, session.principalId, { kind: "moved", from: from(other), to: from(a.meal) });
      }
      if (a.meal.date !== other.date) await resetAbsences(tx, [a.meal.id, other.id]);
      if (isUndecided(a.meal)) await moveDeadline(tx, a.meal, other, now);
      if (isUndecided(other)) await moveDeadline(tx, other, a.meal, now);
      if (a.calendar.houseId) await syncTableServings(tx, { mealIds: [a.meal.id, other.id] });
    });
    return c.json({ first: await loadMeal(db, session.principalId, body.first.id, now), second: await loadMeal(db, session.principalId, body.second.id, now) });
  })
  /** «Copia in…»: the same meal in another day and place, at its end (§4.4). */
  .post("/meals/:id/copy", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const body = await jsonBody(c, MealCopy);
    const { db } = c.get("deps");
    const now = nowOf(c);
    const today = zonedDate(now);
    await closeDueVotes(db, session.principalId, [id], now);
    const result = await inTransaction(db, async (tx) => {
      const { meal, calendar } = await lockMeal(tx, session.principalId, id);
      return withIdempotency(c, session.principalId, `meals.copy:${id}`, body, async () => {
        assertWritable(body.date, today);
        if (body.optionIds && !isUndecided(meal)) throw invalid("optionIds", "Questo pasto non ha opzioni da copiare.");
        if (isUndecided(meal)) await holdOpenRecipes(tx, meal.id);
        else await holdRecipes(tx, [meal.recipeId]);
        // The open options, proposed by who copies; not the discarded ones (calendario-proposte.md §7.3).
        let options: NewOption[] = [];
        if (isUndecided(meal)) {
          assertDecidable(body.date, today);
          options = await optionsToCopy(tx, { mealId: meal.id, calendar, principalId: session.principalId, now, today }, body.optionIds);
          if (options.length) enforceLimit(c, LIMITS.mealOptions, options.length);
        }
        let title = meal.title;
        if (meal.kind === "recipe") {
          // A recipe gone or no longer visible can't be put in a new meal.
          if (!meal.recipeId) throw invalid("recipeId", "La ricetta non è più disponibile.");
          title = (
            await visibleRecipe(tx, session.principalId, meal.recipeId, calendar).catch((err: unknown) => {
              // Only «not found» means gone; a database error stays a 500.
              if (err instanceof AppError && err.status === 404) throw invalid("recipeId", "La ricetta non è più disponibile.");
              throw err;
            })
          ).title;
        }
        if (meal.kind === "leftovers") {
          // The meal of the path is there: what is missing is the one behind it.
          const gone = () => invalid("leftoversOfMealId", "Il pasto d'origine non c'è più: collegali a un altro pasto o trasformali in una voce libera.");
          if (!meal.leftoversOfMealId) throw gone();
          const origin = await requireOrigin(tx, session.principalId, calendar.id, meal.leftoversOfMealId, body).catch((err: unknown) => {
            throw err instanceof AppError && err.status === 404 ? gone() : err;
          });
          title = origin.title;
        }
        const ids = await slotIds(tx, calendar.id, body.date, body.slot);
        if (!slotHasRoom(ids.length)) throw slotFull();
        const [row] = await tx
          .insert(s.meals)
          .values({
            calendarId: calendar.id,
            date: body.date,
            slot: body.slot,
            position: ids.length,
            kind: meal.kind,
            recipeId: meal.recipeId,
            title,
            // The leftovers of a copied meal stay with the first one; copied leftovers come from the same meal (§5).
            leftoversOfMealId: meal.kind === "leftovers" ? meal.leftoversOfMealId : null,
            servings: meal.servings,
            servingsFollowTable: meal.servingsFollowTable,
            note: meal.note,
            voteRound: isUndecided(meal) ? 1 : 0,
            createdByPrincipalId: session.principalId,
            updatedByPrincipalId: session.principalId,
          })
          .returning({ id: s.meals.id });
        // A copy is a new meal: everyone at the table, no guests (a guest is a fact of that day).
        if (calendar.houseId) await syncTableServings(tx, { mealIds: [row!.id] });
        if (isUndecided(meal)) {
          const ctx = { mealId: row!.id, calendar, principalId: session.principalId, now, today };
          await startVote(tx, ctx, options, { field: "optionIds", deadline: deadlineOfRound(ctx, body, undefined), voting: false });
        }
        return { status: 201 as const, body: await loadMeal(tx, session.principalId, row!.id, now) };
      }, tx);
    });
    return c.json(result.body, result.status);
  })
  /** «Elimina», with «Annulla» on the page: the row stays for the restore and the nightly cleanup. */
  .delete("/meals/:id", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const expected = expectedVersionOf(c);
    const { db } = c.get("deps");
    const now = nowOf(c);
    await inTransaction(db, async (tx) => {
      const { meal, calendar } = await lockMeal(tx, session.principalId, id);
      if (meal.version !== expected) throw await mealConflict(tx, session.principalId, meal, now);
      assertWritable(meal.date, zonedDate(now));
      await keepLeftoversTitle(tx, session.principalId, meal);
      await tx
        .update(s.meals)
        .set({ deletedAt: now, deletedByPrincipalId: session.principalId, version: sql`${s.meals.version} + 1`, updatedAt: sql`now()` })
        .where(eq(s.meals.id, id));
      await writePositions(tx, placeInSlot(await slotIds(tx, calendar.id, meal.date, meal.slot), null));
    });
    return c.body(null, 204);
  })
  /**
   * «Annulla» after «Elimina»: for 10 minutes, with the checks of an addition (§4.4). The
   * meal goes back at the end of its place; a place filled meanwhile answers SLOT_FULL.
   * Restoring a meal that is not deleted answers it as it is.
   */
  .post("/meals/:id/restore", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const { db } = c.get("deps");
    const now = nowOf(c);
    await inTransaction(db, async (tx) => {
      const { meal, calendar } = await lockMeal(tx, session.principalId, id, true);
      if (!meal.deletedAt) return;
      if (now.getTime() - meal.deletedAt.getTime() > CALENDAR_LIMITS.restoreMinutes * 60_000) {
        throw new AppError(410, "GONE", "È passato troppo tempo: il pasto non si può più riportare indietro.");
      }
      assertWritable(meal.date, zonedDate(now));
      const ids = await slotIds(tx, calendar.id, meal.date, meal.slot);
      if (!slotHasRoom(ids.length)) throw slotFull();
      // Closing its vote, below, may put one of them on the meal.
      if (isUndecided(meal)) await holdOpenRecipes(tx, meal.id);
      await tx
        .update(s.meals)
        .set({ deletedAt: null, deletedByPrincipalId: null, position: ids.length, updatedByPrincipalId: session.principalId, version: sql`${s.meals.version} + 1`, updatedAt: sql`now()` })
        .where(eq(s.meals.id, id));
      // The table may have changed while it was deleted (someone joined, left).
      if (calendar.houseId) await syncTableServings(tx, { mealIds: [id] });
      // Its deadline may have passed meanwhile: nothing closes a deleted meal.
      if (isUndecided(meal)) await closeIfDue(tx, calendar, (await lockMeal(tx, session.principalId, id)).meal, now);
    });
    return c.json(await loadMeal(db, session.principalId, id, now));
  })
  /** «No» to «L'hai cucinato?» (§9.3): the meal was skipped. A value, not a toggle: twice changes nothing. */
  .post("/meals/:id/skip", (c) => setSkipped(c, true))
  /** «Non era saltato». */
  .delete("/meals/:id/skip", (c) => setSkipped(c, false))
  /** «Mangiati» (§5): the leftovers are gone. No pantry and no history; a value, not a toggle. */
  .post("/meals/:id/eaten", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const { db } = c.get("deps");
    const now = nowOf(c);
    await inTransaction(db, async (tx) => {
      const { meal } = await lockMeal(tx, session.principalId, id);
      if (isUndecided(meal)) throw mealUndecided();
      if (meal.kind !== "leftovers") throw new AppError(422, "VALIDATION_FAILED", "Solo gli avanzi si segnano come mangiati.");
      if (meal.cookedAt) return;
      assertCookingOpen(meal.date, zonedDate(now));
      await tx
        .update(s.meals)
        .set({ cookedAt: now, cookedByPrincipalId: session.principalId, skippedAt: null, updatedByPrincipalId: session.principalId, version: sql`${s.meals.version} + 1`, updatedAt: sql`now()` })
        .where(eq(s.meals.id, id));
    });
    return c.json(await loadMeal(db, session.principalId, id, now));
  })
  /**
   * «Segna come non cucinato» (§9.1), and «Non li abbiamo mangiati» on leftovers: only the state goes. The pantry doesn't come back by itself,
   * the history lines stay, and `cook_count` too: the next cooking is another pantry event.
   */
  .delete("/meals/:id/cooked", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const expected = expectedVersionOf(c);
    const { db } = c.get("deps");
    const now = nowOf(c);
    await inTransaction(db, async (tx) => {
      const { meal, calendar } = await lockMeal(tx, session.principalId, id);
      if (!meal.cookedAt) return;
      if (meal.version !== expected) throw await mealConflict(tx, session.principalId, meal, now);
      assertCookingOpen(meal.date, zonedDate(now));
      await tx
        .update(s.meals)
        .set({ cookedAt: null, cookedByPrincipalId: null, cookedRecipeVersionId: null, cookedServings: null, updatedByPrincipalId: session.principalId, version: sql`${s.meals.version} + 1`, updatedAt: sql`now()` })
        .where(eq(s.meals.id, id));
      // Its people were still while it was cooked.
      if (calendar.houseId) await syncTableServings(tx, { mealIds: [id] });
    });
    return c.json(await loadMeal(db, session.principalId, id, now));
  })
  /**
   * «Non ci sono» and «Ci sono» (§6): for oneself (`me`) or for anyone in the house, since anyone
   * can take someone off the table (condivisione.md §7.1). A value, not a toggle: sending it
   * twice changes nothing, and between two people the last one wins. It never touches the
   * meal's version, so it never makes someone's edit conflict (§10); it takes the calendar's
   * lock like every write, and the people of the meal follow if they follow the table.
   * Only house meals have a table: a personal one answers 404, like a member of another house.
   */
  .put("/meals/:id/table/:memberId", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const memberParam = c.req.param("memberId") === "me" ? "me" : uuidParam(c, "memberId");
    const body = await jsonBody(c, MealTablePut);
    const { db } = c.get("deps");
    const now = nowOf(c);
    const today = zonedDate(now);
    await closeDueVotes(db, session.principalId, [id], now);
    await inTransaction(db, async (tx) => {
      const { meal, calendar } = await lockMeal(tx, session.principalId, id);
      if (!calendar.houseId) throw notInHouse();
      const [member] = await tx
        .select()
        .from(s.houseMembers)
        .where(
          and(
            eq(s.houseMembers.houseId, calendar.houseId),
            memberParam === "me" ? and(eq(s.houseMembers.principalId, session.principalId), eq(s.houseMembers.state, "active")) : eq(s.houseMembers.id, memberParam),
          ),
        );
      if (!member) throw notFound();
      assertWritable(meal.date, today);
      const end = member.state === "left" ? member.leftAt : member.state === "removed" ? member.removedAt : null;
      if (!atTableOn({ joinedOn: zonedDate(member.joinedAt), leftOn: end ? zonedDate(end) : null }, meal.date)) {
        throw invalid("memberId", `${member.displayName} non era in casa quel giorno.`);
      }
      if (body.present) {
        await tx.delete(s.mealAbsences).where(and(eq(s.mealAbsences.mealId, id), eq(s.mealAbsences.houseMemberId, member.id)));
      } else {
        await tx.insert(s.mealAbsences).values({ mealId: id, houseMemberId: member.id, setByPrincipalId: session.principalId }).onConflictDoNothing();
      }
      await syncTableServings(tx, { mealIds: [id] });
    });
    return c.json(await loadMeal(db, session.principalId, id, now));
  })
  /**
   * A guest at the table of a house meal (condivisione.md §7.3): an optional name and needs from
   * the list of #24, which only who writes them sees. At most 6 per meal: a full table is a state
   * that can change, 409 `GUESTS_FULL`. The people follow if they follow the table.
   */
  .post("/meals/:id/guests", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const body = await jsonBody(c, MealGuestCreate);
    const { db } = c.get("deps");
    const now = nowOf(c);
    const today = zonedDate(now);
    const result = await withIdempotency(c, session.principalId, `meals.guests.create:${id}`, body, async () => {
      // Someone else's private ingredient is as unknown as a missing one; a merged one is stored as its target.
      const ids = [...new Set(body.avoidedIngredientIds)];
      const found = await loadEffectiveIngredients(db, ids, session.principalId);
      if (found.size !== ids.length) throw invalid("avoidedIngredientIds", "Un ingrediente scelto non esiste.");
      const avoided = [...new Map(ids.map((x) => [found.get(x)!.id, { id: found.get(x)!.id, name: found.get(x)!.canonicalName }])).values()];
      const allergens = [...new Set(body.allergens)];
      await inTransaction(db, async (tx) => {
        const { meal, calendar } = await lockMeal(tx, session.principalId, id);
        if (!calendar.houseId) throw notInHouse();
          assertWritable(meal.date, today);
        const [{ n } = { n: 0 }] = await tx.select({ n: sql<number>`count(*)::int` }).from(s.mealGuests).where(eq(s.mealGuests.mealId, id));
        if (n >= CALENDAR_LIMITS.guestsPerMeal) throw new AppError(409, "GUESTS_FULL", `A questo pasto ci sono già ${CALENDAR_LIMITS.guestsPerMeal} ospiti.`);
        await tx.insert(s.mealGuests).values({
          mealId: id,
          name: body.name,
          needs: allergens.length || avoided.length ? { allergens, avoidedIngredients: avoided } : null,
          writtenByPrincipalId: session.principalId,
        });
        await syncTableServings(tx, { mealIds: [id] });
      });
      return { status: 201 as const, body: withoutLastComment(await loadMeal(db, session.principalId, id, now)) };
    });
    return c.json(result.body, result.status);
  })
  /** «Togli» a guest: their needs go with them at once (condivisione.md §7.3). */
  .delete("/meals/:id/guests/:guestId", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const guestId = uuidParam(c, "guestId");
    const { db } = c.get("deps");
    const now = nowOf(c);
    const today = zonedDate(now);
    await inTransaction(db, async (tx) => {
      const { meal, calendar } = await lockMeal(tx, session.principalId, id);
      if (!calendar.houseId) throw notInHouse();
      const gone = await tx.delete(s.mealGuests).where(and(eq(s.mealGuests.id, guestId), eq(s.mealGuests.mealId, id))).returning({ id: s.mealGuests.id });
      if (gone.length === 0) throw notFound();
      assertWritable(meal.date, today);
      await syncTableServings(tx, { mealIds: [id] });
    });
    return c.body(null, 204);
  });
