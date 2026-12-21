import { createHash } from "node:crypto";
import type { ListPurchasesCreate, ListPurchasesResult, ProposedItem, PurchaseAdjustment } from "@boh/contracts";
import { loadEffectiveIngredients, schema as s, type Tx } from "@boh/db";
import { purchasePackaging } from "@boh/domain";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { z } from "zod";
import { AppError, notFound } from "../http/errors.ts";
import { applyInventoryEvent } from "../routes/pantries.ts";
import { listPantryCondition, requireList } from "./service.ts";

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
  // with the same id is a conflict, never a second purchase. The list's rows lead to it.
  const [existing] = await tx
    .select({ id: s.inventoryEvents.id, result: s.inventoryEvents.result })
    .from(s.inventoryEvents)
    .where(
      and(
        eq(s.inventoryEvents.operationId, operationId),
        inArray(s.inventoryEvents.id, tx.select({ id: s.shoppingItems.addedToPantryEventId }).from(s.shoppingItems).where(eq(s.shoppingItems.listId, listId))),
      ),
    )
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
    rows.flatMap((r) => ((r.content as ProposedItem | null)?.ingredientId ? [(r.content as ProposedItem).ingredientId!] : [])),
    principalId,
  );

  const added: string[] = [];
  const alreadyAdded: string[] = [];
  const adjustments: PurchaseAdjustment[] = [];
  for (const line of body.lines) {
    const row = byId.get(line.itemId)!;
    if (row.addedToPantryAt) {
      alreadyAdded.push(row.id);
      continue;
    }
    const content = (row.content as ProposedItem | null) ?? null;
    // A manual row is a note («tovaglioli»), never reinterpreted as an ingredient (spec §15.1).
    if (row.origin === "manual" || !content?.ingredientId) {
      throw new AppError(422, "VALIDATION_FAILED", `«${row.name}» non è un alimento della lista: aggiungilo alla dispensa a mano.`, { fieldErrors: { lines: ["Riga senza alimento"] } });
    }
    // Someone else's private ingredient (a house list) is unknown here: say which row.
    if (!effective.has(content.ingredientId)) {
      throw new AppError(422, "VALIDATION_FAILED", `«${row.name}» usa un alimento che non vedi: toglilo dalla scelta e aggiungilo a mano.`, { fieldErrors: { lines: ["Alimento non visibile"] } });
    }
    const { packages, packageQuantity } = purchasePackaging(content, line.quantity);
    adjustments.push({
      ingredientId: content.ingredientId,
      quantity: line.quantity,
      ...(packages !== null ? { packages } : {}),
      ...(packageQuantity !== null ? { packageQuantity } : {}),
      ...(line.expiresOn !== null ? { expiresOn: line.expiresOn } : {}),
      // Bought because «Da ricomprare» said so, from a fact (frigo.md §5.3, A.2): written now, never recomputed.
      ...(row.origin === "restock" ? { fromRestock: "fact" as const } : {}),
    });
    added.push(row.id);
  }
  if (adjustments.length === 0) return { eventId: null, operationId: body.operationId, replayed: false, pantryId: pantry.id, added, alreadyAdded };

  const { eventId } = await applyInventoryEvent(tx, principalId, pantry.id, { operationId, type: "purchase", adjustments }, now, { fromList: { listId, itemIds: added, alreadyAdded, requestHash } });
  // Like a tick, being in the pantry is not an edit of the row: `version` stays, so whoever is
  // writing the price paid on the same row gets no conflict (condivisione.md §10.1).
  await tx
    .update(s.shoppingItems)
    .set({ addedToPantryAt: sql`now()`, addedToPantryEventId: eventId, addedToPantryByPrincipalId: principalId })
    .where(and(inArray(s.shoppingItems.id, added), isNull(s.shoppingItems.addedToPantryAt)));
  return { eventId, operationId: body.operationId, replayed: false, pantryId: pantry.id, added, alreadyAdded };
}
