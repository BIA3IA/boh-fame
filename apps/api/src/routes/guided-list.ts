import { GuidedListCreate, type ShoppingList } from "@boh/contracts";
import { schema as s, type Tx } from "@boh/db";
import { freeLinesToAdd, zonedDate } from "@boh/domain";
import { sql } from "drizzle-orm";
import { Hono } from "hono";
import { houseAccess } from "../houses/access.ts";
import { AppError, notFound } from "../http/errors.ts";
import type { AppEnv } from "../http/env.ts";
import { jsonBody } from "../http/validate.ts";
import { assertPantryUnchanged, computeProposal, listContext, loadList, recipeItemValues, restockItemValues, writeSelections, type Proposal } from "../lists/service.ts";
import { assertWeekUnchanged, proposeWeek, weekListName, weekPlan, type WeekPlan, type WeekRequest } from "../lists/week.ts";
import { restockRows } from "../pantry/outlook.ts";
import { withIdempotency } from "../security/idempotency.ts";
import { requireAccount } from "../security/session.ts";
import { inTransaction } from "../transaction.ts";
import { nowOf, requireCalendar, type CalendarRow } from "./calendars.ts";
import { assertPantry, assertRange } from "./week-shopping.ts";

/**
 * «Fai una lista» (docs/algoritmi/spesa.md §3.6): one new list from the meals of some days of the
 * owner's calendar, the chosen «Da ricomprare» of its pantry and lines written by hand. Nothing is
 * written before this call; the same request twice makes one list. Locks go house, calendar,
 * like every «Fai la spesa», so a meal can't go in two lists at once.
 */
export const guidedListRoutes = new Hono<AppEnv>().post("/shopping-lists/guided", async (c) => {
  const session = requireAccount(c);
  const me = session.principalId;
  const { db, config } = c.get("deps");
  const body = await jsonBody(c, GuidedListCreate);
  const operation = "lists.guided";
  const now = nowOf(c);
  const houseId = body.houseId;
  // Access first, also for a replay: who has left the house doesn't get the list back.
  if (houseId) await houseAccess(db, houseId, me);
  // Only the calendar of whoever will own the list: mine for my list, the house's for a house list.
  let calendar: CalendarRow | null = null;
  if (body.calendar) {
    calendar = await requireCalendar(db, me, body.calendar.calendarId);
    if ((calendar.houseId ?? null) !== houseId || (!houseId && calendar.ownerPrincipalId !== me)) throw notFound();
  }
  const key = c.req.header("idempotency-key");
  const result = await withIdempotency(c, me, operation, body, async (): Promise<{ status: 200 | 201 | 202; body: ShoppingList }> => {
    if (body.calendar) assertRange(body.calendar.from, body.calendar.to, zonedDate(now));
    await assertPantry(db, me, { houseId }, body.pantryId);
    const req: WeekRequest | null = body.calendar ? { from: body.calendar.from, to: body.calendar.to, include: [] } : null;
    const week: WeekPlan | null = calendar && req ? await weekPlan(db, calendar, null, req, "Le ricette di questi giorni sono già in un'altra lista, o non ci sono più. Guarda di nuovo cosa entra.") : null;
    const context = { pantryId: body.pantryId, salesContextId: body.salesContextId, loyaltyEligibility: body.loyaltyEligibility, sufficiencyConfirmations: [], houseId };
    const proposal: Proposal = week ? await proposeWeek(db, config, me, week, null, context, now) : (await computeProposal(db, config, me, { ...context, recipes: [] }, now)).proposal;
    const chosen = new Set(body.restockIngredientIds);

    const write = async (tx: Tx): Promise<string> => {
      if (calendar && req && week) await assertWeekUnchanged(tx, calendar, null, req, week);
      await assertPantryUnchanged(tx, proposal, "La dispensa è appena cambiata. Riprova: i conti si rifanno.");
      // Read under the locks: those no longer to buy (bought, or in another list meanwhile) stay out.
      // A recipe row of the same food doesn't replace it: they are two needs (spesa.md §3.6).
      const restock =
        chosen.size > 0 && proposal.pantryId
          ? (await restockRows(tx, me, proposal.pantryId, now)).filter((r) => r.content.ingredientId !== null && chosen.has(r.content.ingredientId))
          : [];
      const free = freeLinesToAdd(body.freeItems, [...proposal.items.map((i) => i.name), ...restock.map((r) => r.content.name)]);
      if (!week && restock.length === 0 && free.length === 0) {
        throw new AppError(422, "VALIDATION_FAILED", "Non c'è più niente da mettere in lista: quello da ricomprare è già stato preso.", { fieldErrors: { restockIngredientIds: ["Niente da ricomprare."] } });
      }
      const [created] = await tx
        .insert(s.shoppingLists)
        .values({
          ...(houseId ? { houseId } : { ownerPrincipalId: me }),
          createdByPrincipalId: me,
          name: body.name ?? weekListName(now),
          ...listContext(proposal, now),
        })
        .returning({ id: s.shoppingLists.id });
      const listId = created!.id;
      await writeSelections(tx, listId, proposal);
      if (proposal.items.length) await tx.insert(s.shoppingItems).values(proposal.items.map((i) => recipeItemValues(listId, i)));
      if (restock.length) await tx.insert(s.shoppingItems).values(restock.map((r) => restockItemValues(listId, me, r)));
      if (free.length) await tx.insert(s.shoppingItems).values(free.map((name) => ({ listId, origin: "manual" as const, name, quantityText: null, department: "altro" as const, createdByPrincipalId: me })));
      return listId;
    };
    return inTransaction(db, async (tx) => {
      // The same key twice at once: the second waits here, then finds the first's answer below.
      // A personal list without a calendar has no other lock to wait on.
      if (key) await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`${operation}:${me}:${key}`}))`);
      if (houseId) await houseAccess(tx, houseId, me, true);
      if (calendar) await requireCalendar(tx, me, calendar.id, true);
      return withIdempotency(c, me, operation, body, async () => {
        const listId = await write(tx);
        return { status: 201, body: (await loadList(tx, config, me, listId, now))! };
      }, tx);
    });
  });
  return c.json(result.body, result.status);
});
