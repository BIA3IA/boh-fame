import { createHash } from "node:crypto";
import {
  ConsumptionPreviewRequest,
  CookingProgressPut,
  CookingRecordCreate,
  CookingRecordPatch,
  type ConsumptionPreview,
  type CookingProgress,
  type CookingRecord,
  type CookingRecordResult,
  type CookingTimer,
  type Quantity,
} from "@boh/contracts";
import { loadEffectiveIngredients, schema as s, type Database, type Tx } from "@boh/db";
import { zonedDate } from "@boh/domain";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { Hono } from "hono";
import { AppError, notFound, versionConflict } from "../http/errors.ts";
import type { AppEnv } from "../http/env.ts";
import { jsonBody, uuidParam } from "../http/validate.ts";
import { evaluateRecipes, recipeVisible } from "../pricing/quote-service.ts";
import { accountIdOf, requireAccount, requireSession } from "../security/session.ts";
import { pantryVisible } from "../houses/access.ts";
import { holdRecipes, inTransaction } from "../transaction.ts";
import { assertCookable, cookName, markCooked, mealOperationId, recordOfCooking, takenBack } from "../calendar/cooked.ts";
import { requireCalendarPantry } from "../calendar/pantry.ts";
import { calendarVisible, loadMeal, lockMeal, requireCalendar } from "./calendars.ts";
import { applyInventoryEvent, loadPantryDetail } from "./pantries.ts";
import { baseColumns, loadExtras, toSummary, type BaseRow } from "./recipes.ts";

type Db = Database | Tx;
type RecordRow = typeof s.cookingRecords.$inferSelect;
interface StoredConsumption {
  pantryId: string;
  pantryName: string;
  adjustments: Array<{ ingredientId: string; name: string; quantity: Quantity }>;
  notSubtracted: Array<{ ingredientId: string; quantity: Quantity }>;
}

const nowOf = (c: { get: (k: "deps") => { now?: () => Date } }) => c.get("deps").now?.() ?? new Date();

/** A revision the caller may see; 404 otherwise, without saying why (AC-49). */
async function visibleVersion(db: Db, principalId: string | null, versionId: string) {
  const [row] = await db
    .select({ recipeId: s.recipes.id, title: s.recipeVersions.title })
    .from(s.recipeVersions)
    .innerJoin(s.recipes, eq(s.recipes.id, s.recipeVersions.recipeId))
    .where(and(eq(s.recipeVersions.id, versionId), recipeVisible(principalId)));
  if (!row) throw notFound();
  return row;
}

async function toRecords(db: Db, principalId: string, rows: RecordRow[]): Promise<CookingRecord[]> {
  const recipeIds = [...new Set(rows.map((r) => r.recipeId).filter((x): x is string => x !== null))];
  const cards = new Map<string, ReturnType<typeof toSummary>>();
  if (recipeIds.length) {
    const recipeRows = (await db
      .select(baseColumns)
      .from(s.recipes)
      .innerJoin(s.recipeVersions, eq(s.recipeVersions.id, s.recipes.currentVersionId))
      .innerJoin(s.recipeSources, eq(s.recipeSources.id, s.recipes.sourceId))
      .where(and(inArray(s.recipes.id, recipeIds), recipeVisible(principalId)))) as BaseRow[];
    const extras = await loadExtras(db as Database, recipeRows, principalId);
    for (const r of recipeRows) cards.set(r.id, toSummary(r, extras, principalId));
  }
  // «Dal calendario di Casa Milano»: only while the reader still sees that calendar.
  const mealIds = rows.map((r) => r.mealId).filter((x): x is string => x !== null);
  const calendars = new Map<string, { houseName: string | null }>();
  if (mealIds.length) {
    const from = await db
      .select({ mealId: s.meals.id, houseName: s.houses.name })
      .from(s.meals)
      .innerJoin(s.calendars, eq(s.calendars.id, s.meals.calendarId))
      .leftJoin(s.houses, eq(s.houses.id, s.calendars.houseId))
      .where(and(inArray(s.meals.id, mealIds), calendarVisible(principalId)));
    for (const m of from) calendars.set(m.mealId, { houseName: m.houseName });
  }
  return rows.map((r) => {
    const c = r.consumption as StoredConsumption | null;
    return {
      id: r.id,
      recipeId: r.recipeId,
      recipeVersionId: r.recipeVersionId,
      title: r.title,
      recipe: r.recipeId ? (cards.get(r.recipeId) ?? null) : null,
      servings: r.servings,
      cookedAt: r.cookedAt.toISOString(),
      feedback: r.feedback,
      note: r.note,
      consumption: c ? { pantryId: r.pantryId, pantryName: c.pantryName, adjustments: c.adjustments, notSubtracted: c.notSubtracted } : null,
      calendar: r.mealId ? (calendars.get(r.mealId) ?? null) : null,
      version: r.version,
    };
  });
}

