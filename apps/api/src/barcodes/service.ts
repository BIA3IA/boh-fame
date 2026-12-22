import {
  type Allergen,
  attributionFor,
  type BarcodeFood,
  type BarcodeFoodAnswer,
  type BarcodeLookup,
  type BarcodeProduct,
  type BarcodeProposals,
  type DeclaredAllergens,
  openFoodFactsAttribution,
  type Quantity,
} from "@boh/contracts";
import {
  type Database,
  type EffectiveIngredient,
  holdEffectiveIngredients,
  loadEffectiveIngredients,
  loadProductLinks,
  loadProductMatcher,
  lockVocabulary,
  schema as s,
  type Tx,
} from "@boh/db";
import { gtinForms, offAllergens, packageDiffers, type ParsedCode, undeclaredByFood } from "@boh/domain";
import { and, asc, eq, inArray, isNotNull, isNull, or, type SQL, sql } from "drizzle-orm";
import type { Config } from "../config.ts";
import { AppError, notFound } from "../http/errors.ts";
import type { OffRow, OpenFoodFacts } from "../providers/open-food-facts.ts";
import { type ContextRow, contextVisible, dec, latestObservations, observationVisible, productVisible, providerKeys, toObservation } from "../pricing/visibility.ts";
import { inTransaction } from "../transaction.ts";

/**
 * From a barcode to what it is, which food, and its prices (docs/algoritmi/codice-a-barre.md §3–§5,
 * §7): our own data, then the price sources, then Open Food Facts. Nothing here touches
 * `product_matches`, so a choice never changes a quote.
 */

type Db = Database | Tx;
type ValidCode = Extract<ParsedCode, { ok: true }>;
type ProductRow = typeof s.products.$inferSelect;
type BarcodeFoodRow = typeof s.barcodeFoods.$inferSelect;
type Food = EffectiveIngredient;
type Reason = NonNullable<BarcodeFoodAnswer["proposal"]>["reason"];

const MAX_CANDIDATES = 3;
const NOTHING_KNOWN: BarcodeFoodAnswer = { proposal: null, isFood: null, needsConfirmation: true, allergenWarning: null, candidates: [] };

/** The answer for a code that is not searched: written wrong, or a book. */
export const notSearched = (code: string, kind: "not_food" | null): BarcodeLookup => ({
  code,
  kind,
  outcome: kind ? "not_found" : "invalid",
  product: null,
  food: kind ? { ...NOTHING_KNOWN, isFood: false, needsConfirmation: false } : NOTHING_KNOWN,
  prices: [],
});

const quantityOf = (value: string | null, unit: Quantity["unit"] | null): Quantity | null => (value !== null && unit !== null ? { value: dec(value), unit } : null);

/** The whole package. A piece weighed at the counter has none: each one is different. */
function packageOf(p: ProductRow): Quantity | null {
  if (p.variableWeight) return null;
  // With only the drained weight known, the usable one is that: not what the label says.
  return quantityOf(p.netQuantity, p.netUnit) ?? (p.drainedQuantity === null ? quantityOf(p.usableQuantity, p.usableUnit) : null);
}

const declaredOf = (off: OffRow | null): DeclaredAllergens | null => (off?.outcome === "found" ? offAllergens(off.allergens, off.traces) : null);

/** The rows of one owner (null: public) for a code. A shop's own code only counts inside its chain. */
function rowOf(owner: string | null, code: ValidCode, retailerId: string | null): SQL {
  return and(
    owner ? eq(s.barcodeFoods.ownerPrincipalId, owner) : isNull(s.barcodeFoods.ownerPrincipalId),
    eq(s.barcodeFoods.gtin, code.gtin),
    code.kind === "store_internal" ? (retailerId ? eq(s.barcodeFoods.retailerId, retailerId) : sql`false`) : isNull(s.barcodeFoods.retailerId),
  )!;
}

