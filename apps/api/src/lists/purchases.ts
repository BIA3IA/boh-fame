import { createHash } from "node:crypto";
import type { ItemRestock, ListPurchasesCreate, ListPurchasesResult, ProposedItem, PurchaseAdjustment } from "@boh/contracts";
import { loadEffectiveIngredients, schema as s, type Tx } from "@boh/db";
import { purchasePackaging } from "@boh/domain";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { z } from "zod";
import { AppError, notFound } from "../http/errors.ts";
import { applyInventoryEvent } from "../routes/pantries.ts";
import { listPantryCondition, LOOKED_AT, pantryFoods, requireList, settledRow } from "./service.ts";

type Body = z.output<typeof ListPurchasesCreate>;

/**
 * «Aggiungi gli acquisti alla dispensa» (docs/algoritmi/frigo.md §4.1, A.6; spesa.md §5.5).
 *
 * In one transaction: lock the list (two people pressing at once are served one after the
 * other), check the pantry is one this list may use (condivisione.md §7.4: a house list only
 * its house's, a personal list the owner's or one of their houses'), skip the rows already
 * added, write one purchase event and mark the rows. The operation id is the browser's,
 * prefixed with the list (`list:<listId>:<id>`): a retry replays the first answer, and the
 * same id with other rows is a conflict, never a second purchase.
 *
 * A row bought for several ingredients goes in as the one the person chose, only among those it
 * was really bought for (`pantryFoods`); with one left to choose, as that one. The eggs bought for
 * the yolks go in as eggs, what stood in for a food the shop didn't have goes in as what it is.
 */
