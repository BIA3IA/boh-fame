import type { ItemRecipeRef, ListSelection, ProposedItem, Quantity, Quote, ShoppingItem, ShoppingList, ShoppingListSummary, SufficiencyConfirmation } from "@boh/contracts";
import { QuoteRecipeInput } from "@boh/contracts";
import { schema as s, type Database, type Tx } from "@boh/db";
import { buildListItems, departmentOf, listTotals, type ExistingItem, type RecalculationOp } from "@boh/domain";
import { and, asc, desc, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import type { z } from "zod";
import type { Config } from "../config.ts";
import { notFound } from "../http/errors.ts";
import { attributedPurchaseLines, evaluateRecipes, storeQuote, type Evaluation, type RoomEvaluation } from "../pricing/quote-service.ts";
import { dec, loadVisibleContext } from "../pricing/visibility.ts";

type Db = Database | Tx;
type RecipeInput = z.output<typeof QuoteRecipeInput>;

export interface ListInputs {
  recipes: RecipeInput[];
  pantryId: string | null;
  salesContextId: string | null;
  loyaltyEligibility: boolean;
  sufficiencyConfirmations: SufficiencyConfirmation[];
}

export interface StoredSelection {
  position: number;
  recipeId: string;
  recipeVersionId: string;
  title: string;
  input: RecipeInput;
}

export interface Proposal {
  items: ProposedItem[];
  coveredByPantry: string[];
  selections: StoredSelection[];
  quoteId: string | null;
  dataMode: Quote["dataMode"] | null;
  salesContextId: string | null;
  pantryId: string | null;
  pantryVersion: number | null;
  loyaltyEligibility: boolean;
}

/**
 * One engine run over all the list's recipes (aggregation before pantry and
 * packages, fixture C), then list rows. With a store the run is also kept as
 * an immutable quote, the list's source (spec §19.5).
 */
export async function computeProposal(
  db: Database,
  config: Config,
  /** Who owns the stored quote, and whose private data may be read (null: none, a guest host's room). */
  principal: { owner: string; viewer: string | null },
  inputs: ListInputs,
  now: Date,
  room?: RoomEvaluation,
): Promise<{ proposal: Proposal; evaluation: Evaluation }> {
  const evaluation = await evaluateRecipes(
    db,
    config,
    principal.viewer,
    {
      recipes: inputs.recipes,
      pantryId: inputs.pantryId,
      expectedPantryVersion: null,
      salesContextId: inputs.salesContextId,
      loyaltyEligibility: inputs.loyaltyEligibility,
      productOverrides: [],
      sufficiencyConfirmations: inputs.sufficiencyConfirmations,
      budget: null,
      people: null,
    },
    now,
    room,
  );
  const quote = evaluation.ctx ? await storeQuote(db, principal.owner, evaluation, now) : null;

  const lineRecipe = new Map<string, ItemRecipeRef>();
  for (const r of evaluation.recipes) for (const l of r.engine.lines) lineRecipe.set(l.lineId, { recipeId: r.recipeId, title: r.title });
  const ingredientIds = [...new Set(evaluation.result.requirements.map((r) => r.ingredient?.id).filter((x): x is string => !!x))];
  const keys = ingredientIds.length
    ? await db.select({ id: s.ingredients.id, key: s.ingredients.key }).from(s.ingredients).where(inArray(s.ingredients.id, ingredientIds))
    : [];
  const keyOf = new Map(keys.map((k) => [k.id, k.key]));
  const built = buildListItems(
    { requirements: evaluation.result.requirements, purchaseLines: attributedPurchaseLines(evaluation), missingUnresolved: evaluation.result.costs.missingPurchase.unresolved },
    { lineRecipe, departmentOfIngredient: (id) => departmentOf(id ? keyOf.get(id) : null), hasStore: evaluation.ctx !== null },
  );
  return {
    evaluation,
    proposal: {
      items: built.items,
      coveredByPantry: built.coveredByPantry,
      selections: evaluation.recipes.map((r, i) => ({ position: i, recipeId: r.recipeId, recipeVersionId: r.engine.recipeVersionId, title: r.title, input: r.input })),
      quoteId: quote?.quoteId ?? null,
      dataMode: evaluation.ctx?.ctx.dataMode ?? null,
      salesContextId: evaluation.ctx?.ctx.id ?? null,
      pantryId: evaluation.pantry?.id ?? null,
      pantryVersion: evaluation.pantry?.version ?? null,
      loyaltyEligibility: inputs.loyaltyEligibility,
    },
  };
}

type ItemRow = typeof s.shoppingItems.$inferSelect;
type ListRow = typeof s.shoppingLists.$inferSelect;

export function toItem(r: ItemRow): ShoppingItem {
  return {
    id: r.id,
    origin: r.origin,
    content: (r.content as ProposedItem | null) ?? null,
    name: r.name,
    quantityText: r.quantityText,
    department: r.department,
    note: r.note,
    checked: r.checked,
    checkedAt: r.checkedAt?.toISOString() ?? null,
    state: r.state,
    topUp: (r.topUp as Quantity | null) ?? null,
    paidCents: r.paidCents,
    version: r.version,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

/** Values to insert for a recipe row computed by the server. */
export const recipeItemValues = (listId: string, item: ProposedItem) => ({
  listId,
  origin: "recipe" as const,
  itemKey: item.key,
  content: item,
  name: item.name.slice(0, 300),
  department: item.department,
});

/**
 * Every query filters by owner: knowing a UUID grants nothing (AC-49). Room
 * lists are reachable only through the room's routes and membership.
 */
export const ownedList = (principalId: string, id: string) =>
  and(eq(s.shoppingLists.id, id), eq(s.shoppingLists.ownerPrincipalId, principalId), isNull(s.shoppingLists.roomId));

export async function requireList(db: Db, principalId: string, id: string, lock = false): Promise<ListRow> {
  const q = db.select().from(s.shoppingLists).where(ownedList(principalId, id));
  const [row] = lock ? await q.for("update") : await q;
  if (!row) throw notFound();
  return row;
}

export const bumpList = (db: Db, id: string) =>
  db.update(s.shoppingLists).set({ version: sql`${s.shoppingLists.version} + 1`, updatedAt: sql`now()` }).where(eq(s.shoppingLists.id, id)).returning({ version: s.shoppingLists.version });

const itemOrder = [asc(s.shoppingItems.createdAt), asc(s.shoppingItems.id)];

export async function loadList(db: Db, config: Config, principalId: string, id: string): Promise<ShoppingList | null> {
  return loadListWhere(db, config, ownedList(principalId, id));
}

/** A room's shared list: the caller has already checked the membership. */
export async function loadRoomList(db: Db, config: Config, roomId: string): Promise<ShoppingList | null> {
  return loadListWhere(db, config, eq(s.shoppingLists.roomId, roomId));
}

async function loadListWhere(db: Db, config: Config, where: SQL | undefined): Promise<ShoppingList | null> {
  const [row] = await db
    .select({ list: s.shoppingLists, ownerKind: s.principals.kind })
    .from(s.shoppingLists)
    .innerJoin(s.principals, eq(s.principals.id, s.shoppingLists.ownerPrincipalId))
    .where(where);
  if (!row) return null;
  const { list } = row;
  const id = list.id;
  // Store names and pantry follow the list owner (the host for a room list), never the reader,
  // and only with an account: a guest host's private store stays hidden (docs/decisions.md).
  const principalId = row.ownerKind === "account" ? list.ownerPrincipalId : null;
  const [selections, items] = await Promise.all([
    db
      .select({ sel: s.listRecipeSelections, yieldKind: s.recipeVersions.yieldKind, yieldValue: s.recipeVersions.yieldValue })
      .from(s.listRecipeSelections)
      .leftJoin(s.recipeVersions, eq(s.recipeVersions.id, s.listRecipeSelections.recipeVersionId))
      .where(eq(s.listRecipeSelections.listId, id))
      .orderBy(asc(s.listRecipeSelections.position)),
    db.select().from(s.shoppingItems).where(eq(s.shoppingItems.listId, id)).orderBy(...itemOrder),
  ]);
  const ctx = list.salesContextId ? await loadVisibleContext(db, config, list.salesContextId, principalId) : null;
  const [pantry] = list.pantryId && principalId
    ? await db.select({ name: s.pantries.name }).from(s.pantries).where(and(eq(s.pantries.id, list.pantryId), eq(s.pantries.ownerPrincipalId, principalId)))
    : [];
  const shopping = items.map(toItem);
  const sels: ListSelection[] = selections.map(({ sel, yieldKind, yieldValue }) => ({
    recipeId: sel.recipeId,
    recipeVersionId: sel.recipeVersionId,
    title: sel.title,
    input: QuoteRecipeInput.parse(sel.input),
    yieldKind: yieldKind ?? "unknown",
    /** Numeric original yield ("4"), so the client can show and change the portions. */
    originalYield: dec(yieldValue),
  }));
  return {
    ...summaryOf(list, sels.map((x) => x.title), shopping),
    selections: sels,
    items: shopping,
    context: {
      salesContextId: ctx ? list.salesContextId : null,
      storeName: ctx ? (ctx.store?.name ?? ctx.ctx.area) : null,
      pantryId: pantry ? list.pantryId : null,
      pantryName: pantry?.name ?? null,
      quoteId: list.sourceQuoteId,
      computedAt: list.computedAt.toISOString(),
      dataMode: list.dataMode,
    },
    coveredByPantry: list.coveredByPantry as string[],
    totals: listTotals(shopping, ctx !== null),
  };
}

function summaryOf(list: ListRow, titles: string[], items: Array<{ checked: boolean; state: string }>): ShoppingListSummary {
  const live = items.filter((i) => i.state === "needed");
  return {
    id: list.id,
    name: list.name,
    status: list.status,
    recipeTitles: titles,
    itemCount: live.length,
    checkedCount: live.filter((i) => i.checked).length,
    version: list.version,
    createdAt: list.createdAt.toISOString(),
    updatedAt: list.updatedAt.toISOString(),
  };
}

export async function listSummaries(db: Db, principalId: string): Promise<ShoppingListSummary[]> {
  const lists = await db
    .select()
    .from(s.shoppingLists)
    .where(and(eq(s.shoppingLists.ownerPrincipalId, principalId), isNull(s.shoppingLists.roomId)))
    .orderBy(desc(s.shoppingLists.updatedAt), asc(s.shoppingLists.id));
  if (lists.length === 0) return [];
  const ids = lists.map((l) => l.id);
  const [sels, items] = await Promise.all([
    db.select({ listId: s.listRecipeSelections.listId, title: s.listRecipeSelections.title }).from(s.listRecipeSelections).where(inArray(s.listRecipeSelections.listId, ids)).orderBy(asc(s.listRecipeSelections.position)),
    db.select({ listId: s.shoppingItems.listId, checked: s.shoppingItems.checked, state: s.shoppingItems.state }).from(s.shoppingItems).where(inArray(s.shoppingItems.listId, ids)),
  ]);
  return lists.map((l) =>
    summaryOf(
      l,
      sels.filter((x) => x.listId === l.id).map((x) => x.title),
      items.filter((x) => x.listId === l.id),
    ),
  );
}

export async function writeSelections(tx: Tx, listId: string, proposal: Proposal) {
  await tx.delete(s.listRecipeSelections).where(eq(s.listRecipeSelections.listId, listId));
  if (proposal.selections.length)
    await tx.insert(s.listRecipeSelections).values(
      proposal.selections.map((sel) => ({ listId, position: sel.position, recipeId: sel.recipeId, recipeVersionId: sel.recipeVersionId, title: sel.title, input: sel.input })),
    );
}

export const listContext = (proposal: Proposal, now: Date) => ({
  salesContextId: proposal.salesContextId,
  pantryId: proposal.pantryId,
  loyaltyEligibility: proposal.loyaltyEligibility,
  sourceQuoteId: proposal.quoteId,
  dataMode: proposal.dataMode,
  coveredByPantry: proposal.coveredByPantry,
  computedAt: now,
});

export function existingOf(r: ItemRow): ExistingItem {
  return { id: r.id, origin: r.origin, content: (r.content as ProposedItem | null) ?? null, checked: r.checked, state: r.state, topUp: (r.topUp as Quantity | null) ?? null };
}

/** Apply a recalculation plan on the rows as they are now: ticks and manual rows stay (spec §15.3). */
export async function applyPlan(tx: Tx, listId: string, ops: RecalculationOp[]) {
  for (const op of ops) {
    if (op.op === "add") await tx.insert(s.shoppingItems).values(recipeItemValues(listId, op.item));
    else if (op.op === "update")
      await tx
        .update(s.shoppingItems)
        .set({ content: op.item, name: op.item.name.slice(0, 300), department: op.item.department, state: "needed", topUp: null, version: sql`${s.shoppingItems.version} + 1`, updatedAt: sql`now()` })
        .where(eq(s.shoppingItems.id, op.itemId));
    // The snapshot of what was bought stays; only the top-up and the state move.
    else if (op.op === "keep_checked")
      await tx
        .update(s.shoppingItems)
        .set({ state: "needed", topUp: op.topUp, version: sql`${s.shoppingItems.version} + 1`, updatedAt: sql`now()` })
        .where(eq(s.shoppingItems.id, op.itemId));
    else if (op.op === "not_needed")
      await tx.update(s.shoppingItems).set({ state: "not_needed", topUp: null, version: sql`${s.shoppingItems.version} + 1`, updatedAt: sql`now()` }).where(eq(s.shoppingItems.id, op.itemId));
    else await tx.delete(s.shoppingItems).where(eq(s.shoppingItems.id, op.itemId));
  }
}
