import type { ItemUncertainty } from "@boh/contracts";
import { ingredientOrMergedInto, loadEffectiveIngredients, publicRecipeSql, schema as s, type Database } from "@boh/db";
import { buildListItems, computeQuote, type EngineObservation, type EngineProduct } from "@boh/domain";
import { and, asc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import type { Config } from "../config.ts";
import { ingredientIdsOfLines, loadConversions, loadEngineLines, loadExclusions } from "./quote-service.ts";
import { dec, isOfferOnly, matchVisible, pricePayable, priceRoleIs, READABLE_PROVIDER_STATUSES, type PriceRole } from "./visibility.ts";

/**
 * «Perché mancano i prezzi» for the operator (`ops coverage --unpriced`, docs/algoritmi/spesa.md §5.7):
 * every public recipe, as it is written, against the price list of each chain. Public data only, and
 * counted: no list, person, house, own store or private recipe, food, match or price is read.
 */
export interface UnpricedOfChain {
  chain: string;
  recipes: number;
  /** What the recipes would put on a list, one row per food of each recipe. */
  rows: number;
  unpriced: number;
  causes: Array<{
    cause: ItemUncertainty;
    rows: number;
    /** Foods of the public catalogue, the most asked first. None for a line whose food nobody recognised. */
    foods: Array<{ name: string; rows: number }>;
  }>;
}

export async function unpricedByChain(db: Database, config: Pick<Config, "PRICE_MAX_AGE_HOURS">, now: Date): Promise<UnpricedOfChain[]> {
  const chains = await db
    .select({ contextId: s.salesContexts.id, chain: s.retailers.name })
    .from(s.salesContexts)
    .innerJoin(s.retailers, eq(s.retailers.id, s.salesContexts.retailerId))
    .where(and(eq(s.salesContexts.scope, "public"), eq(s.salesContexts.dataMode, "provider"), readable(s.salesContexts.providerId)))
    .orderBy(asc(s.retailers.name));
  if (chains.length === 0) return [];
  const versions = (await db.select({ id: s.recipes.currentVersionId }).from(s.recipes).where(and(publicRecipeSql(), isNotNull(s.recipes.currentVersionId))).orderBy(asc(s.recipes.id))).map((r) => r.id!);
  // Read as nobody: only public foods have a name here.
  const linesOf = await loadEngineLines(db, versions, null);
  const ingredientIds = ingredientIdsOfLines([...linesOf.values()].flat());
  const [conversions, excludedIngredients, products] = [await loadConversions(db, ingredientIds), await loadExclusions(db), await publicProducts(db, ingredientIds)];

  const out: UnpricedOfChain[] = [];
  for (const { contextId, chain } of chains) {
    const observations = await listPrices(db, config, contextId, products.map((p) => p.productId));
    const had = await everListed(db, contextId);
    // A chain nobody has read yet is no shop without anything: the same rule as `neverStocked`.
    const notStocked = had.size === 0 ? [] : products.map((p) => p.productId).filter((id) => !had.has(id));
    const causes = new Map<ItemUncertainty, { rows: number; foods: Map<string, number> }>();
    let rows = 0;
    let unpriced = 0;
    for (const [recipeVersionId, lines] of linesOf) {
      const result = computeQuote({
        now: now.toISOString(),
        recipes: [{ recipeVersionId, scale: "1", lines, selectedAlternativeIds: [], selectedOptionalIds: [], quantityOverrides: {} }],
        lots: null,
        products,
        observations,
        notStocked,
        conversions,
        excludedIngredients,
        loyaltyEligibility: false,
        productOverrides: {},
        confirmations: [],
        budget: null,
        people: null,
        evaluationMode: "provider",
      });
      const { items } = buildListItems(
        { requirements: result.requirements, purchaseLines: result.purchaseLines, possibleLines: result.possibleLines, missingUnresolved: result.costs.missingPurchase.unresolved },
        { lineRecipe: new Map(), departmentOfIngredient: () => "altro", hasStore: true },
      );
      rows += items.length;
      for (const item of items) {
        if (item.product) continue;
        unpriced++;
        const cause = item.uncertainty ?? "quantity_unknown";
        const at = causes.get(cause) ?? { rows: 0, foods: new Map<string, number>() };
        at.rows++;
        if (item.ingredientId) at.foods.set(item.name, (at.foods.get(item.name) ?? 0) + 1);
        causes.set(cause, at);
      }
    }
    out.push({
      chain,
      recipes: versions.length,
      rows,
      unpriced,
      causes: [...causes]
        .map(([cause, c]) => ({ cause, rows: c.rows, foods: [...c.foods].map(([name, n]) => ({ name, rows: n })).sort((a, b) => b.rows - a.rows || a.name.localeCompare(b.name, "it")) }))
        .sort((a, b) => b.rows - a.rows || a.cause.localeCompare(b.cause)),
    });
  }
  return out;
}

/** The provider of the row may be read and is not a demo. `accountOnly` is about who reads the site: here the operator does. */
const readable = (providerId: typeof s.products.providerId | typeof s.priceObservations.providerId | typeof s.salesContexts.providerId) =>
  sql`exists (select 1 from ${s.priceProviders} pp where pp.id = ${providerId} and not pp.is_demo and pp.status in (${sql.join(READABLE_PROVIDER_STATUSES.map((x) => sql`${x}`), sql`, `)}))`;

async function publicProducts(db: Database, ingredientIds: string[]): Promise<EngineProduct[]> {
  if (ingredientIds.length === 0) return [];
  const rows = await db
    .select({ product: s.products, ingredientId: s.productMatches.ingredientId })
    .from(s.productMatches)
    .innerJoin(s.products, eq(s.products.id, s.productMatches.productId))
    .where(and(ingredientOrMergedInto(s.productMatches.ingredientId, ingredientIds), eq(s.productMatches.status, "approved"), matchVisible(null), eq(s.products.scope, "public"), readable(s.products.providerId)))
    .orderBy(asc(s.products.id));
  const effective = await loadEffectiveIngredients(db, rows.map((r) => r.ingredientId), null);
  const out = new Map<string, EngineProduct>();
  for (const { product: p, ingredientId } of rows) {
    const food = effective.get(ingredientId)?.id;
    if (!food) continue;
    const had = out.get(p.id);
    if (had) {
      if (!had.ingredientIds.includes(food)) had.ingredientIds.push(food);
      continue;
    }
    out.set(p.id, {
      productId: p.id,
      name: p.name,
      brand: p.brand,
      packageLabel: p.packageLabel,
      ingredientIds: [food],
      usable: { value: dec(p.usableQuantity), unit: p.usableUnit },
      variableWeight: p.variableWeight,
      increment: p.incrementQuantity ? { value: dec(p.incrementQuantity), unit: p.usableUnit } : null,
    });
  }
  return [...out.values()];
}

/** Every product the chain's list ever had, at any price: also one withdrawn since. */
async function everListed(db: Database, contextId: string): Promise<Set<string>> {
  const rows = await db
    .selectDistinct({ id: s.priceObservations.productId })
    .from(s.priceObservations)
    .where(and(eq(s.priceObservations.contextId, contextId), isNull(s.priceObservations.ownerPrincipalId), readable(s.priceObservations.providerId)));
  return new Set(rows.map((r) => r.id));
}

/** The newest price of each product in the chain's own list; behind an offer alone, the last full one. */
async function listPrices(db: Database, config: Pick<Config, "PRICE_MAX_AGE_HOURS">, contextId: string, productIds: string[]): Promise<EngineObservation[]> {
  const newest = async (ids: string[], role?: PriceRole) =>
    ids.length === 0
      ? []
      : await db
          .selectDistinctOn([s.priceObservations.productId])
          .from(s.priceObservations)
          .where(
            and(
              eq(s.priceObservations.contextId, contextId),
              inArray(s.priceObservations.productId, ids),
              isNull(s.priceObservations.ownerPrincipalId),
              readable(s.priceObservations.providerId),
              role ? priceRoleIs(role) : pricePayable(),
            ),
          )
          .orderBy(asc(s.priceObservations.productId), sql`${s.priceObservations.observedAt} desc`, sql`${s.priceObservations.createdAt} desc`);
  const latest = await newest(productIds);
  const full = await newest(latest.filter(isOfferOnly).map((o) => o.productId), "full");
  const maxAge = new Map(
    (await db.select({ id: s.priceProviders.id, policy: s.priceProviders.policy }).from(s.priceProviders)).map((p) => [p.id, (p.policy as { freshnessMaxAgeHours?: number }).freshnessMaxAgeHours ?? config.PRICE_MAX_AGE_HOURS]),
  );
  return [...latest, ...full].map((o) => ({
    observationId: o.id,
    productId: o.productId,
    priceCents: o.priceCents,
    observedAt: o.observedAt.toISOString(),
    observedAtPrecision: o.observedAtPrecision,
    sourceType: o.sourceType,
    availability: o.availability,
    promotion: (o.promotion as EngineObservation["promotion"]) ?? null,
    ...(isOfferOnly(o) ? { offerOnly: true as const } : {}),
    validUntil: o.validUntil?.toISOString() ?? null,
    maxAgeHours: (o.providerId && maxAge.get(o.providerId)) || config.PRICE_MAX_AGE_HOURS,
  }));
}
