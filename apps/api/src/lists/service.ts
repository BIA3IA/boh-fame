import type { Category, ItemRecipeRef, ListRecipeRef, ListSelection, ProposedItem, Quantity, Quote, ShoppingItem, ShoppingList, ShoppingListSummary, SourcePermissions, SufficiencyConfirmation } from "@boh/contracts";
import { QuoteRecipeInput } from "@boh/contracts";
import { recipeVisibleTo, schema as s, type Database, type Tx } from "@boh/db";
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
  principalId: string,
  inputs: ListInputs,
  now: Date,
  room?: RoomEvaluation,
): Promise<{ proposal: Proposal; evaluation: Evaluation }> {
  const evaluation = await evaluateRecipes(
    db,
    config,
    principalId,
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
  const quote = evaluation.ctx ? await storeQuote(db, principalId, evaluation, now) : null;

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
  return loadListWhere(db, config, ownedList(principalId, id), principalId);
}

/**
 * A room's shared list: the caller has already checked the membership. Its recipe cards show
 * public recipes only: the members are not the host, and a host's private recipe stays a title.
 */
export async function loadRoomList(db: Db, config: Config, roomId: string): Promise<ShoppingList | null> {
  return loadListWhere(db, config, eq(s.shoppingLists.roomId, roomId), null);
}

/**
 * Small cards for the recipes of some lists: only those `viewer` can open (public and ready, or
 * their own), from the current version, with the photo only where the source allows it.
 */
export async function loadRecipeRefs(db: Db, viewer: string | null, recipeIds: string[]): Promise<Map<string, ListRecipeRef>> {
  const refs = new Map<string, ListRecipeRef>();
  const ids = [...new Set(recipeIds)];
  if (ids.length === 0) return refs;
  const rows = await db
    .select({
      id: s.recipes.id,
      slug: s.recipes.slug,
      ownerPrincipalId: s.recipes.ownerPrincipalId,
      versionId: s.recipeVersions.id,
      title: s.recipeVersions.title,
      imageUrl: s.recipeVersions.imageUrl,
      imageAlt: s.recipeVersions.imageAlt,
      permissions: s.recipeSources.permissions,
    })
    .from(s.recipes)
    .innerJoin(s.recipeVersions, eq(s.recipeVersions.id, s.recipes.currentVersionId))
    .innerJoin(s.recipeSources, eq(s.recipeSources.id, s.recipes.sourceId))
    .where(and(inArray(s.recipes.id, ids), recipeVisibleTo(viewer)));
  if (rows.length === 0) return refs;
  const tags = await db
    .select({ versionId: s.recipeVersionTags.recipeVersionId, slug: s.tags.slug })
    .from(s.recipeVersionTags)
    .innerJoin(s.tags, eq(s.tags.id, s.recipeVersionTags.tagId))
    .where(and(inArray(s.recipeVersionTags.recipeVersionId, rows.map((r) => r.versionId)), eq(s.tags.type, "category")))
    .orderBy(asc(s.tags.slug));
  for (const r of rows) {
    // Third-party photos are linked only when the source allows it, never rehosted.
    const photo = (viewer !== null && r.ownerPrincipalId === viewer) || (r.permissions as SourcePermissions).publishImagesAllowed;
    refs.set(r.id, {
      id: r.id,
      slug: r.slug,
      title: r.title,
      imageUrl: photo ? r.imageUrl : null,
      imageAlt: photo ? r.imageAlt : null,
      categories: tags.filter((t) => t.versionId === r.versionId).map((t) => t.slug as Category),
    });
  }
  return refs;
}

/** The refs of one list, in the list's order, each recipe once. */
function refsOf(recipeIds: Array<string | null>, refs: Map<string, ListRecipeRef>): ListRecipeRef[] {
  const out: ListRecipeRef[] = [];
  for (const id of recipeIds) {
    const ref = id ? refs.get(id) : undefined;
    if (ref && !out.includes(ref)) out.push(ref);
  }
  return out;
}

async function loadListWhere(db: Db, config: Config, where: SQL | undefined, viewer: string | null): Promise<ShoppingList | null> {
  const [list] = await db.select().from(s.shoppingLists).where(where);
  if (!list) return null;
  const id = list.id;
  // Store names and pantry follow the list owner (the host for a room list), never the reader.
  const principalId = list.ownerPrincipalId;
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
  const [pantry] = list.pantryId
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
  const refs = await loadRecipeRefs(db, viewer, sels.map((x) => x.recipeId).filter((x): x is string => x !== null));
  return {
    ...summaryOf(list, sels.map((x) => x.title), refsOf(sels.map((x) => x.recipeId), refs), shopping),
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

function summaryOf(list: ListRow, titles: string[], recipes: ListRecipeRef[], items: Array<{ checked: boolean; state: string }>): ShoppingListSummary {
  const live = items.filter((i) => i.state === "needed");
  return {
    id: list.id,
    name: list.name,
    status: list.status,
    recipeTitles: titles,
    recipes,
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
    db
      .select({ listId: s.listRecipeSelections.listId, title: s.listRecipeSelections.title, recipeId: s.listRecipeSelections.recipeId })
      .from(s.listRecipeSelections).where(inArray(s.listRecipeSelections.listId, ids)).orderBy(asc(s.listRecipeSelections.position)),
    db.select({ listId: s.shoppingItems.listId, checked: s.shoppingItems.checked, state: s.shoppingItems.state }).from(s.shoppingItems).where(inArray(s.shoppingItems.listId, ids)),
  ]);
  const refs = await loadRecipeRefs(db, principalId, sels.map((x) => x.recipeId).filter((x): x is string => x !== null));
  return lists.map((l) => {
    const own = sels.filter((x) => x.listId === l.id);
    return summaryOf(
      l,
      own.map((x) => x.title),
      refsOf(own.map((x) => x.recipeId), refs),
      items.filter((x) => x.listId === l.id),
    );
  });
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
