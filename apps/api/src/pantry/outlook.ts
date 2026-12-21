import type { ExpiringLot, PantryOutlook, PantryStaple, ProposedItem, Quantity, RestockItem } from "@boh/contracts";
import { effectiveIngredients, loadEffectiveIngredients, schema as s, type Database, type Tx } from "@boh/db";
import { classifyExpiry, departmentOf, fromBase, recordedOf, restockFromFacts, zonedDate } from "@boh/domain";
import { and, asc, desc, eq, inArray, isNull } from "drizzle-orm";
import { listVisible } from "../houses/access.ts";
import { dec } from "../pricing/visibility.ts";
import { loadPantryDetail } from "../routes/pantries.ts";

type Db = Database | Tx;

/** Purchases read for the package of the last time (frigo.md A.4): plenty for a household. */
const RECENT_PURCHASES = 300;

/**
 * One package of the last purchase of each ingredient in the pantry, by the ingredient it reads
 * as for the caller (a merged one as its target), or the whole of it when the package is not
 * known (frigo.md A.4). Only the newest purchases are read.
 */
async function lastPackages(db: Db, principalId: string, pantryId: string): Promise<Map<string, Quantity>> {
  const events = await db
    .select({ adjustments: s.inventoryEvents.adjustments })
    .from(s.inventoryEvents)
    .where(and(eq(s.inventoryEvents.pantryId, pantryId), eq(s.inventoryEvents.type, "purchase")))
    .orderBy(desc(s.inventoryEvents.createdAt), desc(s.inventoryEvents.id))
    .limit(RECENT_PURCHASES);
  const lines = events.flatMap((e) => (Array.isArray(e.adjustments) ? (e.adjustments as Array<{ ingredientId?: string; quantity?: Quantity | null; packageQuantity?: Quantity | null }>) : []));
  const effective = await loadEffectiveIngredients(db, lines.flatMap((l) => (l.ingredientId ? [l.ingredientId] : [])), principalId);
  const out = new Map<string, Quantity>();
  for (const l of lines) {
    const id = l.ingredientId ? effective.get(l.ingredientId)?.id : undefined;
    const q = l.packageQuantity ?? l.quantity ?? null;
    if (id && q && !out.has(id)) out.set(id, q);
  }
  return out;
}

/** The staples of a pantry as the caller reads them: merged ones as their target, once; another member's private ingredient is not shown. */
export async function loadStaples(db: Db, principalId: string, pantryId: string) {
  const eff = effectiveIngredients(principalId);
  const rows = await db
    .select({ staple: s.pantryStaples, ingredientId: eff.id, name: eff.canonicalName, dimension: eff.baseDimension })
    .from(s.pantryStaples)
    .innerJoin(eff, eq(eff.sourceId, s.pantryStaples.ingredientId))
    .where(eq(s.pantryStaples.pantryId, pantryId))
    .orderBy(asc(eff.canonicalName), asc(s.pantryStaples.createdAt), asc(s.pantryStaples.id));
  const seen = new Set<string>();
  return rows.filter((r) => (seen.has(r.ingredientId) ? false : (seen.add(r.ingredientId), true)));
}

const thresholdOf = (row: typeof s.pantryStaples.$inferSelect): Quantity | null =>
  row.thresholdQuantity !== null && row.thresholdUnit ? { value: dec(row.thresholdQuantity)!, unit: row.thresholdUnit } : null;

/**
 * Restock rows still to buy (not ticked, not in the pantry yet) in the active lists the caller sees that use this pantry, by the
 * ingredient they read as: the next list does not propose them again (frigo.md §8.2).
 */
async function inActiveLists(db: Db, principalId: string, pantryId: string): Promise<Map<string, { id: string; name: string }>> {
  const rows = await db
    .select({ listId: s.shoppingLists.id, name: s.shoppingLists.name, content: s.shoppingItems.content })
    .from(s.shoppingItems)
    .innerJoin(s.shoppingLists, eq(s.shoppingLists.id, s.shoppingItems.listId))
    .where(
      and(
        eq(s.shoppingLists.pantryId, pantryId),
        eq(s.shoppingLists.status, "active"),
        listVisible(principalId),
        eq(s.shoppingItems.origin, "restock"),
        eq(s.shoppingItems.state, "needed"),
        // Ticked is bought, even before «Aggiungi gli acquisti alla dispensa»: not «still to buy».
        eq(s.shoppingItems.checked, false),
        isNull(s.shoppingItems.addedToPantryAt),
      ),
    )
    .orderBy(desc(s.shoppingLists.updatedAt), asc(s.shoppingLists.id));
  const ids = rows.flatMap((r) => ((r.content as ProposedItem | null)?.ingredientId ? [(r.content as ProposedItem).ingredientId!] : []));
  const effective = await loadEffectiveIngredients(db, ids, principalId);
  const out = new Map<string, { id: string; name: string }>();
  for (const r of rows) {
    const id = effective.get((r.content as ProposedItem | null)?.ingredientId ?? "")?.id;
    if (id && !out.has(id)) out.set(id, { id: r.listId, name: r.name });
  }
  return out;
}

