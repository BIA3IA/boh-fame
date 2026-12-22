import { CalendarShoppingCreate, CalendarShoppingQuery, RecalculateFromCalendar, type ShoppingList } from "@boh/contracts";
import { schema as s, type Database, type Tx } from "@boh/db";
import { shoppingRangeProblem, zonedDate } from "@boh/domain";
import { and, eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import { houseAccess, pantryVisible } from "../houses/access.ts";
import { AppError, notFound, versionConflict, zodFieldErrors } from "../http/errors.ts";
import type { AppEnv } from "../http/env.ts";
import { jsonBody, uuidParam } from "../http/validate.ts";
import { applyPlan, assertFoodsUnchanged, assertPantryUnchanged, FOODS_CHANGED, listContext, listPantryCondition, loadList, lockItems, planFor, recipeItemValues, requireList, restockItemValues, writeSelections, type ListRow } from "../lists/service.ts";
import { assertWeekUnchanged, canTakeMeals, proposeFromCalendar, proposeWeek, storeRecalculation, weekListName, weekPlan, weekPreview, type WeekRequest } from "../lists/week.ts";
import { restockRows } from "../pantry/outlook.ts";
import { withIdempotency } from "../security/idempotency.ts";
import { requireAccount } from "../security/session.ts";
import { nowOf, requireCalendar, type CalendarRow } from "./calendars.ts";

/**
 * «La spesa della settimana» (docs/algoritmi/calendario.md §8, A.3): from the meals of a calendar
 * to a list, and back when the calendar changes. A house calendar makes a house list, a personal
 * one a personal list. Locks always go house, calendar, list, so two members can't take the same
 * meal in two lists at once.
 */

const RANGE_MESSAGES = {
  past: ["from", "La spesa si fa da oggi in avanti."],
  order: ["to", "L'ultimo giorno viene prima del primo."],
  too_long: ["to", "Si scelgono al massimo 14 giorni."],
} as const;

function assertRange(from: string, to: string, today: string) {
  const problem = shoppingRangeProblem(from, to, today);
  if (!problem) return;
  const [field, message] = RANGE_MESSAGES[problem];
  throw new AppError(422, "VALIDATION_FAILED", message, { fieldErrors: { [field]: [message] } });
}

/** An open list these meals can go in, or 404: another owner's, archived, of a room, of another calendar. */
async function targetList(db: Database | Tx, principalId: string, calendar: CalendarRow, id: string, lock = false): Promise<ListRow> {
  const list = await requireList(db, principalId, id, lock);
  const [ok] = await db.select({ id: s.shoppingLists.id }).from(s.shoppingLists).where(and(eq(s.shoppingLists.id, id), canTakeMeals(calendar)));
  if (!ok) throw notFound();
  return list;
}

/** The pantry of a new list: one its owner may use (condivisione.md §7.4), otherwise 404. */
async function assertPantry(db: Database, principalId: string, calendar: CalendarRow, pantryId: string | null) {
  if (!pantryId) return;
  const allowed = calendar.houseId ? listPantryCondition({ houseId: calendar.houseId, ownerPrincipalId: null }, pantryId) : and(eq(s.pantries.id, pantryId), pantryVisible(principalId));
  const [p] = await db.select({ id: s.pantries.id }).from(s.pantries).where(allowed);
  if (!p) throw notFound();
}

export const weekShoppingRoutes = new Hono<AppEnv>()
  /** The summary of «Fai la spesa» for some days: nothing is written, nothing is priced. */
  .get("/calendars/:id/shopping-list/preview", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const parsed = CalendarShoppingQuery.safeParse({ from: c.req.query("from"), to: c.req.query("to"), listId: c.req.query("listId") || undefined });
    if (!parsed.success) throw new AppError(422, "VALIDATION_FAILED", "Scegli dei giorni validi.", { fieldErrors: zodFieldErrors(parsed.error) });
    const { from, to, listId } = parsed.data;
    const { db } = c.get("deps");
    const calendar = await requireCalendar(db, session.principalId, id);
    assertRange(from, to, zonedDate(nowOf(c)));
    const list = listId ? await targetList(db, session.principalId, calendar, listId) : null;
    c.header("Cache-Control", "private, no-store");
    return c.json(await weekPreview(db, calendar, list, { from, to, include: [] }));
  })
  /**
   * «Crea la lista», or the meals added to an open one. Added meals are a plain recalculation on
   * the rows as they are: ticks and rows written by hand stay (spec §15.3).
   */
  .post("/calendars/:id/shopping-list", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const { db, config } = c.get("deps");
    const me = session.principalId;
    await requireCalendar(db, me, id);
    const body = await jsonBody(c, CalendarShoppingCreate);
    const operation = `calendars.shopping:${id}`;
    const result = await withIdempotency(c, me, operation, body, async (): Promise<{ status: 200 | 201 | 202; body: ShoppingList }> => {
      const now = nowOf(c);
      const calendar = await requireCalendar(db, me, id);
      assertRange(body.from, body.to, zonedDate(now));
      const req: WeekRequest = { from: body.from, to: body.to, include: body.includeListedMealIds };
      const target = body.listId ? await targetList(db, me, calendar, body.listId) : null;
      if (target && body.expectedVersion !== undefined && target.version !== body.expectedVersion) throw versionConflict(target.version);
      if (!target) await assertPantry(db, me, calendar, body.pantryId);
      const week = await weekPlan(db, calendar, target, req);
      const context = { pantryId: body.pantryId, salesContextId: body.salesContextId, loyaltyEligibility: body.loyaltyEligibility, sufficiencyConfirmations: [] };
      const proposal = await proposeWeek(db, config, me, week, target, context, now);
      const restock = !target && body.restock && proposal.pantryId ? await restockRows(db, me, proposal.pantryId, now) : [];

      const write = async (tx: Tx): Promise<string> => {
        const list = target ? await targetList(tx, me, calendar, target.id, true) : null;
        if (list && list.version !== target!.version) throw versionConflict(list.version);
        await assertWeekUnchanged(tx, calendar, list, req, week);
        await assertPantryUnchanged(tx, proposal, "La dispensa è appena cambiata. Riprova: i conti si rifanno.", list?.version);
        if (list) {
          const items = await lockItems(tx, list.id);
          await assertFoodsUnchanged(tx, proposal, items, list.version, FOODS_CHANGED);
          await applyPlan(tx, list.id, (await planFor(tx, list.id, items, proposal, { unseen: true })).ops);
          await writeSelections(tx, list.id, proposal);
          await tx
            .update(s.shoppingLists)
            .set({ ...listContext(proposal, now), notice: null, version: sql`${s.shoppingLists.version} + 1`, updatedAt: sql`now()` })
            .where(eq(s.shoppingLists.id, list.id));
          return list.id;
        }
        const [created] = await tx
          .insert(s.shoppingLists)
          .values({
            ...(calendar.houseId ? { houseId: calendar.houseId } : { ownerPrincipalId: me }),
            createdByPrincipalId: me,
            name: body.name ?? weekListName(now),
            ...listContext(proposal, now),
          })
          .returning({ id: s.shoppingLists.id });
        await writeSelections(tx, created!.id, proposal);
        if (proposal.items.length) await tx.insert(s.shoppingItems).values(proposal.items.map((i) => recipeItemValues(created!.id, i)));
        if (restock.length) await tx.insert(s.shoppingItems).values(restock.map((r) => restockItemValues(created!.id, me, r)));
        return created!.id;
      };
      return db.transaction(async (tx) => {
        // The record of the request points to the person: before anything else, in the order of who deletes the account.
        await tx.select({ id: s.principals.id }).from(s.principals).where(eq(s.principals.id, me)).for("key share");
        if (calendar.houseId) await houseAccess(tx, calendar.houseId, me, true);
        await requireCalendar(tx, me, id, true);
        // Again under the lock: the same request twice at once makes one list, also with meals asked for on purpose.
        return withIdempotency(c, me, operation, body, async () => {
          const listId = await write(tx);
          return { status: target ? 200 : 201, body: (await loadList(tx, config, me, listId, now))! };
        }, tx);
      });
    });
    return c.json(result.body, result.status);
  })
  /** «Aggiorna la lista» (§8.3): the preview, applied like any other with `apply-recalculation`. */
  .post("/shopping-lists/:id/recalculate-from-calendar", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const { db, config } = c.get("deps");
    const now = nowOf(c);
    const list = await requireList(db, session.principalId, id);
    // The body came with the question about the unclear meals: without one, nothing was asked.
    const { listedMealIds } = c.req.header("content-type")?.includes("json") ? await jsonBody(c, RecalculateFromCalendar) : {};
    const proposal = await proposeFromCalendar(db, config, session.principalId, list, listedMealIds, now);
    return c.json(await storeRecalculation(db, list, proposal, { fromCalendar: list.calendarId }, now), 201);
  });
