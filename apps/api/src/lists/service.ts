import type { AutoChange, Category, FreeEntry, ItemAuthor, ItemCheck, ItemRecipeRef, ItemRestock, ItemSeenConflict, ListRecipeRef, ListSelection, ManualItemRecipe, PantryAnswer, PantryFood, ProposedItem, PurchaseAdjustment, Quantity, Quote, ShoppingItem, ShoppingList, ShoppingListSummary, SourcePermissions, SufficiencyConfirmation } from "@boh/contracts";
import { FreeEntry as FreeEntrySchema, QuoteRecipeInput } from "@boh/contracts";
import { holdVocabulary, ingredientUsableBy, loadBoughtAs, loadEffectiveIngredients, loadRedirects, recipeReadableBy, schema as s, UNMERGE_ACTION, type Database, type Tx } from "@boh/db";
import { addBase, answerPantry, asIfBought, buildListItems, type LineUnit, computeQuote, departmentOf, foodsOfRequirement, foodsReallyBought, fromBase, boughtAnyway, lineOfRequirement, listTotals, NO_MERGES, pantryDoubts, pantryFoodsOf, planRecalculation, sameToBuy, seenOf, settlePackages, stateOfItem, withRemoved, toBase, withPantryChecks, zonedDate, type FoodsNow, type ExistingItem, type MealTag, type Check, type Need, type NeedToCheck, type PantryEntry, type RecalculationOp } from "@boh/domain";
import { and, asc, desc, eq, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import type { z } from "zod";
import type { Config } from "../config.ts";
import { MERGE_ACTION } from "../catalog/merge.ts";
import { AppError, notFound } from "../http/errors.ts";
import { attributedPurchaseLines, evaluateRecipes, loadConversions, storeQuote, type EarlierMeals, type Evaluation, type RoomEvaluation } from "../pricing/quote-service.ts";
import { dec, loadContexts, loadVisibleContext } from "../pricing/visibility.ts";
import { ofList } from "./reserved.ts";
import { listVisible, pantryVisible as pantryVisibleSql } from "../houses/access.ts";
import { readerOf, type Reader } from "../houses/service.ts";
import { holdRecipes } from "../transaction.ts";
import { freeEntriesNow, listCalendar, peopleSplit, storedRecipes, withCalendar } from "./week-meals.ts";

type Db = Database | Tx;
type RecipeInput = z.output<typeof QuoteRecipeInput>;

export interface ListInputs {
  recipes: RecipeInput[];
  pantryId: string | null;
  salesContextId: string | null;
  loyaltyEligibility: boolean;
  shoppingDate?: string | null;
  sufficiencyConfirmations: SufficiencyConfirmation[];
  /** Whose list it is, for the products chosen before; null: of who computes it. */
  houseId: string | null;
  /** Revisions already in the list: readable for its recalculation even if no longer shared. */
  allowedVersionIds?: ReadonlySet<string>;
  /** The meals before the list that its pantry is for too: `earlierInputs`. */
  earlier?: EarlierMeals | undefined;
  /** Only to compare: no quote is kept. */
  dry?: boolean;
}

export interface StoredSelection {
  position: number;
  /** Both null for a recipe deleted since: the list keeps its title and its rows. */
  recipeId: string | null;
  recipeVersionId: string | null;
  title: string;
  input: RecipeInput;
  /** The calendar meal it is for; missing or null when added by hand (and in proposals of before). */
  meal?: MealTag | null;
  /** It may have had a meal nobody knows any more: not a recipe added by hand (`relink`). */
  lost?: boolean;
}

export interface Proposal {
  items: ProposedItem[];
  /** When its foods were read, by the clock of the database: see `assertFoodsUnchanged`. */
  foodsAt?: string;
  /** Every need it was computed from, those the pantry covers too; missing in proposals of before. */
  requirementIds?: string[];
  coveredByPantry: string[];
  /** What the list needs with the meals already past too, by the day they are counted from (`planRecalculation`). */
  withPast?: Record<string, Need>;
  selections: StoredSelection[];
  quoteId: string | null;
  dataMode: Quote["dataMode"] | null;
  salesContextId: string | null;
  pantryId: string | null;
  pantryVersion: number | null;
  loyaltyEligibility: boolean;
  /** Missing in proposals of before: the list keeps its own. */
  shoppingDate?: string | null;
  /** Meals said to be already in the list (`relink`): not taken in by this proposal. */
  confirmedMealIds?: string[];
  /** What the list remembers of its calendar after this proposal; missing: unchanged. */
  plan?: ProposalPlan;
}

export interface ProposalPlan {
  calendarId?: string | null;
  planDays?: string[];
  excludedMealIds?: string[];
  releasedMealIds?: string[];
  freeEntries?: FreeEntry[];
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
  // After any merge being written now: one that ends later has a later date.
  const foodsAt = await db.transaction(async (tx) => {
    await holdVocabulary(tx);
    return [...(await tx.execute<{ at: string }>(sql`select clock_timestamp()::text as at`))][0]!.at;
  });
  const evaluation = await evaluateRecipes(db, config, principalId, requestOf(inputs), now, room);
  const quote = evaluation.ctx && evaluation.recipes.length && !inputs.dry ? await storeQuote(db, principalId, evaluation, now) : null;
  const built = await rowsOf(db, evaluation);
  return {
    evaluation,
    proposal: {
      items: built.items,
      requirementIds: evaluation.result.requirements.map((r) => r.requirementId),
      coveredByPantry: built.coveredByPantry,
      selections: evaluation.recipes.map((r, i) => ({ position: i, recipeId: r.recipeId, recipeVersionId: r.engine.recipeVersionId, title: r.title, input: r.input })),
      quoteId: quote?.quoteId ?? null,
      dataMode: evaluation.ctx?.ctx.dataMode ?? null,
      salesContextId: evaluation.ctx?.ctx.id ?? null,
      pantryId: evaluation.pantry?.id ?? null,
      pantryVersion: evaluation.pantry?.version ?? null,
      loyaltyEligibility: inputs.loyaltyEligibility,
      shoppingDate: comingDay(inputs.shoppingDate, now),
      foodsAt,
    },
  };
}

/** The need alone, for a comparison: same engine, same store and pantry, no quote kept. */
export async function computeNeed(db: Database, config: Config, principalId: string, inputs: ListInputs, now: Date): Promise<Need> {
  const { items, coveredByPantry } = await rowsOf(db, await evaluateRecipes(db, config, principalId, requestOf(inputs), now));
  return { items: items.map(({ key, requirementIds, required, missing, hasUnknownPart, pantryCheck }) => ({ key, requirementIds, required, missing, hasUnknownPart, pantryCheck })), covered: coveredByPantry };
}

/** A day of the shopping that is gone says nothing any more. */
const comingDay = (date: string | null | undefined, now: Date): string | null => (date && date >= zonedDate(now) ? date : null);

export const requestOf = (inputs: ListInputs) => ({
  recipes: inputs.recipes,
  pantryId: inputs.pantryId,
  expectedPantryVersion: null,
  salesContextId: inputs.salesContextId,
  loyaltyEligibility: inputs.loyaltyEligibility,
  shoppingDate: inputs.shoppingDate ?? null,
  productOverrides: [],
  sufficiencyConfirmations: inputs.sufficiencyConfirmations,
  houseId: inputs.houseId,
  budget: null,
  people: null,
  allowedVersionIds: inputs.allowedVersionIds,
  doubtOldFood: true,
  earlier: inputs.earlier,
});

/** An engine run as list rows. */
export async function rowsOf(db: Database, evaluation: Evaluation) {
  const lineRecipe = new Map<string, ItemRecipeRef>();
  const lineUnit = new Map<string, LineUnit>();
  for (const r of evaluation.recipes) {
    for (const l of r.engine.lines) {
      lineRecipe.set(l.lineId, { recipeId: r.recipeId, title: r.title, ...(r.asWritten ? { asWritten: true as const } : {}) });
      lineUnit.set(l.lineId, l);
    }
  }
  const ingredientIds = [...new Set(evaluation.result.requirements.map((r) => r.ingredient?.id).filter((x): x is string => !!x))];
  // The department written by the seed; the frozen map while the column is empty (alimenti.md §10 step 3).
  const rows = ingredientIds.length
    ? await db
        .select({ id: s.ingredients.id, key: s.ingredients.key, department: s.ingredients.department })
        .from(s.ingredients)
        .where(inArray(s.ingredients.id, ingredientIds))
    : [];
  const ingredientOf = new Map(rows.map((r) => [r.id, r]));
  const hasStore = evaluation.ctx !== null;
  const build = (ev: Pick<Evaluation, "result" | "attributions">) =>
    buildListItems(
      {
        requirements: ev.result.requirements,
        purchaseLines: attributedPurchaseLines(ev),
        possibleLines: attributedPurchaseLines(ev, ev.result.possibleLines),
        missingUnresolved: ev.result.costs.missingPurchase.unresolved,
      },
      { lineRecipe, lineUnit, conversions: evaluation.engineInput.conversions, departmentOfIngredient: (id) => departmentOf(id ? ingredientOf.get(id) : null), hasStore },
    );
  const plain = build(evaluation);
  const built = { ...plain, items: withReserved(plain.items, evaluation.reserved) };
  const doubts = pantryDoubts(evaluation.result.requirements);
  if (doubts.length === 0) return built;
  // The same run as if none of it were at home: what «Da comprare» would put in the list.
  const asked = asIfBought(doubts);
  const others = evaluation.engineInput.confirmations.filter((x) => !asked.some((a) => a.requirementId === x.requirementId));
  const result = computeQuote({ ...evaluation.engineInput, confirmations: [...others, ...asked] });
  const bought = { items: build({ result, attributions: evaluation.attributions }).items, requirements: result.requirements };
  return { ...built, items: withPantryChecks(built.items, doubts, bought, { pastLotIds: evaluation.pastLotIds, hasStore }) };
}

/** «400 g in dispensa servono già per mercoledì» (docs/algoritmi/spesa.md §4.4), on the rows of those foods. */
function withReserved(items: ProposedItem[], reserved: Evaluation["reserved"]): ProposedItem[] {
  if (reserved.length === 0) return items;
  return items.map((item) => {
    const foods = new Set(item.requirementIds.flatMap(foodsOfRequirement));
    const byMeal = new Map<string, { mealId: string; quantity: Quantity }>();
    for (const { mealId, ingredientId, quantity } of reserved) {
      if (!foods.has(ingredientId)) continue;
      const key = `${mealId} ${quantity.unit}`;
      const had = byMeal.get(key)?.quantity;
      byMeal.set(key, { mealId, quantity: had ? fromBase(addBase(toBase(had), toBase(quantity))) : quantity });
    }
    return byMeal.size ? { ...item, reserved: [...byMeal.values()] } : item;
  });
}

type ItemRow = typeof s.shoppingItems.$inferSelect;
export type ListRow = typeof s.shoppingLists.$inferSelect;
export type SelectionRow = typeof s.listRecipeSelections.$inferSelect;

/** Names of a house's members by principal, for «spuntata da…» (any state: who left is still named). */
export type HouseNames = Map<string, { name: string; inHouse: boolean }>;

export async function houseNames(db: Db, houseId: string): Promise<HouseNames> {
  const rows = await db
    .select({ principalId: s.houseMembers.principalId, name: s.houseMembers.displayName, state: s.houseMembers.state })
    .from(s.houseMembers)
    .where(eq(s.houseMembers.houseId, houseId));
  return new Map(rows.map((r) => [r.principalId, { name: r.name, inHouse: r.state === "active" }]));
}

function authorOf(principalId: string | null, names: HouseNames | null, happened: boolean): ItemAuthor | null {
  if (!names || !happened) return null;
  // The account is gone: the row stays, without a name (§6.4).
  if (!principalId) return { name: null, inHouse: false };
  const who = names.get(principalId);
  return who ? { name: who.name, inHouse: who.inHouse } : { name: null, inHouse: false };
}

/** `entries`: from `pantryEntries`, needed only for a row with a top-up. `foods`: from `pantryFoods`, for one bought for several ingredients or as another food. */
export function toItem(r: ItemRow, names: HouseNames | null = null, entries: PantryEntries | null = null, foods?: PantryFood[]): ShoppingItem {
  return {
    id: r.id,
    origin: r.origin,
    content: (r.content as ProposedItem | null) ?? null,
    restock: r.origin === "restock" ? ((r.restock as ItemRestock | null) ?? null) : null,
    name: r.name,
    quantityText: r.quantityText,
    ...(r.origin === "manual" ? { forRecipe: (r.forRecipe as ManualItemRecipe | null) ?? null } : {}),
    department: r.department,
    note: r.note,
    checked: r.checked,
    checkedAt: r.checkedAt?.toISOString() ?? null,
    checkVersion: r.checkVersion,
    // Who changed the tick last, ticking or unticking: «Giulia ha tolto la spunta al latte» (§10.3).
    checkedBy: authorOf(r.checkedByPrincipalId, names, r.checkVersion > 0),
    addedBy: authorOf(r.createdByPrincipalId, names, r.origin === "manual"),
    state: r.state,
    topUp: (r.topUp as Quantity | null) ?? null,
    toCheck: r.toCheck,
    ...(r.topUp ? { boughtInPantry: !entries || entries.has(r.id) } : {}),
    paidCents: r.paidCents,
    addedToPantry: r.addedToPantryAt ? { at: r.addedToPantryAt.toISOString(), by: authorOf(r.addedToPantryByPrincipalId, names, true) } : null,
    ...(foods ? { pantryFoods: foods } : {}),
    version: r.version,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

/** A row as the list shows it (`settlePackages`): only one in the package of another row needs the others. */
export async function settledRow(db: Db, row: ItemRow): Promise<ItemRow> {
  if ((row.content as ProposedItem | null)?.uncertainty !== "in_other_package") return row;
  const all = await db.select().from(s.shoppingItems).where(eq(s.shoppingItems.listId, row.listId)).orderBy(...itemOrder);
  const settled = settlePackages(all.map((r) => ({ id: r.id, state: r.state, content: r.content as ProposedItem | null }))).find((r) => r.id === row.id);
  return settled ? { ...row, content: settled.content } : row;
}

/** One row as the page of `principalId` shows it after a change of that row alone. */
export async function shownItem(db: Db, principalId: string, list: Pick<ListRow, "id" | "pantryId">, row: ItemRow, names: HouseNames | null): Promise<ShoppingItem> {
  return toItem(await settledRow(db, row), names, row.topUp ? await pantryEntries(db, list.id, [row], list.pantryId) : null, (await pantryFoods(db, [row], principalId)).get(row.id));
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

/** Values to insert for a «Da ricomprare» row (docs/algoritmi/frigo.md §8.2): no item key, recipes never change it. */
export const restockItemValues = (listId: string, principalId: string, row: { content: ProposedItem; restock: ItemRestock }) => ({
  listId,
  origin: "restock" as const,
  itemKey: null,
  content: row.content,
  restock: row.restock,
  name: row.content.name.slice(0, 300),
  department: row.content.department,
  createdByPrincipalId: principalId,
});

/**
 * Every query goes through the shared filter: the list is mine or of a house I
 * am in, and never a room's list, which is reachable only through the room's
 * routes and membership (AC-49, docs/algoritmi/condivisione.md §8.4).
 */
export const ownedList = (principalId: string, id: string) => and(eq(s.shoppingLists.id, id), listVisible(principalId));

export async function requireList(db: Db, principalId: string, id: string, lock = false): Promise<ListRow> {
  const q = db.select().from(s.shoppingLists).where(ownedList(principalId, id));
  const [row] = lock ? await q.for("update") : await q;
  if (!row) throw notFound();
  // Whoever held it may have taken this person out of the house: looked at again, now that it's ours.
  return lock ? requireList(db, principalId, id) : row;
}

export const bumpList = (db: Db, id: string) =>
  db.update(s.shoppingLists).set({ version: sql`${s.shoppingLists.version} + 1`, updatedAt: sql`now()` }).where(eq(s.shoppingLists.id, id)).returning({ version: s.shoppingLists.version });

/** Rows written together have the same `createdAt`: by name, or the order would be the one of their random ids. */
const itemOrder = [asc(s.shoppingItems.createdAt), asc(s.shoppingItems.name), asc(s.shoppingItems.id)];

export async function loadList(db: Db, config: Config, principalId: string, id: string, now = new Date()): Promise<ShoppingList | null> {
  return loadListWhere(db, config, ownedList(principalId, id), await readerOf(db, principalId), now);
}

/**
 * A room's shared list: the caller has already checked the membership. Its recipe cards show
 * public recipes only: the members are not the host, and a host's private recipe stays a title.
 */
export async function loadRoomList(db: Db, config: Config, roomId: string): Promise<ShoppingList | null> {
  return loadListWhere(db, config, eq(s.shoppingLists.roomId, roomId), null, new Date());
}

/** The pantry a list may use: a house list only its house's, a personal list its owner's or one of their houses' (§7.4). */
export function listPantryCondition(list: { houseId: string | null; ownerPrincipalId: string | null }, pantryId: string) {
  if (list.houseId) return and(eq(s.pantries.id, pantryId), eq(s.pantries.houseId, list.houseId));
  return and(eq(s.pantries.id, pantryId), pantryVisibleSql(list.ownerPrincipalId!));
}

/** The pantry a proposal was computed with is still as it was then; otherwise what is missing may be wrong. */
export async function assertPantryUnchanged(tx: Tx, proposal: Pick<Proposal, "pantryId" | "pantryVersion">, message: string, currentVersion?: number) {
  if (!proposal.pantryId) return;
  const [p] = await tx.select({ version: s.pantries.version }).from(s.pantries).where(eq(s.pantries.id, proposal.pantryId));
  if (p?.version === proposal.pantryVersion) return;
  throw new AppError(409, "VERSION_CONFLICT", message, { retryable: true, ...(currentVersion === undefined ? {} : { currentVersion }) });
}

/**
 * No food of the proposal, or of the rows it is applied to, was merged or parted again since it was
 * computed: its needs would be of another food than the ones of the next computation, and the list
 * would have the same thing twice, or do something its preview didn't say.
 */
export async function assertFoodsUnchanged(
  tx: Tx,
  proposal: Pick<Proposal, "items" | "requirementIds" | "withPast" | "foodsAt">,
  items: readonly ItemRow[],
  currentVersion: number,
  message = "Un alimento della lista è cambiato nel catalogo dopo l'anteprima. Ricalcola la lista: le tue spunte restano.",
) {
  const needs = [...items.flatMap(needsOfRow), ...(proposal.requirementIds ?? []), ...[...proposal.items, ...Object.values(proposal.withPast ?? {}).flatMap((n) => n.items)].flatMap((i) => i.requirementIds)];
  const ids = [...new Set([...needs.flatMap(foodsOfRequirement), ...(await foodsOfLines(tx, needs)).values()])];
  if (!proposal.foodsAt || ids.length === 0) return;
  const [changed] = await tx
    .select({ id: s.auditEvents.id })
    .from(s.auditEvents)
    .where(
      and(
        eq(s.auditEvents.resourceType, "ingredients"),
        inArray(s.auditEvents.action, [MERGE_ACTION, UNMERGE_ACTION]),
        sql`${s.auditEvents.createdAt} > ${proposal.foodsAt}::timestamptz`,
        or(inArray(s.auditEvents.resourceId, ids), inArray(sql`${s.auditEvents.diff}->>'into'`, ids)),
      ),
    )
    .limit(1);
  if (changed) throw new AppError(409, "VERSION_CONFLICT", message, { retryable: true, currentVersion });
}

/** For who applies a proposal in one go, with no preview to compute again: they only have to try again. */
export const FOODS_CHANGED = "Un alimento della lista è appena cambiato nel catalogo. Riprova: i conti si rifanno e le spunte restano.";

/** The quote id if the person owns that quote, else null (quotes are private to who computed them). */
export async function ownQuoteId(db: Db, principalId: string, quoteId: string | null): Promise<string | null> {
  if (!quoteId) return null;
  const [q] = await db.select({ id: s.quotes.id }).from(s.quotes).where(and(eq(s.quotes.id, quoteId), eq(s.quotes.ownerPrincipalId, principalId)));
  return q?.id ?? null;
}

/**
 * Small cards for the recipes of some lists: only those `viewer` can open (public and ready, their
 * own, or shared with a house they are in), from the current version, with the photo only where
 * the source allows it.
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
    .where(and(inArray(s.recipes.id, ids), recipeReadableBy(viewer)));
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

/** «Non nella spesa», read one by one: an entry of another version never breaks the list. */
export function readFreeEntries(raw: unknown): FreeEntry[] {
  return Array.isArray(raw) ? raw.flatMap((x) => FreeEntrySchema.safeParse(x).data ?? []) : [];
}

async function loadListWhere(db: Db, config: Config, where: SQL | undefined, reader: Reader | null, now: Date): Promise<ShoppingList | null> {
  const [row] = await db.select().from(s.shoppingLists).where(where);
  if (!row) return null;
  const { list, calendar } = await withCalendar(db, row);
  const id = list.id;
  // Store names and pantry follow the list owner (the host for a room list), never the reader.
  // A house list shows the store its last computation used, whoever chose it (§4).
  const principalId = list.ownerPrincipalId;
  const [stored, items] = await Promise.all([
    storedRecipes(db, list, calendar),
    db.select().from(s.shoppingItems).where(eq(s.shoppingItems.listId, id)).orderBy(...itemOrder),
  ]);
  const ctx = !list.salesContextId
    ? null
    : list.houseId
      ? ((await loadContexts(db, eq(s.salesContexts.id, list.salesContextId), 1))[0] ?? null)
      : await loadVisibleContext(db, config, list.salesContextId, principalId, list.roomId !== null);
  const storeUsable = !!ctx && (!list.houseId || !!(reader && (await loadVisibleContext(db, config, list.salesContextId!, reader.principalId))));
  // A quote belongs to whoever computed it: in a house list only they can open it.
  const quoteId = list.houseId ? (reader ? await ownQuoteId(db, reader.principalId, list.sourceQuoteId) : null) : list.sourceQuoteId;
  const [pantry] = list.pantryId ? await db.select({ name: s.pantries.name }).from(s.pantries).where(listPantryCondition(list, list.pantryId)) : [];
  const names = list.houseId ? await houseNames(db, list.houseId) : null;
  const entries = items.some((i) => i.topUp) ? await pantryEntries(db, id, items, list.pantryId) : null;
  const foods = await pantryFoods(db, items, reader?.principalId ?? null);
  const shopping = settlePackages(items.map((i) => toItem(i, names, entries, foods.get(i.id))));
  const split = await peopleSplit(db, stored.rows);
  const sels: ListSelection[] = stored.rows.map((r) => ({
    recipeId: r.recipeId,
    recipeVersionId: r.recipeVersionId,
    title: r.title,
    input: r.input,
    yieldKind: r.yield?.kind ?? "unknown",
    /** Numeric original yield ("4"), so the client can show and change the portions. */
    originalYield: r.yield?.value ?? null,
    meal: r.meal?.id && r.place ? { id: r.meal.id, ...r.place, cooked: r.cooked, ...(split.has(r.meal.id) ? { split: split.get(r.meal.id)! } : {}) } : null,
  }));
  const refs = await loadRecipeRefs(db, reader?.principalId ?? null, sels.map((x) => x.recipeId).filter((x): x is string => x !== null));
  return {
    ...summaryOf(list, sels.map((x) => x.title), refsOf(sels.map((x) => x.recipeId), refs), shopping, reader),
    selections: sels,
    items: shopping,
    context: {
      salesContextId: ctx ? list.salesContextId : null,
      storeName: ctx ? (ctx.store?.name ?? ctx.ctx.area) : null,
      pantryId: pantry ? list.pantryId : null,
      pantryName: pantry?.name ?? null,
      shoppingDate: comingDay(list.shoppingDate, now),
      quoteId,
      computedAt: list.computedAt.toISOString(),
      dataMode: list.dataMode,
      storeUsable: !list.houseId ? ctx !== null : storeUsable,
    },
    notice: list.notice === "pantry_left_house" || list.notice === "pantry_not_in_house" || list.notice === "doses_changed" ? list.notice : null,
    coveredByPantry: list.coveredByPantry as string[],
    autoChange: autoChangeOf(list),
    totals: listTotals(shopping, ctx !== null),
    calendar: await listCalendar(db, list, calendar, stored, { principalId: reader?.principalId ?? null, items }, now),
    // Of an open list, as the calendar says now: they change with nothing to buy more or less.
    freeEntries: calendar && list.status === "active" ? await freeEntriesNow(db, calendar, list.planDays, stored.rows) : readFreeEntries(list.freeEntries),
  };
}

/** Only the rows that changed by themselves are said: a quiet computation says nothing. */
function autoChangeOf(list: ListRow): ShoppingList["autoChange"] {
  const state = list.autoRecalc as { at?: string; change?: AutoChange } | null;
  return state?.at && state.change ? { at: state.at, change: state.change } : null;
}

/** The days a list from the calendar is for; null when it was made by hand. */
function daysOf(planDays: string[]): { from: string; to: string } | null {
  const days = [...planDays].sort();
  return days.length > 0 ? { from: days[0]!, to: days.at(-1)! } : null;
}

function summaryOf(list: ListRow, titles: string[], recipes: ListRecipeRef[], items: Array<{ checked: boolean; state: string }>, reader: Reader | null): ShoppingListSummary {
  const live = items.filter((i) => i.state === "needed");
  const house = list.houseId ? reader?.houses.get(list.houseId) : undefined;
  return {
    id: list.id,
    name: list.name,
    owner: list.houseId ? { kind: "house", houseId: list.houseId, houseName: house?.name ?? "" } : { kind: "me" },
    canDelete: list.houseId ? !!house && (house.manages || list.createdByPrincipalId === reader?.principalId) : !!reader && list.ownerPrincipalId === reader.principalId,
    status: list.status,
    // The same recipe for two meals is one title.
    recipeTitles: [...new Set(titles)],
    recipes,
    days: daysOf(list.planDays),
    itemCount: live.length,
    checkedCount: live.filter((i) => i.checked).length,
    version: list.version,
    createdAt: list.createdAt.toISOString(),
    updatedAt: list.updatedAt.toISOString(),
  };
}

/** The caller's own lists, or with `houseId` that house's (the caller's membership is checked by the route). */
export async function listSummaries(db: Db, principalId: string, houseId: string | null = null): Promise<ShoppingListSummary[]> {
  const reader = await readerOf(db, principalId);
  const lists = await db
    .select()
    .from(s.shoppingLists)
    .where(
      and(
        houseId ? eq(s.shoppingLists.houseId, houseId) : eq(s.shoppingLists.ownerPrincipalId, principalId),
        listVisible(principalId),
      ),
    )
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
      reader,
    );
  });
}

/** A recipe deleted since the list was computed: its line stays with its title, as if deleted right after (calendario.md §8.3). */
export const stillThere = (recipes: ReadonlySet<string>, sel: { recipeId: string | null; recipeVersionId: string | null }) =>
  sel.recipeId && recipes.has(sel.recipeId) ? { recipeId: sel.recipeId, recipeVersionId: sel.recipeVersionId } : { recipeId: null, recipeVersionId: null };

export async function writeSelections(tx: Tx, listId: string, proposal: Proposal) {
  const recipes = await holdRecipes(tx, proposal.selections.map((sel) => sel.recipeId));
  // The meals before the rows of the list, like deleting a meal for good («set null» comes after its row):
  // the other way round the two could wait on each other. One already gone: its recipe stays, as taken away.
  const mealIds = proposal.selections.flatMap((sel) => (sel.meal?.id ? [sel.meal.id] : []));
  const live = new Set(mealIds.length ? (await tx.select({ id: s.meals.id }).from(s.meals).where(inArray(s.meals.id, mealIds)).orderBy(asc(s.meals.id)).for("key share")).map((m) => m.id) : []);
  await tx.delete(s.listRecipeSelections).where(eq(s.listRecipeSelections.listId, listId));
  if (proposal.selections.length === 0) return;
  await tx.insert(s.listRecipeSelections).values(
    proposal.selections.map((sel) => ({
      listId,
      position: sel.position,
      ...stillThere(recipes, sel),
      title: sel.title,
      input: sel.input,
      mealId: sel.meal?.id && live.has(sel.meal.id) ? sel.meal.id : null,
      mealVersion: sel.meal?.version ?? null,
      mealServings: sel.meal?.servings ?? null,
      byHand: sel.meal || sel.lost ? null : true,
    })),
  );
}

export const listContext = (proposal: Proposal, now: Date) => ({
  salesContextId: proposal.salesContextId,
  pantryId: proposal.pantryId,
  loyaltyEligibility: proposal.loyaltyEligibility,
  shoppingDate: proposal.shoppingDate,
  sourceQuoteId: proposal.quoteId,
  dataMode: proposal.dataMode,
  coveredByPantry: proposal.coveredByPantry,
  computedAt: now,
  ...proposal.plan,
});

/**
 * The rows of recipes that no longer exist but are still in the list: they can't be computed
 * again, so they stay as they were (calendario.md §8.3). Such a row credits a recipe id that is
 * gone, under the title the list remembers.
 */
export async function frozenItems(db: Db, items: readonly ItemRow[], selections: readonly StoredSelection[]): Promise<Set<string>> {
  const titles = new Set(selections.filter((x) => x.recipeVersionId === null).map((x) => x.title));
  if (titles.size === 0) return new Set();
  const refs = (i: ItemRow) => (i.origin === "recipe" ? (((i.content as ProposedItem | null)?.recipes ?? []).filter((r) => titles.has(r.title))) : []);
  const ids = [...new Set(items.flatMap((i) => refs(i).map((r) => r.recipeId)))];
  if (ids.length === 0) return new Set();
  const there = new Set((await db.select({ id: s.recipes.id }).from(s.recipes).where(inArray(s.recipes.id, ids))).map((r) => r.id));
  return new Set(items.filter((i) => refs(i).some((r) => !there.has(r.recipeId))).map((i) => i.id));
}

/**
 * The rows of a list about to be written again, waiting for a tick on its way: read without it, the
 * row just bought would be rewritten or taken away as one still to buy.
 */
export const lockItems = (tx: Tx, listId: string) => tx.select().from(s.shoppingItems).where(eq(s.shoppingItems.listId, listId)).orderBy(asc(s.shoppingItems.id)).for("update");

/** What of each row went into a pantry, by row; a row that never did is not there. */
export type PantryEntries = ReadonlyMap<string, readonly PantryEntry[]>;

/**
 * «Aggiungi gli acquisti alla dispensa» as it was recorded for these rows (frigo.md A.6): its events
 * carry the list in the operation id, whatever pantry they are of, and the rows in the order of the
 * quantities. `pantryId`: the pantry the sums are made with, whose events are here; the others are
 * elsewhere, all of them, also when a row went in more than one. A row marked as
 * added whose event is gone (its pantry was deleted, or the list is a copy) went somewhere, nobody
 * knows how much: an unknown quantity elsewhere.
 */
export async function pantryEntries(db: Db, listId: string, items: readonly ItemRow[], pantryId: string | null): Promise<PantryEntries> {
  const out = new Map<string, PantryEntry[]>();
  const add = (id: string, e: PantryEntry) => out.set(id, [...(out.get(id) ?? []), e]);
  const mine = new Set(items.map((i) => i.id));
  const events = await db
    .select({ pantryId: s.inventoryEvents.pantryId, adjustments: s.inventoryEvents.adjustments, result: s.inventoryEvents.result })
    .from(s.inventoryEvents)
    .where(ofList(listId))
    .orderBy(asc(s.inventoryEvents.createdAt), asc(s.inventoryEvents.id));
  const asOther = new Set(items.filter((i) => boughtForSeveral(i) || otherFoodsOf(i).length > 0).map((i) => i.id));
  for (const e of events) {
    const rows = (e.result as { fromList?: { itemIds: string[] } }).fromList?.itemIds ?? [];
    const bought = e.adjustments as PurchaseAdjustment[];
    rows.forEach((id, n) => mine.has(id) && add(id, { here: e.pantryId === pantryId, quantity: bought[n]?.quantity ?? null, ...(asOther.has(id) && bought[n] ? { as: bought[n].ingredientId } : {}) }));
  }
  for (const i of items) if (i.addedToPantryAt && !out.has(i.id)) add(i.id, { here: false, quantity: null });
  return out;
}

const foodsIn = (items: ReadonlyArray<Pick<ProposedItem, "requirementIds">>) => [...new Set(items.flatMap((i) => i.requirementIds).flatMap(foodsOfRequirement))];

/** The needs a row was written for, and those an answer about it named: once two foods are parted they are not the same. */
const needsOfRow = (i: ItemRow): string[] => {
  if (i.origin !== "recipe" || !i.content) return [];
  const c = i.checkedFor as NeedToCheck | null;
  return [...(i.content as ProposedItem).requirementIds, ...(c?.gaps ?? []).map((g) => g.requirementId), ...(c?.of ?? [])];
};

/** Recipe line → the food it is written on, for the needs that are lines nobody recognised. */
async function foodsOfLines(db: Db, requirementIds: readonly string[]): Promise<Map<string, string>> {
  const lines = [...new Set(requirementIds.flatMap((id) => lineOfRequirement(id) ?? []))];
  if (lines.length === 0) return new Map();
  const rows = await db.select({ id: s.recipeIngredients.id, food: s.recipeIngredients.ingredientId }).from(s.recipeIngredients).where(inArray(s.recipeIngredients.id, lines));
  return new Map(rows.flatMap((r) => (r.food ? [[r.id, r.food] as const] : [])));
}

const foodRows = (db: Db, ids: readonly string[]) =>
  db
    .select({ id: s.ingredients.id, parentId: s.ingredients.parentId, name: s.ingredients.canonicalName, isPublic: sql<boolean>`${ingredientUsableBy(null)}` })
    .from(s.ingredients)
    .where(inArray(s.ingredients.id, [...ids]));

/**
 * Where foods that are no more had been merged: a private one goes with the account of who proposed
 * it, and its redirect with it, but the rows of a house keep its id. The register of the operators
 * remembers the two ids, and nothing of whose it was.
 */
async function redirectsOfGone(db: Db, ids: readonly string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const last = await db
    .selectDistinctOn([s.auditEvents.resourceId], { id: s.auditEvents.resourceId, action: s.auditEvents.action, into: sql<string | null>`${s.auditEvents.diff}->>'into'` })
    .from(s.auditEvents)
    .where(and(eq(s.auditEvents.resourceType, "ingredients"), inArray(s.auditEvents.resourceId, [...ids]), inArray(s.auditEvents.action, [MERGE_ACTION, UNMERGE_ACTION])))
    .orderBy(asc(s.auditEvents.resourceId), desc(s.auditEvents.createdAt), desc(s.auditEvents.id));
  const merged = new Map(last.flatMap((e) => (e.id && e.into && e.action === MERGE_ACTION ? [[e.id, e.into] as const] : [])));
  // The one it went into may have been merged since.
  const further = await loadRedirects(db, merged.values());
  return new Map([...merged].map(([id, into]) => [id, further.get(into) ?? into]));
}

/** Food ids as the catalogue reads them now: where the merged ones went, and the rows of all of them. */
async function readFoods(db: Db, ids: readonly string[]) {
  const redirects = await loadRedirects(db, ids);
  const there = await foodRows(db, [...ids, ...redirects.values()]);
  const gone = await redirectsOfGone(db, ids.filter((id) => !there.some((f) => f.id === id)));
  const foods = gone.size ? [...there, ...(await foodRows(db, [...gone.values()]))] : there;
  return { into: new Map([...redirects, ...gone]), foods, parentOf: new Map(foods.map((f) => [f.id, f.parentId])) };
}

/** «Tuorlo, uovo», one box of eggs: a row of one product for several needs says no ingredient of its own (`buildListItems`). */
export const boughtForSeveral = (i: Pick<ItemRow, "origin" | "content">): boolean => {
  const c = i.content as ProposedItem | null;
  return i.origin === "recipe" && !!c && !c.ingredientId && c.requirementIds.length > 1;
};

/** A product that is another food than its row's: a substitute, or the whole it comes out of (spesa.md §5.6). */
const otherFoodsOf = (i: Pick<ItemRow, "origin" | "content">): string[] => {
  const product = i.origin === "recipe" ? (i.content as ProposedItem | null)?.product : null;
  return [...(product?.substitutes ?? []), ...(product?.boughtAs ?? [])].map((x) => x.ingredientId);
};

/**
 * Of the rows bought for several ingredients, or with a product that is another food, those each can
 * go into a pantry as, the one to propose first (spesa.md §5.5). Read from the needs the row was
 * written with, so lists already saved have them too. Only what `principalId` sees: another member's
 * private food is not theirs to choose.
 */
export async function pantryFoods(db: Db, items: readonly ItemRow[], principalId: string | null): Promise<Map<string, PantryFood[]>> {
  const asOther = items.filter((i) => boughtForSeveral(i) || otherFoodsOf(i).length > 0);
  if (asOther.length === 0) return new Map();
  const now = await readFoods(db, [...new Set([...asOther.flatMap((i) => (i.content as ProposedItem).requirementIds).flatMap(foodsOfRequirement), ...asOther.flatMap(otherFoodsOf)])]);
  const of = new Map(asOther.map((i) => [i.id, foodsReallyBought(i.content as ProposedItem, now) ?? []]));
  const ids = [...of.values()].flat();
  const [seen, boughtAs] = await Promise.all([loadEffectiveIngredients(db, ids, principalId), loadBoughtAs(db, ids)]);
  return new Map([...of].map(([id, foods]) => [id, pantryFoodsOf(foods.flatMap((x) => (seen.has(x) ? [{ ingredientId: x, name: seen.get(x)!.canonicalName }] : [])), boughtAs)]));
}

/** What a recalculation needs to know of the catalogue to read rows written before a merge, or its undo (alimenti.md §3.6). */
export async function foodsNow(db: Db, items: readonly ItemRow[], proposal: Pick<Proposal, "items" | "withPast">): Promise<FoodsNow> {
  const ofRows = items.flatMap(needsOfRow);
  const lines = await foodsOfLines(db, ofRows);
  const needs = [...proposal.items, ...Object.values(proposal.withPast ?? {}).flatMap((n) => n.items)];
  const ids = [...new Set([...ofRows.flatMap(foodsOfRequirement), ...foodsIn(needs), ...lines.values()])];
  if (ids.length === 0) return NO_MERGES;
  const { into, foods, parentOf } = await readFoods(db, ids);
  const read = [...new Set([...ids, ...into.values()])];
  // Only a food of the public catalogue: the private one of whoever wrote the recipe stays a line, with no name.
  const catalogue = new Set(foods.filter((f) => f.isPublic).map((f) => f.id));
  const lineFood = new Map([...lines].map(([line, food]) => [line, into.get(food) ?? food] as const).filter(([, food]) => catalogue.has(food)));
  return { into, parentOf, nameOf: new Map(foods.map((f) => [f.id, f.name])), conversions: await loadConversions(db, read), lineFood };
}

/**
 * The plan for the rows as they are now, for a preview and for applying it. `unseen`: applied with
 * no preview («Fai la spesa» on an open list), so the rows of meals already past stay instead of
 * being taken away without a word.
 */
export async function planFor(db: Db, listId: string, items: readonly ItemRow[], proposal: Pick<Proposal, "items" | "foodsAt" | "requirementIds" | "coveredByPantry" | "withPast" | "selections" | "pantryId">, { unseen = false } = {}) {
  const entries = await pantryEntries(db, listId, items, proposal.pantryId);
  const frozen = await frozenItems(db, items, proposal.selections);
  return planRecalculation(
    items.map((i) => existingOf(i, entries.get(i.id))),
    proposal.items,
    { frozen, covered: proposal.coveredByPantry, withPast: new Map(Object.entries(proposal.withPast ?? {})), unseen, foods: await foodsNow(db, items, proposal) },
  );
}

/**
 * A row already in a pantry was bought, ticked or not (frigo.md §4.1): a recalculation keeps
 * what was bought and measures what is missing from it, as for a tick, instead of rewriting it.
 */
export function existingOf(r: ItemRow, entered: readonly PantryEntry[] = []): ExistingItem {
  return {
    id: r.id,
    origin: r.origin,
    content: (r.content as ProposedItem | null) ?? null,
    checked: r.checked || r.addedToPantryAt !== null || entered.length > 0,
    state: r.state,
    topUp: (r.topUp as Quantity | null) ?? null,
    toCheck: r.toCheck,
    checkedFor: r.checkedFor as NeedToCheck | null,
    entered,
  };
}

/**
 * With nothing more to buy, a row that a top-up had opened again is in the pantry as its last
 * purchase said: otherwise «Aggiungi gli acquisti» would propose that purchase a second time.
 */
const lastPurchase = (column: "created_at" | "created_by_principal_id") =>
  sql`(select e.${sql.identifier(column)} from ${s.inventoryEvents} e where e.id = ${s.shoppingItems.addedToPantryEventId})`;
const backInPantry = {
  addedToPantryAt: sql`coalesce(${s.shoppingItems.addedToPantryAt}, ${lastPurchase("created_at")})`,
  addedToPantryByPrincipalId: sql`case when ${s.shoppingItems.addedToPantryAt} is null then ${lastPurchase("created_by_principal_id")} else ${s.shoppingItems.addedToPantryByPrincipalId} end`,
};

/** Nothing to check, and nothing said about it. */
export const LOOKED_AT = { toCheck: false, checkedFor: null };
export const checkValues = (check: Check | null) => (check ? { toCheck: check.open, checkedFor: { required: check.required, gaps: check.gaps, hasUnknownPart: check.hasUnknownPart, ...(check.packages ? { packages: check.packages } : {}), ...(check.of ? { of: check.of } : {}) } } : LOOKED_AT);

/** Of a bought row only the note of what other meals keep moves: it is why there may be more to buy. */
const reservedNow = (reserved: ProposedItem["reserved"]) =>
  sql`case when ${s.shoppingItems.content} is null then null else ${s.shoppingItems.content} - 'reserved' || ${JSON.stringify(reserved ? { reserved } : {})}::jsonb end`;

/** Apply a recalculation plan on the rows as they are now: ticks and manual rows stay (spec §15.3). */
export async function applyPlan(tx: Tx, listId: string, ops: RecalculationOp[]) {
  for (const op of ops) {
    if (op.op === "add") await tx.insert(s.shoppingItems).values(recipeItemValues(listId, op.item));
    else if (op.op === "update")
      await tx
        .update(s.shoppingItems)
        // The key follows the content: after a merge of two foods the same need has another one. If a
        // row that stays on its own has it already, this one is only told apart: nobody reads it.
        .set({
          itemKey: sql`case when exists (select 1 from shopping_items o where o.list_id = ${listId}::uuid and o.item_key = ${op.item.key} and o.id <> ${op.itemId}::uuid) then ${`${op.item.key}#${op.itemId}`} else ${op.item.key} end`,
          content: op.item,
          name: op.item.name.slice(0, 300),
          // A department somebody chose by hand (it differs from the computed one) stays theirs.
          department: sql`case when ${s.shoppingItems.department}::text is distinct from (${s.shoppingItems.content}->>'department') then ${s.shoppingItems.department} else ${op.item.department}::department end`,
          state: stateOfItem(op.item),
          topUp: null,
          ...LOOKED_AT,
          version: sql`${s.shoppingItems.version} + 1`,
          updatedAt: sql`now()`,
        })
        .where(eq(s.shoppingItems.id, op.itemId));
    // The snapshot of what was bought stays; only the top-up and the state move. A top-up is
    // something more to buy: a row already in a pantry can go in again, for the top-up only. The
    // event stays: it says that what was bought before is in there.
    else if (op.op === "keep_checked")
      await tx
        .update(s.shoppingItems)
        .set({
          state: "needed",
          content: reservedNow(op.item.reserved),
          topUp: op.topUp,
          ...checkValues(op.check),
          ...(op.topUp ? { addedToPantryAt: null, addedToPantryByPrincipalId: null } : backInPantry),
          version: sql`${s.shoppingItems.version} + 1`,
          updatedAt: sql`now()`,
        })
        .where(eq(s.shoppingItems.id, op.itemId));
    else if (op.op === "settle")
      await tx
        .update(s.shoppingItems)
        .set({ state: "needed", topUp: null, ...LOOKED_AT, ...backInPantry, version: sql`${s.shoppingItems.version} + 1`, updatedAt: sql`now()` })
        .where(eq(s.shoppingItems.id, op.itemId));
    // Nobody knows what is missing: nothing changes, and the row says so. A top-up of before stays while it is
    // still to buy; once in the pantry it is bought (a new top-up empties `addedToPantryAt`), and goes away.
    else if (op.op === "to_check")
      await tx
        .update(s.shoppingItems)
        .set({
          state: "needed",
          content: reservedNow(op.reserved),
          topUp: sql`case when ${s.shoppingItems.addedToPantryAt} is null then ${s.shoppingItems.topUp} end`,
          ...checkValues(op.check),
          version: sql`${s.shoppingItems.version} + 1`,
          updatedAt: sql`now()`,
        })
        .where(eq(s.shoppingItems.id, op.itemId));
    else if (op.op === "not_needed")
      await tx.update(s.shoppingItems).set({ state: "not_needed", topUp: null, ...LOOKED_AT, version: sql`${s.shoppingItems.version} + 1`, updatedAt: sql`now()` }).where(eq(s.shoppingItems.id, op.itemId));
    else await tx.delete(s.shoppingItems).where(eq(s.shoppingItems.id, op.itemId));
  }
}

/**
 * What «C'è» or «Da comprare» writes on a row (spesa.md §4.3); nothing when it is already the answer.
 * The pantry stays as it is: nobody said how much there is. A ticked row was bought, so there is
 * nothing left to ask.
 */
export function pantryAnswerPatch(item: ItemRow, answer: PantryAnswer): { content?: ProposedItem; state?: ItemRow["state"] } {
  const content = item.content as ProposedItem | null;
  if (item.origin !== "recipe" || !content?.pantryCheck) throw new AppError(422, "VALIDATION_FAILED", "Su questa riga non c'è niente da controllare in dispensa.");
  if (content.pantryCheck.answer === answer) return {};
  if (item.checked || item.addedToPantryEventId) throw new AppError(422, "VALIDATION_FAILED", "Questa riga è già stata presa: la risposta non si può più cambiare.");
  const next = answerPantry(content, answer);
  return { content: next, state: stateOfItem(next) };
}

/**
 * «Togli dalla lista» and «Rimetti» on what a recipe asks for: the row stays, or the next recalculation
 * would write it again. The others are deleted.
 */
export function removedPatch(item: ItemRow, removed: boolean): { content?: ProposedItem; state?: ItemRow["state"] } {
  const content = item.content as ProposedItem | null;
  if (item.origin !== "recipe" || !content) throw new AppError(422, "VALIDATION_FAILED", "Questa riga non viene da una ricetta: si può eliminare.");
  if (!!content.removed === removed && (!removed || item.state === "not_needed")) return {};
  if (item.checked) throw new AppError(422, "VALIDATION_FAILED", "Questa riga è già nel carrello: per toglierla, togli prima la spunta.");
  // Said to be at home, or bought and not needed any more: it is not to buy already.
  if (removed && item.state !== "needed") throw new AppError(422, "VALIDATION_FAILED", "Questa riga non è già più tra le cose da comprare.");
  const next = withRemoved(content, removed);
  return { content: next, state: stateOfItem(next) };
}

/** What `ItemPatch` says of what is to buy: an answer about the pantry, or the row taken off and put back. */
export function toBuyPatch(item: ItemRow, body: { pantryAnswer?: PantryAnswer | undefined; removed?: boolean | undefined }): { content?: ProposedItem; state?: ItemRow["state"] } {
  if (body.pantryAnswer && body.removed !== undefined) throw new AppError(422, "VALIDATION_FAILED", "Una cosa alla volta: la risposta sulla dispensa, o togliere la riga.");
  if (body.pantryAnswer) return pantryAnswerPatch(item, body.pantryAnswer);
  return body.removed === undefined ? {} : removedPatch(item, body.removed);
}

/** With one of those: the row is still not ticked. A tick never moves `version`. */
export const stillUnticked = (body: { pantryAnswer?: PantryAnswer | undefined; removed?: boolean | undefined }): SQL | undefined =>
  body.pantryAnswer || body.removed !== undefined ? eq(s.shoppingItems.checked, false) : undefined;

/**
 * The recipe of the list a row written by hand is said to be for. One of its selections, or one its rows
 * name: in a copy, a recipe the reader can't open is left only there.
 */
export async function recipeOfList(db: Db | Tx, listId: string, recipeId: string): Promise<ManualItemRecipe> {
  const [sel] = await db
    .select({ title: s.listRecipeSelections.title })
    .from(s.listRecipeSelections)
    .where(and(eq(s.listRecipeSelections.listId, listId), eq(s.listRecipeSelections.recipeId, recipeId)))
    .limit(1);
  if (sel) return { recipeId, title: sel.title };
  const rows = await db.select({ content: s.shoppingItems.content }).from(s.shoppingItems).where(and(eq(s.shoppingItems.listId, listId), eq(s.shoppingItems.origin, "recipe")));
  const ref = rows.flatMap((r) => (r.content as ProposedItem).recipes).find((r) => r.recipeId === recipeId);
  if (!ref) throw new AppError(422, "VALIDATION_FAILED", "Questa ricetta non è più nella lista: scegline un'altra, o nessuna.");
  return { recipeId, title: ref.title };
}

/** `forRecipe` as `ItemPatch` changes it; nothing when it is already that one. */
export async function forRecipePatch(db: Db | Tx, item: ItemRow, recipeId: string | null | undefined): Promise<{ forRecipe?: ManualItemRecipe | null }> {
  if (recipeId === undefined) return {};
  if (item.origin !== "manual") throw new AppError(422, "VALIDATION_FAILED", "La ricetta si sceglie solo per le righe aggiunte a mano.");
  if (((item.forRecipe as ManualItemRecipe | null)?.recipeId ?? null) === recipeId) return {};
  return { forRecipe: recipeId === null ? null : await recipeOfList(db, item.listId, recipeId) };
}

/**
 * Inside a conditional UPDATE of a row: its list is still one the caller sees
 * (§8.7). Someone removed from the house between the access check and the
 * write gets 404, and the write does not land under their name.
 */
export const itemStillVisible = (principalId: string): SQL =>
  sql`exists (select 1 from ${s.shoppingLists} where ${s.shoppingLists.id} = ${s.shoppingItems.listId} and ${listVisible(principalId)})`;

/**
 * A tick (docs/algoritmi/condivisione.md §10.1, A.6). It moves `check_version`
 * and never `version`, so a tick and a price written on the same row never
 * conflict. Online the last tick wins; the same state twice changes nothing.
 * From the offline queue (`expectedCheckVersion`): applied only if nobody
 * touched the tick since; otherwise 409 CHECK_CONFLICT with the row as it is.
 * A tick is for the amount the page showed (`seen`): the row is locked, so a
 * recalculation comes either before it, and here the amount is another one
 * (409 VERSION_CONFLICT), or after, and finds the row bought.
 * A tick on a row somebody meanwhile said is at home, or took off the list, means it was bought: the
 * answer becomes «Da comprare», or the row is back, or it would be in the cart and not to buy at
 * once. That changes the row itself, so here `version` moves too.
 */
export async function applyCheck(
  db: Db,
  listId: string,
  itemId: string,
  principalId: string,
  body: ItemCheck,
  /** Personal and house lists pass `itemStillVisible`; a room list checks the room itself. */
  guard?: SQL,
  /** The code of what was taken, only for a personal list. */
  purchasedGtin: string | null = null,
): Promise<ItemRow> {
  return db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(s.shoppingItems)
      .where(and(eq(s.shoppingItems.id, itemId), eq(s.shoppingItems.listId, listId)))
      .for("no key update");
    if (!current) throw notFound();
    // Read again under the lock: whoever was removed meanwhile learns nothing, not even a conflict.
    if (guard) {
      const [still] = await tx.select({ id: s.shoppingItems.id }).from(s.shoppingItems).where(and(eq(s.shoppingItems.id, itemId), guard));
      if (!still) throw notFound();
    }
    if (current.checked === body.checked) {
      if (!body.checked || !purchasedGtin || current.purchasedGtin === purchasedGtin) return current;
      // Taken back and ticked again with another code before the first answer: only the code is new.
      const [row] = await tx.update(s.shoppingItems).set({ purchasedGtin }).where(and(eq(s.shoppingItems.id, itemId), guard)).returning();
      return row ?? current;
    }
    const content = current.content as ProposedItem | null;
    const bought = body.checked ? boughtAnyway({ ...current, content }) : null;
    const now = seenOf({ content, quantityText: current.quantityText });
    const { seen } = body;
    // Ticked where it was still to decide, or already «Da comprare».
    const same = (c: ProposedItem | null) => !seen || sameToBuy(seen, seenOf({ content: c, quantityText: current.quantityText }));
    if (body.checked && !same(content) && !(bought && same(bought))) {
      const details: ItemSeenConflict = { now };
      throw new AppError(409, "VERSION_CONFLICT", `Intanto la quantità di «${current.name}» è cambiata: questa spunta non è stata salvata. Guarda quanto ne serve adesso e spunta di nuovo.`, {
        currentVersion: current.version,
        details,
      });
    }
    if (body.expectedCheckVersion !== undefined && body.expectedCheckVersion !== current.checkVersion) {
      throw new AppError(409, "CHECK_CONFLICT", "Mentre eri senza rete qualcuno ha cambiato questa spunta: abbiamo tenuto la sua.", {
        currentVersion: current.checkVersion,
        details: { checked: current.checked, checkVersion: current.checkVersion },
      });
    }
    const [row] = await tx
      .update(s.shoppingItems)
      .set({
        checked: body.checked,
        // Whoever ticks or unticks it has looked.
        toCheck: false,
        checkedAt: body.checked ? sql`now()` : null,
        checkedByPrincipalId: principalId,
        checkVersion: sql`${s.shoppingItems.checkVersion} + 1`,
        purchasedGtin: body.checked ? purchasedGtin : null,
        ...(bought ? { content: bought, state: stateOfItem(bought), version: sql`${s.shoppingItems.version} + 1`, updatedAt: sql`now()` } : {}),
      })
      .where(and(eq(s.shoppingItems.id, itemId), guard))
      .returning();
    if (!row) throw notFound();
    return row;
  });
}
