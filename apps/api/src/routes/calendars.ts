import { createHash } from "node:crypto";
import {
  CALENDAR_LIMITS,
  CalendarDaysQuery,
  CalendarPatch,
  CalendarSettings,
  MealCopy,
  MealCreate,
  MealSwap,
  MealUpdate,
  type CalendarDays,
  type CalendarSummary,
  type Meal,
  type MealSlot,
} from "@boh/contracts";
import { recipeVisibleTo, schema as s, type Database, type Tx } from "@boh/db";
import { compareMeals, daysFrom, inWriteWindow, placeInSlot, readRangeProblem, slotHasRoom, writeWindow, zonedDate } from "@boh/domain";
import { and, asc, between, eq, isNull, sql, type SQL } from "drizzle-orm";
import { Hono } from "hono";
import { AppError, notFound, zodFieldErrors } from "../http/errors.ts";
import type { AppEnv } from "../http/env.ts";
import { jsonBody, uuidParam } from "../http/validate.ts";
import { withIdempotency } from "../security/idempotency.ts";
import { requireAccount } from "../security/session.ts";

/**
 * The calendar (docs/algoritmi/calendario.md). Step 1: the personal calendar only.
 * Every query reaches a meal through its calendar and the access filter below, so an id
 * of someone else's calendar or meal answers 404 like one that does not exist (§12).
 * Every write locks the calendar row first, then checks (three per place, the window of
 * the days), then writes (A.4): two people adding the third meal at once can't both win.
 */

type Db = Database | Tx;
type CalendarRow = typeof s.calendars.$inferSelect;
type MealRow = typeof s.meals.$inferSelect;

/** «Posso vedere questo calendario». Step 2 adds the calendars of the houses I am in (A.2). */
const calendarVisible = (principalId: string): SQL => eq(s.calendars.ownerPrincipalId, principalId);

const nowOf = (c: { get: (k: "deps") => { now?: () => Date } }) => c.get("deps").now?.() ?? new Date();

const slotFull = () => new AppError(409, "SLOT_FULL", "Il posto è pieno: ci sono già tre pasti.");
const dateOutOfRange = () =>
  new AppError(422, "DATE_OUT_OF_RANGE", `Il calendario si cambia da ${CALENDAR_LIMITS.writeDaysBack} giorni fa a ${CALENDAR_LIMITS.writeDaysAhead} giorni da oggi.`);
const invalid = (field: string, message: string) => new AppError(422, "VALIDATION_FAILED", message, { fieldErrors: { [field]: [message] } });

function readSettings(raw: unknown): CalendarSummary["settings"] {
  const parsed = CalendarSettings.safeParse(raw);
  return parsed.success ? parsed.data : { pinnedSlots: [], weekdayMaxMinutes: null };
}

const toSummary = (row: CalendarRow): CalendarSummary => ({
  id: row.id,
  // Step 1 reaches personal calendars only; house ones (step 2) carry their house.
  owner: { kind: "me" },
  settings: readSettings(row.settings),
  version: row.version,
});

async function requireCalendar(db: Db, principalId: string, id: string, lock = false): Promise<CalendarRow> {
  const q = db.select().from(s.calendars).where(and(eq(s.calendars.id, id), calendarVisible(principalId)));
  const [row] = lock ? await q.for("update") : await q;
  if (!row) throw notFound();
  return row;
}

/**
 * A live meal and its calendar, locked: the calendar row first (the lock every write takes),
 * then the meal read again under it. `withDeleted` for «Annulla».
 */