/** Products with this code that the person may see: theirs first, then ours, then the price sources'. */
async function productsOf(db: Db, config: Config, principalId: string, code: ValidCode, context: ContextRow | null): Promise<ProductRow[]> {
  const where = [inArray(s.products.gtin, gtinForms(code.gtin)), productVisible(principalId, context?.ctx.dataMode === "demo")];
  if (code.kind === "store_internal") {
    // The same number is another product in another chain (§3.1).
    if (!context?.retailer) return [];
    where.push(
      inArray(
        s.products.id,
        db
          .select({ id: s.priceObservations.productId })
          .from(s.priceObservations)
          .innerJoin(s.salesContexts, eq(s.salesContexts.id, s.priceObservations.contextId))
          .innerJoin(s.stores, eq(s.stores.id, s.salesContexts.storeId))
          .where(and(eq(s.stores.retailerId, context.retailer.id), contextVisible(config, principalId), observationVisible(principalId))),
      ),
    );
  }
  return db
    .select()
    .from(s.products)
    .where(and(...where))
    .orderBy(sql`case when ${s.products.ownerPrincipalId} is not null then 0 when ${s.products.providerId} is null then 1 else 2 end`, asc(s.products.createdAt), asc(s.products.id))
    .limit(50);
}

function fromTyped(row: BarcodeFoodRow, source: "yours" | "reviewed"): Omit<BarcodeProduct, "declaredAllergens" | "allergensAttribution"> {
  return {
    productId: null,
    name: row.name!,
    brand: row.brand,
    packageLabel: null,
    netQuantity: quantityOf(row.quantity, row.unit),
    source,
    providerKey: null,
    attribution: null,
    fetchedAt: null,
  };
}

/** The food a code already has, before reading any name; `found` says how. */
async function linkedFood(
  db: Db,
  principalId: string,
  code: ValidCode,
  rows: { shared: BarcodeFoodRow | undefined; products: ProductRow[]; off: OffRow | null },
): Promise<{ food: Food; reason: Reason } | null> {
  /** The one food these ids are; several different ones decide nothing. */
  const only = async (ids: string[], reason: Reason) => {
    const foods = await loadEffectiveIngredients(db, ids, principalId);
    const one = new Map([...foods.values()].map((f) => [f.id, f]));
    return one.size === 1 ? { food: [...one.values()][0]!, reason } : null;
  };
  if (rows.shared?.ingredientId) {
    const found = await only([rows.shared.ingredientId], "reviewed");
    if (found) return found;
  }
  const productIds = rows.products.map((p) => p.id);
  if (productIds.length) {
    const mine = await db
      .select({ id: s.productMatches.ingredientId })
      .from(s.productMatches)
      .where(and(inArray(s.productMatches.productId, productIds), eq(s.productMatches.ownerPrincipalId, principalId), eq(s.productMatches.status, "approved")));
    const found = await only(mine.map((m) => m.id), "your_choice");
    if (found) return found;
  }
  const links = [...(await loadProductLinks(db, productIds)).values()].filter((l) => l.ingredientId !== null);
  const mapped =
    code.kind === "gtin"
      ? await db
          .select({ id: s.providerProductMappings.ingredientId })
          .from(s.providerProductMappings)
          .where(and(inArray(s.providerProductMappings.gtin, gtinForms(code.gtin)), eq(s.providerProductMappings.status, "approved")))
      : [];
  const reviewed = await only([...mapped.map((m) => m.id), ...links.filter((l) => l.mark?.by !== "auto").map((l) => l.ingredientId!)], "reviewed");
  if (reviewed) return reviewed;
  if (rows.off?.categories.length) {
    const categories = await db.select().from(s.offCategoryIngredients).where(inArray(s.offCategoryIngredients.category, rows.off.categories));
    // Theirs go from the widest to the most precise.
    const best = rows.off.categories.flatMap((c) => categories.find((x) => x.category === c) ?? []).at(-1);
    const found = best ? await only([best.ingredientId], "category") : null;
    if (found) return found;
  }
  return only(links.filter((l) => l.mark?.by === "auto").map((l) => l.ingredientId!), "name");
}