/**
 * GET /pantries/:id/outlook (frigo.md A.6, steps 3–4): staples, «Da ricomprare» and
 * «In scadenza» (0–3 days and expired), from facts only. Null when the caller does not see the pantry.
 */
export async function loadOutlook(db: Db, principalId: string, pantryId: string, now: Date): Promise<PantryOutlook | null> {
  const pantry = await loadPantryDetail(db, principalId, pantryId, now);
  if (!pantry) return null;
  const today = zonedDate(now);
  const expiring: ExpiringLot[] = pantry.lots
    .flatMap((l) => {
      if (l.quantityState === "absent" || !l.expiresOn) return [];
      const { status, daysLeft } = classifyExpiry(l.expiresOn, today);
      if ((status !== "expiring" && status !== "expired") || daysLeft === null) return [];
      return [
        {
          lotId: l.id,
          ingredient: l.ingredient,
          quantityState: l.quantityState,
          quantity: l.quantity,
          storage: l.storage,
          openedOn: l.openedOn,
          expiresOn: l.expiresOn,
          expirySource: l.expirySource ?? "user",
          status,
          daysLeft,
        },
      ];
    })
    .sort((a, b) => (a.expiresOn < b.expiresOn ? -1 : a.expiresOn > b.expiresOn ? 1 : a.ingredient.name.localeCompare(b.ingredient.name, "it")));

  const staples = await loadStaples(db, principalId, pantryId);
  if (staples.length === 0) return { pantryId, staples: [], restock: [], expiring };
  const [packages, listed] = await Promise.all([lastPackages(db, principalId, pantryId), inActiveLists(db, principalId, pantryId)]);
  const lotsOf = (id: string) => pantry.lots.filter((l) => l.ingredient.id === id);
  const entries = restockFromFacts({
    staples: staples.map((r) => ({ ingredientId: r.ingredientId, threshold: thresholdOf(r.staple) })),
    lots: pantry.lots.map((l) => ({ ingredientId: l.ingredient.id, quantityState: l.quantityState, quantity: l.quantity, lastEvent: l.lastEvent ? { type: l.lastEvent.type, at: l.lastEvent.at } : null })),
    lastPackage: packages,
  });
  const nameOf = new Map(staples.map((r) => [r.ingredientId, r.name]));
  const restock: RestockItem[] = entries.map((e) => ({
    ingredient: { id: e.ingredientId, name: nameOf.get(e.ingredientId)! },
    reason: e.reason,
    recorded: e.recorded,
    threshold: e.threshold,
    suggested: e.suggested,
    lastEvent: e.lastEventAt ? (lotsOf(e.ingredientId).find((l) => l.lastEvent?.at === e.lastEventAt)?.lastEvent ?? null) : null,
    inList: listed.get(e.ingredientId) ?? null,
  }));
  const stapleViews: PantryStaple[] = staples.map((r) => {
    const recorded = recordedOf(lotsOf(r.ingredientId));
    return {
      ingredient: { id: r.ingredientId, name: r.name, dimension: r.dimension ?? null },
      threshold: thresholdOf(r.staple),
      recorded: recorded ? fromBase(recorded) : null,
      version: r.staple.version,
      updatedAt: r.staple.updatedAt.toISOString(),
    };
  });
  return { pantryId, staples: stapleViews, restock, expiring };
}

/**
 * The rows «Da ricomprare» adds to a new list (frigo.md §8.2): what the outlook proposes and no
 * active list already has, as list rows. Same shape as a recipe row, without recipes or a
 * product: how much to buy is the suggestion, or unknown.
 */
export async function restockRows(db: Db, principalId: string, pantryId: string, now: Date): Promise<Array<{ content: ProposedItem; restock: Pick<RestockItem, "reason" | "recorded" | "threshold"> }>> {
  const outlook = await loadOutlook(db, principalId, pantryId, now);
  const items = (outlook?.restock ?? []).filter((r) => !r.inList);
  if (items.length === 0) return [];
  const rows = await db
    .select({ id: s.ingredients.id, key: s.ingredients.key, department: s.ingredients.department })
    .from(s.ingredients)
    .where(inArray(s.ingredients.id, items.map((i) => i.ingredient.id)));
  const byId = new Map(rows.map((r) => [r.id, r]));
  return items.map((i) => ({
    content: {
      key: `restock:${i.ingredient.id}`,
      requirementIds: [],
      ingredientId: i.ingredient.id,
      name: i.ingredient.name,
      department: departmentOf(byId.get(i.ingredient.id) ?? null),
      required: i.suggested,
      missing: i.suggested,
      hasUnknownPart: i.suggested === null,
      product: null,
      uncertainty: i.suggested === null ? "quantity_unknown" : null,
      recipes: [],
    },
    restock: { reason: i.reason, recorded: i.recorded, threshold: i.threshold },
  }));
}
