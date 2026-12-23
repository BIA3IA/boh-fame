import type { SalesContext, StoreComparison } from "@boh/contracts";
import { ingredientOrMergedInto, schema as s, type Database } from "@boh/db";
import { compareStores, distanceMeters, pricedElsewhere, readRows, recognizeChain, storeFigures, suggestSplit, zonedDate, type ExistingItem, type SettledNeeds, type SplitStore } from "@boh/domain";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { Config } from "../config.ts";
import { evaluateAt, loadNeeds } from "../pricing/quote-service.ts";
import { contextVisible, loadContexts, loadVisibleContext, matchVisible, observationVisible, pricePayable, priceSources, productVisible, toSalesContext, type ContextRow } from "../pricing/visibility.ts";
import { twoStoresOf } from "../pricing/two-stores.ts";
import { existingOf, foodsNow, requestOf, rowsOf, type ListRow } from "./service.ts";
import { earlierOf } from "./reserved.ts";
import { storedRecipes, withCalendar } from "./week-meals.ts";
import { asStored, stillToCook } from "./week.ts";

/** One engine run each (docs/algoritmi/spesa.md A.7). */
const STORES_MAX = 8;

/** The stores with a price for most of those foods. Demo and real prices are never compared (AC-53). */
async function storesWith(db: Database, config: Config, principalId: string, foods: string[], current: ContextRow | null, now: Date): Promise<ContextRow[]> {
  if (foods.length === 0) return [];
  const foodsPriced = sql<number>`count(distinct ${s.productMatches.ingredientId})::int`;
  const isDemo = sql<boolean>`${s.salesContexts.dataMode} = 'demo'`;
  const sources = priceSources(sql`select ${s.salesContexts.id} from ${s.salesContexts} where ${contextVisible(config, principalId)}`);
  const find = async (demo: boolean) =>
    db
      .select({ id: s.salesContexts.id, n: foodsPriced })
      .from(s.priceObservations)
      .innerJoin(sql`${sources} sources`, sql`sources.source_id = ${s.priceObservations.contextId}`)
      .innerJoin(s.salesContexts, sql`${s.salesContexts.id} = sources.context_id`)
      .innerJoin(s.products, eq(s.products.id, s.priceObservations.productId))
      .innerJoin(s.productMatches, eq(s.productMatches.productId, s.products.id))
      .where(
        and(
          demo ? isDemo : sql`not ${isDemo}`,
          ingredientOrMergedInto(s.productMatches.ingredientId, foods),
          eq(s.productMatches.status, "approved"),
          matchVisible(principalId),
          productVisible(principalId, demo),
          observationVisible(principalId),
          pricePayable(now),
        ),
      )
      .groupBy(s.salesContexts.id)
      .orderBy(sql`${foodsPriced} desc`, s.salesContexts.id)
      .limit(STORES_MAX);
  let found = await find(current?.ctx.dataMode === "demo");
  if (!current && found.length === 0) found = await find(true);
  const ids = found.map((r) => r.id).filter((id) => id !== current?.ctx.id).slice(0, current ? STORES_MAX - 1 : STORES_MAX);
  const others = ids.length ? await loadContexts(db, and(inArray(s.salesContexts.id, ids), contextVisible(config, principalId))!, STORES_MAX) : [];
  return [...(current ? [current] : []), ...others];
}

interface Compared extends SplitStore {
  context: SalesContext;
  current: boolean;
}

const splitStore = ({ ctx, store, retailer }: ContextRow): Pick<SplitStore, "id" | "storeId" | "chain" | "position"> => ({
  id: ctx.id,
  storeId: ctx.storeId,
  chain: store ? (recognizeChain({ brand: retailer?.name ?? null, name: store.name }) ?? store.retailerId) : null,
  position: store && store.latitude !== null && store.longitude !== null ? { lat: store.latitude, lon: store.longitude } : null,
});