export async function lookupBarcode(
  deps: { db: Database; config: Config; off: OpenFoodFacts },
  principalId: string,
  code: ValidCode,
  context: ContextRow | null,
): Promise<BarcodeLookup> {
  const { db, config, off } = deps;
  const retailerId = context?.retailer?.id ?? null;
  const known = await db.select().from(s.barcodeFoods).where(or(rowOf(principalId, code, retailerId), rowOf(null, code, retailerId)));
  const own = known.find((r) => r.ownerPrincipalId !== null);
  const shared = known.find((r) => r.ownerPrincipalId === null);
  const products = await productsOf(db, config, principalId, code, context);
  const observations = context ? await latestObservations(db, context.ctx.id, products.map((p) => p.id), principalId) : new Map();
  const keys = await providerKeys(db);

  // 1 and 2: ours, then the price sources (§3.2).
  let product: Omit<BarcodeProduct, "declaredAllergens" | "allergensAttribution"> | null = null;
  // Among the sources, the one with a price here says how it is sold here.
  const best = products.find((p) => p.scope === "private" || p.providerId === null) ?? products.find((p) => observations.has(p.id)) ?? products[0];
  if (own?.name) product = fromTyped(own, "yours");
  else if (shared?.name) product = fromTyped(shared, "reviewed");
  else if (best) {
    const fromSource = best.scope === "public" && best.providerId !== null;
    const providerKey = fromSource ? (keys.get(best.providerId!) ?? null) : null;
    product = {
      productId: best.id,
      name: best.name,
      brand: best.brand,
      packageLabel: best.packageLabel,
      netQuantity: packageOf(best),
      source: best.scope === "private" ? "yours" : fromSource ? "price_source" : "reviewed",
      providerKey,
      attribution: providerKey ? attributionFor(providerKey) : null,
      fetchedAt: observations.get(best.id)?.fetchedAt.toISOString() ?? null,
    };
  }

  // 3: Open Food Facts, never for a shop's own code. When we know the product, only our copy, for the allergens.
  let copy: OffRow | null = null;
  let unavailable = false;
  if (code.kind === "gtin") {
    if (product) copy = await off.cached(code.gtin);
    else {
      const answer = await off.lookup(code.gtin);
      copy = answer.state === "off" ? null : answer.row;
      unavailable = answer.state === "unavailable";
    }
    if (copy?.outcome !== "found") copy = null;
  }
  const attribution = copy ? openFoodFactsAttribution(code.gtin) : null;
  if (!product && copy) {
    product = {
      productId: null,
      name: copy.name!,
      brand: copy.brand,
      packageLabel: copy.quantityLabel,
      netQuantity: quantityOf(copy.netQuantity, copy.netUnit),
      source: "open_food_facts",
      providerKey: attribution!.providerKey,
      attribution,
      fetchedAt: copy.checkedAt.toISOString(),
    };
  }
  const declaredAllergens = declaredOf(copy);
  const packageKnown = product?.netQuantity ?? quantityOf(copy?.netQuantity ?? null, copy?.netUnit ?? null);

  return {
    code: code.gtin,
    kind: code.kind,
    outcome: product ? "found" : unavailable ? "source_unavailable" : "not_found",
    product: product ? { ...product, declaredAllergens, allergensAttribution: attribution } : null,
    food: await foodAnswer(db, principalId, code, { own, shared, products, off: copy, best, product, declaredAllergens }),
    prices: products
      .flatMap((p) => {
        const o = observations.get(p.id);
        return o ? [{ observation: toObservation(o, keys), packageMismatch: packageDiffers(packageKnown, packageOf(p)) }] : [];
      })
      .sort((a, b) => b.observation.observedAt.localeCompare(a.observation.observedAt)),
  };
}