/** «Giulia l'ha già segnato»: also when the answer of the first try got lost and this is its replay. */
async function cookedBefore(db: Db, principalId: string, outcome: { row: RecordRow; replayed: boolean; meal: { meal: typeof s.meals.$inferSelect; calendar: typeof s.calendars.$inferSelect } | null }): Promise<CookingRecordResult["alreadyCooked"]> {
  let on = outcome.meal;
  if (!on && outcome.replayed && outcome.row.mealId) {
    const [found] = await db
      .select({ meal: s.meals, calendar: s.calendars })
      .from(s.meals)
      .innerJoin(s.calendars, eq(s.calendars.id, s.meals.calendarId))
      .where(and(eq(s.meals.id, outcome.row.mealId), calendarVisible(principalId)));
    if (found?.meal.cookedAt && found.meal.cookedByPrincipalId !== principalId) on = found;
  }
  if (!on) return null;
  return { byMe: on.meal.cookedByPrincipalId === principalId, name: await cookName(db, on.calendar, on.meal.cookedByPrincipalId) };
}

export const cookingRoutes = new Hono<AppEnv>()
  .get("/cooking-progress/:recipeVersionId", async (c) => {
    const session = requireSession(c);
    const versionId = uuidParam(c, "recipeVersionId");
    const { db } = c.get("deps");
    await visibleVersion(db, accountIdOf(c), versionId);
    const [row] = await db
      .select()
      .from(s.cookingProgress)
      .where(and(eq(s.cookingProgress.principalId, session.principalId), eq(s.cookingProgress.recipeVersionId, versionId)));
    const out: CookingProgress = row
      ? { recipeVersionId: versionId, stepIndex: row.stepIndex, timers: row.timers as CookingTimer[], version: row.version, updatedAt: row.updatedAt.toISOString() }
      : { recipeVersionId: versionId, stepIndex: 0, timers: [], version: 0, updatedAt: nowOf(c).toISOString() };
    c.header("Cache-Control", "private, no-store");
    return c.json(out);
  })
  /** Step and timer end instants, per session and revision (spec §16.1). */
  .put("/cooking-progress/:recipeVersionId", async (c) => {
    const session = requireSession(c);
    const versionId = uuidParam(c, "recipeVersionId");
    const body = await jsonBody(c, CookingProgressPut);
    const { db } = c.get("deps");
    await visibleVersion(db, accountIdOf(c), versionId);
    const [row] = await db
      .insert(s.cookingProgress)
      .values({ principalId: session.principalId, recipeVersionId: versionId, stepIndex: body.stepIndex, timers: body.timers })
      .onConflictDoUpdate({
        target: [s.cookingProgress.principalId, s.cookingProgress.recipeVersionId],
        set: { stepIndex: body.stepIndex, timers: body.timers, version: sql`${s.cookingProgress.version} + 1`, updatedAt: sql`now()` },
      })
      .returning();
    const out: CookingProgress = { recipeVersionId: versionId, stepIndex: row!.stepIndex, timers: row!.timers as CookingTimer[], version: row!.version, updatedAt: row!.updatedAt.toISOString() };
    return c.json(out);
  })
  /** What "Ho cucinato" would take from the pantry: a proposal, never applied by itself. */
  .post("/cooking-records/preview", async (c) => {
    const session = requireAccount(c);
    const body = await jsonBody(c, ConsumptionPreviewRequest);
    const { db, config } = c.get("deps");
    if (body.mealId) {
      const [meal] = await db.select({ calendarId: s.meals.calendarId }).from(s.meals).where(and(eq(s.meals.id, body.mealId), isNull(s.meals.deletedAt)));
      if (!meal) throw notFound();
      await requireCalendarPantry(db, session.principalId, await requireCalendar(db, session.principalId, meal.calendarId), body.pantryId);
    }
    const ev = await evaluateRecipes(
      db,
      config,
      session.principalId,
      { recipes: [body.recipe], pantryId: body.pantryId, expectedPantryVersion: null, salesContextId: null, loyaltyEligibility: false, productOverrides: [], sufficiencyConfirmations: [], budget: null, people: null },
      nowOf(c),
    );
    const out: ConsumptionPreview = {
      pantryId: ev.pantry!.id,
      pantryName: ev.pantry!.name,
      pantryVersion: ev.pantry!.version,
      items: ev.result.requirements
        .filter((r) => r.ingredient !== null)
        .map((r) => ({
          ingredientId: r.ingredient!.id,
          name: r.name,
          required: r.required !== null ? { value: r.required, unit: r.baseUnit } : null,
          fromPantry: Number(r.allocated) > 0 ? { value: r.allocated, unit: r.baseUnit } : null,
          presenceUnknown: r.presenceUnknownLotIds.length > 0,
        })),
    };
    return c.json(out);
  })
  /**
   * "Ho cucinato" (spec §16.1): record and explicit consumption in one
   * transaction, keyed by the operation id, so a retry changes nothing (AC-34, AC-46).
   * On a calendar meal (calendario.md §9.1) the pantry event takes the meal's identity instead:
   * two people, or two tabs, make it drop once, and whoever comes second gets their history line.
   */
  .post("/cooking-records", async (c) => {
    const session = requireAccount(c);
    const body = await jsonBody(c, CookingRecordCreate);
    const { db } = c.get("deps");
    const payloadHash = createHash("sha256")
      .update(JSON.stringify({ v: body.recipeVersionId, s: body.servings, f: body.feedback, n: body.note, c: body.consumption, ...(body.mealId ? { m: body.mealId } : {}) }))
      .digest("hex");
    let now = nowOf(c);
    const outcome = await inTransaction(db, async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`cook:${session.principalId}:${body.operationId}`}))`);
      const [existing] = await tx
        .select()
        .from(s.cookingRecords)
        .where(and(eq(s.cookingRecords.ownerPrincipalId, session.principalId), eq(s.cookingRecords.operationId, body.operationId)));
      if (existing) {
        // Of a cooking taken back since: answering it again would say «Cucinato» of a meal that is not.
        if (existing.mealId && (await takenBack(tx, existing.mealId, existing.cookedAt))) {
          throw new AppError(409, "IDEMPOTENCY_CONFLICT", "Intanto questo pasto è cambiato: la conferma di prima non vale più. Controlla e riprova.");
        }
        if (existing.payloadHash !== payloadHash) throw new AppError(409, "IDEMPOTENCY_CONFLICT", "Questa conferma è già stata registrata con dati diversi.");
        return { row: existing, replayed: true, meal: null };
      }
      // The calendar first (condivisione.md A.4): every write on its meals waits here.
      const on = body.mealId ? await lockMeal(tx, session.principalId, body.mealId) : null;
      // Read once it is one's turn, and never before the cooking it adds to: a line older than
      // `meals.cooked_at` would not count as of this cooking (`recordOfCooking`).
      now = new Date(Math.max(nowOf(c).getTime(), on?.meal.cookedAt?.getTime() ?? 0));
      if (on) {
        await assertCookable(tx, session.principalId, on.meal, on.calendar, zonedDate(now));
        const mine = await recordOfCooking(tx, session.principalId, on.meal);
        if (mine) return { row: mine, replayed: true, meal: on };
      }
      let versionId = body.recipeVersionId;
      let version = await visibleVersion(tx, session.principalId, versionId);
      if (on && version.recipeId !== on.meal.recipeId) {
        throw new AppError(409, "VERSION_CONFLICT", "La ricetta di questo pasto è appena cambiata. Ricarica e riprova.", {
          currentVersion: on.meal.version,
          retryable: true,
          details: { meal: await loadMeal(tx, session.principalId, on.meal.id, now) },
        });
      }
      const already = on !== null && on.meal.cookedAt !== null;
      // Who comes second ate what was cooked, also if the recipe was edited since.
      if (already && on.meal.cookedRecipeVersionId) {
        versionId = on.meal.cookedRecipeVersionId;
        version = await visibleVersion(tx, session.principalId, versionId);
      }
      let consumption: StoredConsumption | null = null;
      let eventId: string | null = null;
      if (body.consumption && !already) {
        if (on) await requireCalendarPantry(tx, session.principalId, on.calendar, body.consumption.pantryId);
        const { pantryId, adjustments } = body.consumption;
        // Names as the cook sees them: a merged ingredient by its target's name, someone else's
        // private one as missing (alimenti.md §3.4, §3.6).
        const names = await loadEffectiveIngredients(tx, adjustments.map((a) => a.ingredientId), session.principalId);
        if (adjustments.some((a) => !names.has(a.ingredientId))) throw new AppError(422, "VALIDATION_FAILED", "Un ingrediente non esiste.");
        const nameOf = new Map([...names].map(([id, i]) => [id, i.canonicalName]));
        let notSubtracted: StoredConsumption["notSubtracted"] = [];
        // The pantry comes before the recipe (condivisione.md A.4). Applying lines takes it; with none the
        // record only points to it, and that is a key share, taken here and not by the insert below.
        const visible = tx.select({ name: s.pantries.name }).from(s.pantries).where(and(eq(s.pantries.id, pantryId), pantryVisible(session.principalId)));
        let pantry: { name: string } | undefined;
        if (adjustments.length) {
          const applied = await applyInventoryEvent(tx, session.principalId, pantryId, { operationId: on ? mealOperationId(on.meal) : `cook:${body.operationId}`, type: "consumption", adjustments }, now);
          eventId = applied.eventId;
          notSubtracted = applied.notSubtracted;
          [pantry] = await visible;
        } else {
          [pantry] = await visible.for("key share");
        }
        if (!pantry) throw notFound();
        consumption = { pantryId, pantryName: pantry.name, adjustments: adjustments.map((a) => ({ ...a, name: nameOf.get(a.ingredientId)! })), notSubtracted };
      }
      if (!(await holdRecipes(tx, [version.recipeId])).has(version.recipeId)) throw notFound();
      if (on && !already) await markCooked(tx, session.principalId, on.meal, { versionId, title: version.title, at: now, servings: body.servings });
      const [row] = await tx
        .insert(s.cookingRecords)
        .values({
          ownerPrincipalId: session.principalId,
          operationId: body.operationId,
          payloadHash,
          recipeId: version.recipeId,
          recipeVersionId: versionId,
          title: version.title,
          servings: body.servings,
          feedback: body.feedback,
          note: body.note,
          pantryId: consumption?.pantryId ?? null,
          mealId: body.mealId ?? null,
          inventoryEventId: eventId,
          consumption,
          cookedAt: now,
        })
        .returning();
      return { row: row!, replayed: false, meal: already ? on : null };
    });
    const [record] = await toRecords(db, session.principalId, [outcome.row]);
    const pantry = outcome.row.pantryId ? await loadPantryDetail(db, session.principalId, outcome.row.pantryId, now) : null;
    const alreadyCooked = await cookedBefore(db, session.principalId, outcome);
    const out: CookingRecordResult = { record: record!, replayed: outcome.replayed, pantry, alreadyCooked };
    return c.json(out, outcome.replayed ? 200 : 201);
  })
  .get("/cooking-records", async (c) => {
    const session = requireAccount(c);
    const { db } = c.get("deps");
    const rows = await db
      .select()
      .from(s.cookingRecords)
      .where(eq(s.cookingRecords.ownerPrincipalId, session.principalId))
      .orderBy(desc(s.cookingRecords.cookedAt), desc(s.cookingRecords.id))
      .limit(200);
    c.header("Cache-Control", "private, no-store");
    return c.json({ items: await toRecords(db, session.principalId, rows) });
  })
  .patch("/cooking-records/:id", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const body = await jsonBody(c, CookingRecordPatch);
    const { db } = c.get("deps");
    const owned = and(eq(s.cookingRecords.id, id), eq(s.cookingRecords.ownerPrincipalId, session.principalId));
    const [current] = await db.select().from(s.cookingRecords).where(owned);
    if (!current) throw notFound();
    const patch = { ...(body.feedback !== undefined ? { feedback: body.feedback } : {}), ...(body.note !== undefined ? { note: body.note } : {}) };
    const same = Object.entries(patch).every(([k, v]) => (current as Record<string, unknown>)[k] === v);
    let row = current;
    if (!same) {
      const [updated] = await db
        .update(s.cookingRecords)
        .set({ ...patch, version: sql`${s.cookingRecords.version} + 1` })
        .where(and(owned, eq(s.cookingRecords.version, body.expectedVersion)))
        .returning();
      if (!updated) throw versionConflict(current.version);
      row = updated;
    }
    return c.json((await toRecords(db, session.principalId, [row]))[0]);
  })
  /** Removes the entry from the history; a consumption already applied stays applied. */
  .delete("/cooking-records/:id", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const deleted = await c
      .get("deps")
      .db.delete(s.cookingRecords)
      .where(and(eq(s.cookingRecords.id, id), eq(s.cookingRecords.ownerPrincipalId, session.principalId)))
      .returning({ id: s.cookingRecords.id });
    if (deleted.length === 0) throw notFound();
    return c.body(null, 204);
  });