async function lockMeal(tx: Tx, principalId: string, mealId: string, withDeleted = false): Promise<{ meal: MealRow; calendar: CalendarRow }> {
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

type RecipeInfo = { id: string; title: string; slug: string; yieldKind: string; yieldValue: string | null };

/** A recipe the writer may put in a meal: public or their own (A.2). Anything else answers 404. */
async function visibleRecipe(db: Db, principalId: string, recipeId: string): Promise<RecipeInfo> {
  const [row] = await db
    .select({ id: s.recipes.id, slug: s.recipes.slug, title: s.recipeVersions.title, yieldKind: s.recipeVersions.yieldKind, yieldValue: s.recipeVersions.yieldValue })
    .from(s.recipes)
    .innerJoin(s.recipeVersions, eq(s.recipeVersions.id, s.recipes.currentVersionId))
    .where(and(eq(s.recipes.id, recipeId), recipeVisibleTo(principalId)));
  if (!row) throw notFound();
  return row;
}

/** The people when none are given (§3.3): the recipe's own when its yield is in people, otherwise 2. */
function defaultServings(r: RecipeInfo): number {
  if (r.yieldKind === "servings" && r.yieldValue !== null) {
    const n = Math.round(Number(r.yieldValue));
    if (Number.isFinite(n)) return Math.min(CALENDAR_LIMITS.servingsMax, Math.max(CALENDAR_LIMITS.servingsMin, n));
  }
  return 2;
}

const mealColumns = {
  meal: s.meals,
  recipeVisibleId: s.recipes.id,
  recipeSlug: s.recipes.slug,
  currentTitle: s.recipeVersions.title,
  yieldKind: s.recipeVersions.yieldKind,
};

/**
 * Meals as the reader sees them: a recipe meal follows the recipe's latest title while the
 * recipe is still there and visible to the reader (§3.3); otherwise it keeps the saved title
 * and says «non più disponibile».
 */
async function selectMeals(db: Db, principalId: string, where: SQL | undefined): Promise<Meal[]> {
  const rows = await db
    .select(mealColumns)
    .from(s.meals)
    .innerJoin(s.calendars, eq(s.calendars.id, s.meals.calendarId))
    .leftJoin(s.recipes, and(eq(s.recipes.id, s.meals.recipeId), recipeVisibleTo(principalId)))
    .leftJoin(s.recipeVersions, eq(s.recipeVersions.id, s.recipes.currentVersionId))
    .where(and(where, calendarVisible(principalId), isNull(s.meals.deletedAt)));
  return rows.map(toMeal).sort((a, b) => compareMeals(a, b) || a.createdAt.localeCompare(b.createdAt));
}

function toMeal(r: { meal: MealRow; recipeVisibleId: string | null; recipeSlug: string | null; currentTitle: string | null; yieldKind: string | null }): Meal {
  const m = r.meal;
  const available = r.recipeVisibleId !== null;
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
        ? { id: m.recipeId, available, slug: available ? r.recipeSlug : null, yieldInServings: available ? r.yieldKind === "servings" : true }
        : null,
    servings: m.servings,
    followTable: m.servingsFollowTable,
    note: m.note,
    readOnly: false,
    houseName: null,
    version: m.version,
    createdAt: m.createdAt.toISOString(),
    updatedAt: m.updatedAt.toISOString(),
  };
}

async function loadMeal(db: Db, principalId: string, id: string): Promise<Meal> {
  const [meal] = await selectMeals(db, principalId, eq(s.meals.id, id));
  if (!meal) throw notFound();
  return meal;
}

/** 409 with the meal as it is now, so the page can show what the other person did (§10). */
async function mealConflict(db: Db, principalId: string, row: MealRow): Promise<AppError> {
  return new AppError(409, "VERSION_CONFLICT", "Questo pasto è appena cambiato. Ricarica e riprova.", {
    currentVersion: row.version,
    retryable: true,
    details: { meal: await loadMeal(db, principalId, row.id) },
  });
}

function assertWritable(date: string, today: string) {
  if (!inWriteWindow(date, today)) throw dateOutOfRange();
}

export async function loadDays(db: Db, principalId: string, calendar: CalendarRow, from: string, to: string, now: Date): Promise<CalendarDays> {
  const meals = await selectMeals(db, principalId, and(eq(s.meals.calendarId, calendar.id), between(s.meals.date, from, to)));
  const today = zonedDate(now);
  const window = writeWindow(today);
  return {
    calendar: toSummary(calendar),
    from,
    to,
    today,
    writableFrom: window.from,
    writableTo: window.to,
    days: daysFrom(from, to).map((date) => ({ date, meals: meals.filter((m) => m.date === date) })),
  };
}

/** The personal calendar with every meal in it, for «Scarica i tuoi dati» (§12). */
export async function exportCalendar(db: Db, principalId: string) {
  const [calendar] = await db.select().from(s.calendars).where(eq(s.calendars.ownerPrincipalId, principalId));
  if (!calendar) return null;
  return { settings: readSettings(calendar.settings), meals: await selectMeals(db, principalId, eq(s.meals.calendarId, calendar.id)) };
}