/** Which food it is (§4), with the label's allergens in the way of any proposal (§4.1). */
async function foodAnswer(
  db: Db,
  principalId: string,
  code: ValidCode,
  k: {
    own: BarcodeFoodRow | undefined;
    shared: BarcodeFoodRow | undefined;
    products: ProductRow[];
    off: OffRow | null;
    best: ProductRow | undefined;
    product: Pick<BarcodeProduct, "name" | "brand" | "netQuantity" | "productId"> | null;
    declaredAllergens: DeclaredAllergens | null;
  },
): Promise<BarcodeFoodAnswer> {
  if (k.own && !k.own.isFood) return { ...NOTHING_KNOWN, isFood: false, needsConfirmation: false };
  const mine = k.own?.ingredientId ? (await loadEffectiveIngredients(db, [k.own.ingredientId], principalId)).get(k.own.ingredientId) : undefined;
  if (!mine && k.shared && !k.shared.isFood) return { ...NOTHING_KNOWN, isFood: false };

  let answer: { food: Food; reason: Reason } | null = mine ? { food: mine, reason: "your_choice" } : await linkedFood(db, principalId, code, k);
  let warning: BarcodeFoodAnswer["allergenWarning"] = null;
  const refused = (food: Food): Allergen[] => undeclaredByFood(k.declaredAllergens, food.allergens);
  if (answer) {
    const allergens = refused(answer.food);
    if (allergens.length === 0) return proposed(answer, !mine);
    warning = { allergens, ingredientName: answer.food.canonicalName };
  }

  let candidates: Food[] = answer ? [answer.food] : [];
  if (k.product) {
    const matcher = await loadProductMatcher(db);
    const stored = k.product.productId ? k.best : undefined;
    const match = matcher.match({
      name: k.product.name,
      brand: k.product.brand ?? (stored?.noBrand ? null : undefined),
      amount: k.product.netQuantity ? Number(k.product.netQuantity.value) : null,
      unit: k.product.netQuantity?.unit ?? null,
      multipack: stored?.multipackCount ?? null,
      variableWeight: stored?.variableWeight ?? false,
    });
    const ids = matcher.proposals(match).map((p) => p.id);
    const foods = await loadEffectiveIngredients(db, ids, principalId);
    if (!answer && match.ingredientId) {
      const food = foods.get(match.ingredientId);
      if (food) {
        const allergens = refused(food);
        answer = { food, reason: "name" };
        if (allergens.length === 0) return proposed(answer, true);
        warning = { allergens, ingredientName: food.canonicalName };
        candidates = [food];
      }
    }
    // The refused food can still be chosen, knowing it; the others that say «senza» what the label has are left out.
    for (const id of ids) {
      const food = foods.get(id);
      if (food && refused(food).length === 0 && !candidates.some((c) => c.id === food.id)) candidates.push(food);
    }
  }
  return {
    ...NOTHING_KNOWN,
    allergenWarning: warning,
    candidates: candidates.slice(0, MAX_CANDIDATES).map((f) => ({ ingredientId: f.id, name: f.canonicalName })),
  };
}

const proposed = ({ food, reason }: { food: Food; reason: Reason }, needsConfirmation: boolean): BarcodeFoodAnswer => ({
  proposal: { ingredientId: food.id, name: food.canonicalName, reason },
  isFood: true,
  needsConfirmation,
  allergenWarning: null,
  candidates: [],
});

// ---------------------------------------------------------------------------
// Remembering a choice

/** The label has something this food does not: the choice is good for once, never kept (§4.1). */
function refuseUndeclared(declared: DeclaredAllergens | null, food: Food): void {
  const allergens = undeclaredByFood(declared, food.allergens);
  if (allergens.length === 0) return;
  const message = `L'etichetta di questo prodotto dichiara allergeni che «${food.canonicalName}» non ha: puoi usarlo questa volta, ma la scelta non si ricorda.`;
  throw new AppError(422, "VALIDATION_FAILED", message, { fieldErrors: { ingredientId: ["Allergeni diversi da quelli dell'etichetta"] } });
}

export interface BarcodeChoice {
  /** Undefined: «Non è un alimento». */
  ingredientId?: string;
  name?: string | null;
  brand?: string | null;
  quantity?: Quantity | null;
}