/** What the rows of the list already say. A ticked row that later needs more is left out whole. */
function settledBy(rows: readonly ExistingItem[]): SettledNeeds {
  const needs = rows.flatMap((r) => (r.content ? [{ ...r, content: r.content }] : []));
  return {
    done: new Set(needs.filter((r) => r.checked || r.state === "not_needed").flatMap((r) => r.content.requirementIds)),
    answers: new Map(needs.flatMap(({ content: c }) => (c.pantryCheck?.answer ? c.requirementIds.map((id) => [id, c.pantryCheck!.answer!] as const) : []))),
  };
}

/**
 * The list as it is, in other stores: same recipes, pantry, answers and choices. Nothing is kept:
 * choosing a store goes through the preview, like any other change.
 */
export async function compareListStores(db: Database, config: Config, principalId: string, asked: ListRow, now: Date): Promise<StoreComparison> {
  const twoStores = await twoStoresOf(db, principalId);
  const none = { stores: [], split: null, twoStores, elsewhere: [] };
  const { list, calendar } = await withCalendar(db, asked);
  const { rows: stored } = await storedRecipes(db, list, calendar);
  const today = zonedDate(now);
  const { live } = stillToCook(stored.map(asStored), stored, today);
  if (live.length === 0) return { ...none, toCheck: 0 };
  const items = await db.select().from(s.shoppingItems).where(and(eq(s.shoppingItems.listId, list.id), eq(s.shoppingItems.origin, "recipe")));
  const request = requestOf({
    recipes: live.map((r) => r.input),
    pantryId: list.pantryId,
    salesContextId: null,
    loyaltyEligibility: list.loyaltyEligibility,
    shoppingDate: list.shoppingDate,
    sufficiencyConfirmations: [],
    houseId: list.houseId,
    earlier: await earlierOf(db, principalId, list, calendar, stored.flatMap((r) => (r.meal?.id ? [r.meal.id] : [])), today),
    allowedVersionIds: new Set(stored.flatMap((r) => (r.recipeVersionId ? [r.recipeVersionId] : []))),
  });
  const needs = await loadNeeds(db, principalId, request, now);
  const current = list.salesContextId ? await loadVisibleContext(db, config, list.salesContextId, principalId) : null;
  const stores: Compared[] = [];
  let settled: SettledNeeds | null = null;
  let toCheck = 0;
  // One at a time: a comparison never takes every connection.
  for (const ctx of await storesWith(db, config, principalId, needs.ingredientIds, current, now)) {
    const built = await rowsOf(db, await evaluateAt(db, config, principalId, request, needs, ctx, now));
    // The same needs in every store: a row written before a merge of foods is read once.
    settled ??= settledBy(readRows(items.map((i) => existingOf(i)), built.items, await foodsNow(db, items, { items: built.items })));
    const { toCheck: open, ...figures } = storeFigures(built.items, settled);
    toCheck = open;
    if (figures.rows === 0) return { ...none, toCheck };
    const here = ctx.ctx.id === list.salesContextId;
    // Its products were matched, but none is right for these needs: nothing to compare.
    if (here || figures.estimatedCents !== null) stores.push({ ...splitStore(ctx), context: toSalesContext(ctx), current: here, ...figures });
  }
  stores.sort(compareStores);
  const physical = stores.filter((x) => x.context.channel !== "online");
  const online = stores.filter((x) => x.context.channel === "online");
  const here = stores.find((x) => x.current);
  const from = here?.position;
  return {
    stores: [...physical, ...online].map(({ id: _id, storeId: _shop, chain: _chain, position, open: _open, ...x }) => ({
      ...x,
      distanceMeters: from && position && !x.current ? distanceMeters(from, position) : null,
    })),
    toCheck,
    // Delivery and minimum order are not known: an online store is never half of a pair.
    split: suggestSplit(physical, twoStores),
    twoStores,
    elsewhere: here ? pricedElsewhere(here, physical.filter((x) => x !== here)) : [],
  };
}