export async function addPurchases(tx: Tx, principalId: string, listId: string, body: Body, now: Date): Promise<Omit<ListPurchasesResult, "list">> {
  // Pantry first, then the list: the order of `DELETE /pantries/:id`, whose SET NULL reaches
  // the list's row. The other way round, the two could wait on each other.
  const unlocked = await requireList(tx, principalId, listId);
  const [pantry] = await tx.select({ id: s.pantries.id }).from(s.pantries).where(listPantryCondition(unlocked, body.pantryId)).for("update");
  if (!pantry) throw notFound();
  await requireList(tx, principalId, listId, true);

  const operationId = `list:${listId}:${body.operationId}`;
  const requestHash = createHash("sha256").update(JSON.stringify({ pantryId: pantry.id, lines: body.lines })).digest("hex");
  // The id belongs to the list, whatever pantry it went into: a retry towards another pantry
  // with the same id is a conflict, never a second purchase.
  const [existing] = await tx
    .select({ id: s.inventoryEvents.id, result: s.inventoryEvents.result })
    .from(s.inventoryEvents)
    .where(eq(s.inventoryEvents.operationId, operationId))
    .limit(1);
  if (existing) {
    const from = (existing.result as { fromList?: { listId: string; itemIds: string[]; alreadyAdded?: string[]; requestHash: string } }).fromList;
    if (!from || from.listId !== listId || from.requestHash !== requestHash) {
      throw new AppError(409, "IDEMPOTENCY_CONFLICT", "Questa operazione è già stata registrata con dati diversi.");
    }
    return { eventId: existing.id, operationId: body.operationId, replayed: true, pantryId: pantry.id, added: from.itemIds, alreadyAdded: from.alreadyAdded ?? [] };
  }

  const ids = body.lines.map((l) => l.itemId);
  const rows = await tx.select().from(s.shoppingItems).where(and(eq(s.shoppingItems.listId, listId), inArray(s.shoppingItems.id, ids)));
  // A row of another list, or one removed meanwhile: as for any id that is not yours.
  if (rows.length !== ids.length) throw notFound();
  const byId = new Map(rows.map((r) => [r.id, r]));
  const effective = await loadEffectiveIngredients(
    tx,
    [...rows.flatMap((r) => (r.content as ProposedItem | null)?.ingredientId ?? []), ...body.lines.flatMap((l) => l.ingredientId ?? [])],
    principalId,
  );
  const choices = await pantryFoods(tx, rows, principalId);

  const added: string[] = [];
  const alreadyAdded: string[] = [];
  const adjustments: PurchaseAdjustment[] = [];
  for (const line of body.lines) {
    const row = byId.get(line.itemId)!;
    if (row.addedToPantryAt) {
      alreadyAdded.push(row.id);
      continue;
    }
    const content = ((await settledRow(tx, row)).content as ProposedItem | null) ?? null;
    // What was chosen, read as the page read it: two foods may have been merged since.
    const chosen = line.ingredientId && (effective.get(line.ingredientId)?.id ?? line.ingredientId);
    const refuse = (why: string, field: string) => new AppError(422, "VALIDATION_FAILED", `«${row.name}» ${why}`, { fieldErrors: { lines: [field] } });
    const foods = choices.get(row.id);
    let ingredientId: string;
    if (foods) {
      if (foods.length === 0 && content?.ingredientId) throw refuse("usa un alimento che non vedi: toglilo dalla scelta e aggiungilo a mano.", "Alimento non visibile");
      if (foods.length === 0) throw refuse("vale per più ingredienti, ma non riusciamo a dire quali: aggiungili alla dispensa a mano.", "Ingredienti non noti");
      if (!chosen && foods.length > 1) throw refuse(`vale per più ingredienti: scegli quale mettere in dispensa tra ${foods.map((x) => x.name).join(", ")}.`, "Ingrediente da scegliere");
      const food = chosen ? foods.find((x) => x.ingredientId === chosen) : foods[0];
      if (!food) throw refuse(`va in dispensa solo come ${foods.map((x) => x.name).join(" o ")}: ricarica la lista e scegli di nuovo.`, "Ingrediente di un'altra riga");
      ingredientId = food.ingredientId;
    } else {
      // A manual row is a note («tovaglioli»), never reinterpreted as an ingredient (spec §15.1).
      if (row.origin === "manual" || !content?.ingredientId) throw refuse("non è un alimento della lista: aggiungilo alla dispensa a mano.", "Riga senza alimento");
      // Someone else's private ingredient (a house list) is unknown here: say which row.
      const own = effective.get(content.ingredientId);
      if (!own) throw refuse("usa un alimento che non vedi: toglilo dalla scelta e aggiungilo a mano.", "Alimento non visibile");
      if (chosen && chosen !== own.id) throw refuse("è un altro ingrediente: ricarica la lista e riprova.", "Ingrediente di un'altra riga");
      ingredientId = content.ingredientId;
    }
    const { packages, packageQuantity } = purchasePackaging(content, line.quantity);
    adjustments.push({
      ingredientId,
      quantity: line.quantity,
      ...(packages !== null ? { packages } : {}),
      ...(packageQuantity !== null ? { packageQuantity } : {}),
      ...(line.expiresOn !== null ? { expiresOn: line.expiresOn } : {}),
      // Bought because «Da ricomprare» said so, from a fact (frigo.md §5.3, A.2): written now, never recomputed.
      // «Dai un'occhiata prima di uscire» is no such fact: whoever looked decided, as for anything bought on one's own.
      ...(row.origin === "restock" && (row.restock as ItemRestock | null)?.reason !== "looked" ? { fromRestock: "fact" as const } : {}),
    });
    added.push(row.id);
  }
  if (adjustments.length === 0) return { eventId: null, operationId: body.operationId, replayed: false, pantryId: pantry.id, added, alreadyAdded };

  const { eventId } = await applyInventoryEvent(tx, principalId, pantry.id, { operationId, type: "purchase", adjustments }, now, { fromList: { listId, itemIds: added, alreadyAdded, requestHash } });
  // Like a tick, being in the pantry is not an edit of the row: `version` stays, so whoever is
  // writing the price paid on the same row gets no conflict (condivisione.md §10.1).
  await tx
    .update(s.shoppingItems)
    // Whether it is enough is for the pantry to say now, at the next recalculation.
    .set({ ...LOOKED_AT, addedToPantryAt: sql`now()`, addedToPantryEventId: eventId, addedToPantryByPrincipalId: principalId })
    .where(and(inArray(s.shoppingItems.id, added), isNull(s.shoppingItems.addedToPantryAt)));
  return { eventId, operationId: body.operationId, replayed: false, pantryId: pantry.id, added, alreadyAdded };
}