/** The person's row for a code, as they want it: the same request twice leaves the same row. */
export async function rememberFood(
  deps: { db: Database; off: OpenFoodFacts },
  principalId: string,
  code: ValidCode,
  retailerId: string | null,
  choice: BarcodeChoice,
): Promise<BarcodeFood> {
  const declared = code.kind === "gtin" ? declaredOf(await deps.off.cached(code.gtin)) : null;
  return inTransaction(deps.db, async (tx) => {
    let food: Food | null = null;
    if (choice.ingredientId) {
      food = (await holdEffectiveIngredients(tx, [choice.ingredientId], principalId)).get(choice.ingredientId) ?? null;
      if (!food) throw notFound();
      refuseUndeclared(declared, food);
    }
    const set = {
      ingredientId: food?.id ?? null,
      isFood: food !== null,
      ...(choice.name !== undefined ? { name: choice.name } : {}),
      ...(choice.brand !== undefined ? { brand: choice.brand } : {}),
      ...(choice.quantity !== undefined ? { quantity: choice.quantity?.value ?? null, unit: choice.quantity?.unit ?? null } : {}),
    };
    const [row] = await tx
      .insert(s.barcodeFoods)
      .values({ scope: "private", ownerPrincipalId: principalId, gtin: code.gtin, retailerId, ...set })
      .onConflictDoUpdate({ target: [s.barcodeFoods.ownerPrincipalId, s.barcodeFoods.gtin, s.barcodeFoods.retailerId], set: { ...set, updatedAt: sql`now()` } })
      .returning();
    return {
      code: row!.gtin,
      isFood: row!.isFood,
      ingredient: food ? { ingredientId: food.id, name: food.canonicalName } : null,
      name: row!.name,
      brand: row!.brand,
      quantity: quantityOf(row!.quantity, row!.unit),
      updatedAt: row!.updatedAt.toISOString(),
    };
  });
}

/** What a person said of their codes, for «Scarica i tuoi dati». */
export async function exportBarcodeFoods(db: Database, principalId: string) {
  return db
    .select({
      code: s.barcodeFoods.gtin,
      retailerName: s.retailers.name,
      isFood: s.barcodeFoods.isFood,
      ingredientId: s.barcodeFoods.ingredientId,
      name: s.barcodeFoods.name,
      brand: s.barcodeFoods.brand,
      quantity: s.barcodeFoods.quantity,
      unit: s.barcodeFoods.unit,
      createdAt: s.barcodeFoods.createdAt,
      updatedAt: s.barcodeFoods.updatedAt,
    })
    .from(s.barcodeFoods)
    .leftJoin(s.retailers, eq(s.retailers.id, s.barcodeFoods.retailerId))
    .where(eq(s.barcodeFoods.ownerPrincipalId, principalId))
    .orderBy(asc(s.barcodeFoods.createdAt), asc(s.barcodeFoods.id));
}

// ---------------------------------------------------------------------------
// The operator's queue

const MAX_PROPOSALS = 50;

/**
 * Codes that two people or more link to the same food, and that are not public yet (§4). Counts
 * only: never who, nor the names they typed. A shop's own codes stay out.
 */