export const calendarRoutes = new Hono<AppEnv>()
  .get("/calendars", async (c) => {
    const session = requireAccount(c);
    const rows = await c.get("deps").db.select().from(s.calendars).where(calendarVisible(session.principalId)).orderBy(asc(s.calendars.createdAt));
    c.header("Cache-Control", "private, no-store");
    return c.json({ items: rows.map(toSummary) });
  })
  .patch("/calendars/:id", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const body = await jsonBody(c, CalendarPatch);
    const { db } = c.get("deps");
    const row = await db.transaction(async (tx) => {
      const calendar = await requireCalendar(tx, session.principalId, id, true);
      if (calendar.version !== body.expectedVersion) {
        throw new AppError(409, "VERSION_CONFLICT", "Le impostazioni del calendario sono appena cambiate. Ricarica e riprova.", { currentVersion: calendar.version, retryable: true });
      }
      const settings = { ...readSettings(calendar.settings), pinnedSlots: body.pinnedSlots };
      const [updated] = await tx
        .update(s.calendars)
        .set({ settings, version: sql`${s.calendars.version} + 1`, updatedAt: sql`now()` })
        .where(eq(s.calendars.id, id))
        .returning();
      return updated!;
    });
    return c.json(toSummary(row));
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
  .post("/calendars/:id/meals", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const body = await jsonBody(c, MealCreate);
    const { db } = c.get("deps");
    const result = await withIdempotency(c, session.principalId, `calendars.meals.create:${id}`, body, async () => {
      const mealId = await db.transaction(async (tx) => {
        const calendar = await requireCalendar(tx, session.principalId, id, true);
        assertWritable(body.date, zonedDate(nowOf(c)));
        const ids = await slotIds(tx, calendar.id, body.date, body.slot);
        if (!slotHasRoom(ids.length)) throw slotFull();
        const base = { calendarId: calendar.id, date: body.date, slot: body.slot, position: ids.length, note: body.note, createdByPrincipalId: session.principalId, updatedByPrincipalId: session.principalId };
        let values: typeof s.meals.$inferInsert;
        if (body.kind === "recipe") {
          const recipe = await visibleRecipe(tx, session.principalId, body.recipeId);
          values = { ...base, kind: "recipe", recipeId: recipe.id, title: recipe.title, servings: body.servings ?? defaultServings(recipe) };
        } else {
          values = { ...base, kind: "free", title: body.text };
        }
        const [row] = await tx.insert(s.meals).values(values).returning({ id: s.meals.id });
        return row!.id;
      });
      return { status: 201 as const, body: await loadMeal(db, session.principalId, mealId) };
    });
    return c.json(result.body, result.status);
  })
  .patch("/meals/:id", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const body = await jsonBody(c, MealUpdate);
    const { db } = c.get("deps");
    const today = zonedDate(nowOf(c));
    await db.transaction(async (tx) => {
      const { meal, calendar } = await lockMeal(tx, session.principalId, id);
      if (meal.version !== body.expectedVersion) throw await mealConflict(tx, session.principalId, meal);
      if (body.recipeId !== undefined && meal.kind !== "recipe") throw invalid("recipeId", "Questo pasto non è una ricetta.");
      if (body.servings !== undefined && meal.kind === "free") throw invalid("servings", "Una voce libera non ha persone.");
      if (body.text !== undefined && meal.kind !== "free") throw invalid("text", "Solo una voce libera ha un testo.");
      if (body.followTable !== undefined && calendar.houseId === null) throw invalid("followTable", "Nel calendario personale le persone si scelgono a mano.");
      assertWritable(meal.date, today);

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
        const recipe = await visibleRecipe(tx, session.principalId, body.recipeId);
        Object.assign(values, { recipeId: recipe.id, title: recipe.title });
      }
      if (body.servings !== undefined) values.servings = body.servings;
      if (body.followTable !== undefined) values.servingsFollowTable = body.followTable;
      if (body.text !== undefined) values.title = body.text;
      if (body.note !== undefined) values.note = body.note;
      await tx
        .update(s.meals)
        .set({ ...values, updatedByPrincipalId: session.principalId, version: sql`${s.meals.version} + 1`, updatedAt: sql`now()` })
        .where(eq(s.meals.id, id));
    });
    return c.json(await loadMeal(db, session.principalId, id));
  })
  /** Two meals trade day, place and position in one go: both or neither (§4.4). */
  .post("/meals/swap", async (c) => {
    const session = requireAccount(c);
    const body = await jsonBody(c, MealSwap);
    const { db } = c.get("deps");
    const today = zonedDate(nowOf(c));
    await db.transaction(async (tx) => {
      const a = await lockMeal(tx, session.principalId, body.first.id);
      // The calendar is locked once, and that lock serializes every writer of its meals; both must be in it.
      const [other] = await tx.select().from(s.meals).where(and(eq(s.meals.id, body.second.id), eq(s.meals.calendarId, a.calendar.id), isNull(s.meals.deletedAt)));
      if (!other) throw notFound();
      if (a.meal.version !== body.first.expectedVersion) throw await mealConflict(tx, session.principalId, a.meal);
      if (other.version !== body.second.expectedVersion) throw await mealConflict(tx, session.principalId, other);
      assertWritable(a.meal.date, today);
      assertWritable(other.date, today);
      const bump = { updatedByPrincipalId: session.principalId, version: sql`${s.meals.version} + 1`, updatedAt: sql`now()` };
      await tx.update(s.meals).set({ date: other.date, slot: other.slot, position: other.position, ...bump }).where(eq(s.meals.id, a.meal.id));
      await tx.update(s.meals).set({ date: a.meal.date, slot: a.meal.slot, position: a.meal.position, ...bump }).where(eq(s.meals.id, other.id));
    });
    return c.json({ first: await loadMeal(db, session.principalId, body.first.id), second: await loadMeal(db, session.principalId, body.second.id) });
  })
  /** «Copia in…»: the same meal in another day and place, at its end (§4.4). */
  .post("/meals/:id/copy", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const body = await jsonBody(c, MealCopy);
    const { db } = c.get("deps");
    const result = await withIdempotency(c, session.principalId, `meals.copy:${id}`, body, async () => {
      const copyId = await db.transaction(async (tx) => {
        const { meal, calendar } = await lockMeal(tx, session.principalId, id);
        assertWritable(body.date, zonedDate(nowOf(c)));
        let title = meal.title;
        if (meal.kind === "recipe") {
          // A recipe gone or no longer visible can't be put in a new meal.
          if (!meal.recipeId) throw invalid("recipeId", "La ricetta non è più disponibile.");
          title = (
            await visibleRecipe(tx, session.principalId, meal.recipeId).catch((err: unknown) => {
              // Only «not found» means gone; a database error stays a 500.
              if (err instanceof AppError && err.status === 404) throw invalid("recipeId", "La ricetta non è più disponibile.");
              throw err;
            })
          ).title;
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
            servings: meal.servings,
            servingsFollowTable: meal.servingsFollowTable,
            note: meal.note,
            createdByPrincipalId: session.principalId,
            updatedByPrincipalId: session.principalId,
          })
          .returning({ id: s.meals.id });
        return row!.id;
      });
      return { status: 201 as const, body: await loadMeal(db, session.principalId, copyId) };
    });
    return c.json(result.body, result.status);
  })
  /** «Elimina», with «Annulla» on the page: the row stays for the restore and the nightly cleanup. */
  .delete("/meals/:id", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const raw = c.req.query("expectedVersion") ?? "";
    // Digits only: Number("") is 0 and would delete a meal at version 0.
    const expected = /^\d{1,9}$/.test(raw) ? Number(raw) : Number.NaN;
    if (!Number.isInteger(expected)) throw invalid("expectedVersion", "Manca la versione del pasto.");
    const { db } = c.get("deps");
    const now = nowOf(c);
    await db.transaction(async (tx) => {
      const { meal, calendar } = await lockMeal(tx, session.principalId, id);
      if (meal.version !== expected) throw await mealConflict(tx, session.principalId, meal);
      assertWritable(meal.date, zonedDate(now));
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
    await db.transaction(async (tx) => {
      const { meal, calendar } = await lockMeal(tx, session.principalId, id, true);
      if (!meal.deletedAt) return;
      if (now.getTime() - meal.deletedAt.getTime() > CALENDAR_LIMITS.restoreMinutes * 60_000) {
        throw new AppError(410, "GONE", "È passato troppo tempo: il pasto non si può più riportare indietro.");
      }
      assertWritable(meal.date, zonedDate(now));
      const ids = await slotIds(tx, calendar.id, meal.date, meal.slot);
      if (!slotHasRoom(ids.length)) throw slotFull();
      await tx
        .update(s.meals)
        .set({ deletedAt: null, deletedByPrincipalId: null, position: ids.length, updatedByPrincipalId: session.principalId, version: sql`${s.meals.version} + 1`, updatedAt: sql`now()` })
        .where(eq(s.meals.id, id));
    });
    return c.json(await loadMeal(db, session.principalId, id));
  });
