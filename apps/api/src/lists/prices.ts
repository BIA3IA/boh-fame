import type { ListPrices } from "@boh/contracts";
import { schema as s, type Database, type Tx } from "@boh/db";
import { onlyPrices, zonedDate } from "@boh/domain";
import { eq } from "drizzle-orm";
import type { Config } from "../config.ts";
import { AppError, versionConflict } from "../http/errors.ts";
import { evaluateAt, loadNeeds, storeQuote } from "../pricing/quote-service.ts";
import { loadVisibleContext } from "../pricing/visibility.ts";
import { inTransaction } from "../transaction.ts";
import { applyPlan, existingOf, lockItems, ownQuoteId, planFor, requestOf, requireList, rowsOf, type ListRow } from "./service.ts";
import { earlierOf } from "./reserved.ts";
import { storedRecipes, withCalendar } from "./week-meals.ts";
import { asStored, stillToCook } from "./week.ts";

/** The list as it is, with the prices of now. Null: no store this person can use, or nothing left to cook. */
async function computedNow(db: Database, config: Config, principalId: string, asked: ListRow, now: Date) {
  const ctx = asked.salesContextId ? await loadVisibleContext(db, config, asked.salesContextId, principalId) : null;
  if (!ctx) return null;
  const { list, calendar } = await withCalendar(db, asked);
  const { rows: stored } = await storedRecipes(db, list, calendar);
  const today = zonedDate(now);
  const { live } = stillToCook(stored.map(asStored), stored, today);
  if (live.length === 0) return null;
  const request = requestOf({
    recipes: live.map((r) => r.input),
    pantryId: list.pantryId,
    salesContextId: list.salesContextId,
    loyaltyEligibility: list.loyaltyEligibility,
    shoppingDate: list.shoppingDate,
    sufficiencyConfirmations: [],
    houseId: list.houseId,
    earlier: await earlierOf(db, principalId, list, calendar, stored.flatMap((r) => (r.meal?.id ? [r.meal.id] : [])), today),
    allowedVersionIds: new Set(stored.flatMap((r) => (r.recipeVersionId ? [r.recipeVersionId] : []))),
  });
  const evaluation = await evaluateAt(db, config, principalId, request, await loadNeeds(db, principalId, request, now), ctx, now);
  const { items, coveredByPantry } = await rowsOf(db, evaluation);
  const selections = stored.map((r, position) => ({ position, recipeId: r.recipeId, recipeVersionId: r.recipeVersionId, title: r.title, input: r.input }));
  return { evaluation, proposal: { items, coveredByPantry, selections, pantryId: list.pantryId } };
}

async function pricesOf(db: Database | Tx, listId: string, items: Awaited<ReturnType<typeof lockItems>>, proposal: Parameters<typeof planFor>[3]) {
  return onlyPrices(items.map((i) => existingOf(i)), await planFor(db, listId, items, proposal));
}

/**
 * What the rows still to buy cost now, when it is not what the list says. In a house list only who
 * computed it last is told: cards and hand-written prices are of each person, so two members would
 * keep changing each other's prices back.
 */
export async function listPrices(db: Database, config: Config, principalId: string, list: ListRow, now: Date): Promise<ListPrices> {
  const none = { version: list.version, changes: [] };
  if (list.status !== "active" || (list.houseId && !(await ownQuoteId(db, principalId, list.sourceQuoteId)))) return none;
  const computed = await computedNow(db, config, principalId, list, now);
  if (!computed) return none;
  const items = await db.select().from(s.shoppingItems).where(eq(s.shoppingItems.listId, list.id));
  // Ticked rows are told too, as if still to buy: the page leaves them out, and has them when a tick is taken back.
  const open = items.map((i) => (i.topUp ? i : { ...i, checked: false }));
  return { ...none, changes: (await pricesOf(db, list.id, open, computed.proposal)).changes };
}

/** «Aggiorna i prezzi»: computed again here, never taken from the browser. A row ticked meanwhile keeps its price. */
export async function updateListPrices(db: Database, config: Config, principalId: string, id: string, expectedVersion: number, now: Date): Promise<void> {
  const asked = await requireList(db, principalId, id);
  if (asked.version !== expectedVersion) throw versionConflict(asked.version);
  const computed = await computedNow(db, config, principalId, asked, now);
  if (!computed) throw new AppError(422, "VALIDATION_FAILED", "Qui non ci sono prezzi da aggiornare: la lista non ha un negozio che puoi vedere, o non resta niente da cucinare.");
  const quote = await storeQuote(db, principalId, computed.evaluation, now);
  await inTransaction(db, async (tx) => {
    const list = await requireList(tx, principalId, id, true);
    if (list.version !== expectedVersion) throw versionConflict(list.version);
    const { ops, complete } = await pricesOf(tx, id, await lockItems(tx, id), computed.proposal);
    await applyPlan(tx, id, ops);
    await tx
      .update(s.shoppingLists)
      // With rows left for «Ricalcola» the list is not all of today.
      .set({ sourceQuoteId: quote.quoteId, ...(complete ? { computedAt: now } : {}), version: list.version + 1, updatedAt: now })
      .where(eq(s.shoppingLists.id, id));
  });
}