export async function loadBarcodeProposals(db: Db, gtin?: string): Promise<BarcodeProposals["items"]> {
  const chosen = and(isNotNull(s.barcodeFoods.ownerPrincipalId), isNull(s.barcodeFoods.retailerId), eq(s.barcodeFoods.isFood, true), gtin ? eq(s.barcodeFoods.gtin, gtin) : undefined);
  const shared = db.select({ gtin: s.barcodeFoods.gtin }).from(s.barcodeFoods).where(chosen).groupBy(s.barcodeFoods.gtin).having(sql`count(*) >= 2`);
  const rows = await db
    .select({ gtin: s.barcodeFoods.gtin, owner: s.barcodeFoods.ownerPrincipalId, ingredientId: s.barcodeFoods.ingredientId, updatedAt: s.barcodeFoods.updatedAt })
    .from(s.barcodeFoods)
    .where(and(inArray(s.barcodeFoods.gtin, shared), isNull(s.barcodeFoods.retailerId), eq(s.barcodeFoods.isFood, true)));
  // Public foods only: somebody's own food can't become everybody's.
  const foods = await loadEffectiveIngredients(db, rows.flatMap((r) => r.ingredientId ?? []), null);
  const groups = new Map<string, { code: string; food: Food; people: number; latestAt: Date; isPublic: boolean }>();
  for (const r of rows) {
    const food = foods.get(r.ingredientId!);
    if (!food) continue;
    const key = `${r.gtin} ${food.id}`;
    const g = groups.get(key) ?? { code: r.gtin, food, people: 0, latestAt: r.updatedAt, isPublic: false };
    groups.set(key, g);
    // One row for each person and code, so rows are people.
    if (r.owner === null) g.isPublic = true;
    else {
      g.people++;
      if (r.updatedAt > g.latestAt) g.latestAt = r.updatedAt;
    }
  }
  return [...groups.values()]
    .filter((g) => g.people >= 2 && !g.isPublic)
    .sort((a, b) => b.people - a.people || b.latestAt.getTime() - a.latestAt.getTime() || a.code.localeCompare(b.code))
    .map((g) => ({ code: g.code, ingredient: { ingredientId: g.food.id, name: g.food.canonicalName }, userCount: g.people, latestAt: g.latestAt.toISOString() }));
}

export async function listBarcodeProposals(db: Database): Promise<BarcodeProposals> {
  const all = await loadBarcodeProposals(db);
  return { items: all.slice(0, MAX_PROPOSALS), total: all.length };
}

/** The operator reviewed it: from now on everybody gets this food as a proposal, never as a choice made. */
export async function approveBarcodeProposal(deps: { db: Database; off: OpenFoodFacts }, operatorId: string, code: ValidCode, ingredientId: string) {
  const declared = declaredOf(await deps.off.cached(code.gtin));
  return inTransaction(deps.db, async (tx) => {
    // One approval at a time, and no merge of the food meanwhile.
    await lockVocabulary(tx);
    const food = (await loadEffectiveIngredients(tx, [ingredientId], null)).get(ingredientId);
    if (!food) throw notFound();
    const done = { code: code.gtin, ingredient: { ingredientId: food.id, name: food.canonicalName } };
    const [before] = await tx.select().from(s.barcodeFoods).where(rowOf(null, code, null));
    const proposal = (await loadBarcodeProposals(tx, code.gtin)).find((p) => p.ingredient.ingredientId === food.id);
    if (!proposal) {
      // Approved a moment ago (a second tap): the same answer.
      const now = before?.ingredientId ? (await loadEffectiveIngredients(tx, [before.ingredientId], null)).get(before.ingredientId) : undefined;
      if (now?.id === food.id) return done;
      throw notFound();
    }
    refuseUndeclared(declared, food);
    const set = { ingredientId: food.id, isFood: true };
    const [row] = await tx
      .insert(s.barcodeFoods)
      .values({ scope: "public", ownerPrincipalId: null, gtin: code.gtin, retailerId: null, ...set })
      .onConflictDoUpdate({ target: [s.barcodeFoods.ownerPrincipalId, s.barcodeFoods.gtin, s.barcodeFoods.retailerId], set: { ...set, updatedAt: sql`now()` } })
      .returning({ id: s.barcodeFoods.id });
    await tx.insert(s.auditEvents).values({
      actorPrincipalId: operatorId,
      action: "catalog.barcode.approve",
      resourceType: "barcode_foods",
      resourceId: row!.id,
      diff: { before: before ? { ingredientId: before.ingredientId, isFood: before.isFood } : null, after: { gtin: code.gtin, ingredientId: food.id, ingredientName: food.canonicalName, userCount: proposal.userCount } },
    });
    return done;
  });
}
