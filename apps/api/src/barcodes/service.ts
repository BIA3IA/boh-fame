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
export type ValidCode = Extract<ParsedCode, { ok: true }>;
type ProductRow = typeof s.products.$inferSelect;
type BarcodeFoodRow = typeof s.barcodeFoods.$inferSelect;
type Food = EffectiveIngredient;
type Reason = NonNullable<BarcodeFoodAnswer["proposal"]>["reason"];
type Warning = NonNullable<BarcodeFoodAnswer["allergenWarning"]>;

const MAX_CANDIDATES = 3;
/** Owns nothing: only the public foods are visible. */
const NOBODY = "00000000-0000-0000-0000-000000000000";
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

/** Also from a page without a name, when it says something. */
const declaredOf = (off: OffRow | null): DeclaredAllergens | null =>
  off && (off.outcome === "found" || off.allergens.length > 0 || off.traces.length > 0) ? offAllergens(off.allergens, off.traces) : null;

/** The rows of one owner (null: public) for a code. A shop's own code only counts inside its chain. */
function rowOf(owner: string | null, code: ValidCode, retailerId: string | null): SQL {
  return and(
    owner ? eq(s.barcodeFoods.ownerPrincipalId, owner) : isNull(s.barcodeFoods.ownerPrincipalId),
    eq(s.barcodeFoods.gtin, code.gtin),
    code.kind === "store_internal" ? (retailerId ? eq(s.barcodeFoods.retailerId, retailerId) : sql`false`) : isNull(s.barcodeFoods.retailerId),
  )!;
}

/** What the person said this code is, if they did. */
export async function ownFoodOf(db: Db, principalId: string, code: ValidCode, retailerId: string | null): Promise<Pick<BarcodeFoodRow, "ingredientId" | "name"> | undefined> {
  const [row] = await db.select().from(s.barcodeFoods).where(rowOf(principalId, code, retailerId));
  return row;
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
          .leftJoin(s.stores, eq(s.stores.id, s.salesContexts.storeId))
          .where(
            and(
              // Its stores, and the chain's own list.
              or(and(eq(s.stores.retailerId, context.retailer.id), contextVisible(config, principalId)), eq(s.salesContexts.retailerId, context.retailer.id)),
              observationVisible(principalId),
            ),
          ),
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

type Linked = { food: Food; reason: Reason } | { conflict: Food[] };

/**
 * The food a code already has, before reading any name. The first step that says something decides:
 * several foods there are a conflict, which nothing weaker may settle.
 */
async function linkedFood(
  db: Db,
  principalId: string,
  code: ValidCode,
  rows: { shared: BarcodeFoodRow | undefined; products: ProductRow[]; off: OffRow | null; onlyOff?: boolean },
): Promise<{ linked: Linked | null; refused: boolean }> {
  const only = async (ids: string[], reason: Reason): Promise<Linked | null> => {
    const foods = await loadEffectiveIngredients(db, ids, principalId);
    const all = [...new Map([...foods.values()].map((f) => [f.id, f])).values()];
    if (all.length === 0) return null;
    return all.length === 1 ? { food: all[0]!, reason } : { conflict: all.sort((a, b) => a.canonicalName.localeCompare(b.canonicalName)) };
  };
  const answer = (linked: Linked | null) => ({ linked, refused: false });
  if (rows.shared?.ingredientId) {
    const found = await only([rows.shared.ingredientId], "reviewed");
    if (found) return answer(found);
  }
  const productIds = rows.products.map((p) => p.id);
  if (productIds.length) {
    const mine = await db
      .select({ id: s.productMatches.ingredientId })
      .from(s.productMatches)
      .where(and(inArray(s.productMatches.productId, productIds), eq(s.productMatches.ownerPrincipalId, principalId), eq(s.productMatches.status, "approved")));
    const found = await only(mine.map((m) => m.id), "your_choice");
    if (found) return answer(found);
  }
  const all = [...(await loadProductLinks(db, productIds)).values()];
  const links = all.filter((l) => l.ingredientId !== null);
  const mapped =
    code.kind === "gtin" && !rows.onlyOff
      ? await db
          .select({ id: s.providerProductMappings.ingredientId })
          .from(s.providerProductMappings)
          .where(and(inArray(s.providerProductMappings.gtin, gtinForms(code.gtin)), eq(s.providerProductMappings.status, "approved")))
      : [];
  const reviewed = await only([...mapped.map((m) => m.id), ...links.filter((l) => l.mark?.by !== "auto").map((l) => l.ingredientId!)], "reviewed");
  if (reviewed) return answer(reviewed);
  // An operator said «Nessuno di questi» for this product: no guess may bring them back.
  if (all.some((l) => l.mark?.by === "person" && l.mark.outcome === "none")) return { linked: null, refused: true };
  if (rows.off?.categories.length) {
    const categories = await db.select().from(s.offCategoryIngredients).where(inArray(s.offCategoryIngredients.category, rows.off.categories));
    // One that is none of our foods (filled chocolate, cooked rice) stops the wider ones: their tags include every ancestor.
    const stopped = categories.some((c) => c.ingredientId === null);
    // Theirs go from the widest to the most precise.
    const best = stopped ? null : rows.off.categories.flatMap((c) => categories.find((x) => x.category === c)?.ingredientId ?? []).at(-1);
    const found = best ? await only([best], "category") : null;
    if (found) return answer(found);
  }
  return answer(await only(links.filter((l) => l.mark?.by === "auto").map((l) => l.ingredientId!), "name"));
}

export async function lookupBarcode(
  deps: { db: Database; config: Config; off: OpenFoodFacts; now: Date },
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
  const observations = context ? await latestObservations(db, context.ctx.id, products.map((p) => p.id), principalId, { at: deps.now }) : new Map();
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
  let declaredAllergens: DeclaredAllergens | null = null;
  let unavailable = false;
  if (code.kind === "gtin") {
    let known: { on: boolean; row: OffRow | null };
    if (product) known = await off.cached(code.gtin);
    else {
      const answer = await off.lookup(code.gtin);
      known = { on: answer.state !== "off", row: answer.row };
      unavailable = answer.state === "unavailable";
    }
    // The allergens count even with the source off, or without a name; the rest only when it is on.
    declaredAllergens = declaredOf(known.row);
    if (known.on && known.row?.outcome === "found") copy = known.row;
  }
  const attribution = copy || declaredAllergens ? openFoodFactsAttribution(code.gtin) : null;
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
  const packageKnown = product?.netQuantity ?? quantityOf(copy?.netQuantity ?? null, copy?.netUnit ?? null);

  return {
    code: code.gtin,
    kind: code.kind,
    outcome: product ? "found" : unavailable ? "source_unavailable" : "not_found",
    product: product ? { ...product, declaredAllergens, allergensAttribution: declaredAllergens ? attribution : null } : null,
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
    /** The trial by hand: what the price lists already know of this code doesn't count. */
    onlyOff?: boolean;
  },
): Promise<BarcodeFoodAnswer> {
  if (k.own && !k.own.isFood) return { ...NOTHING_KNOWN, isFood: false, needsConfirmation: false };
  const mine = k.own?.ingredientId ? (await loadEffectiveIngredients(db, [k.own.ingredientId], principalId)).get(k.own.ingredientId) : undefined;
  if (!mine && k.shared && !k.shared.isFood) return { ...NOTHING_KNOWN, isFood: false };

  const declared = k.declaredAllergens;
  const attribution = openFoodFactsAttribution(code.gtin);
  const warn = (allergens: Allergen[], ingredientName: string | null): Warning => ({
    allergens,
    mayContain: declared?.mayContain ?? [],
    incomplete: declared?.incomplete ?? false,
    ingredientName,
    attribution,
  });
  /** What the label has and this food does not. */
  const against = (food: Food): Warning | null => {
    const allergens = undeclaredByFood(declared, food.allergens);
    return allergens.length ? warn(allergens, food.canonicalName) : null;
  };
  // Without a product the label shows nowhere else: the warning says what is on it.
  const label = k.product ? [] : (declared?.contains ?? []);
  const aboutProduct = (allergens: Allergen[]) => (allergens.length || declared?.incomplete || (!k.product && declared?.mayContain.length) ? warn(allergens, null) : null);
  /** Never as sure when the label can't be read to the end, or this food can't be compared with it. */
  const propose = ({ food, reason }: { food: Food; reason: Reason }): BarcodeFoodAnswer => {
    const allergenWarning = aboutProduct(food.allergens === null ? label : []);
    return {
      proposal: { ingredientId: food.id, name: food.canonicalName, reason },
      isFood: true,
      needsConfirmation: !mine || !!allergenWarning?.allergens.length || !!allergenWarning?.incomplete,
      allergenWarning,
      candidates: [],
    };
  };

  const { linked, refused } = mine ? { linked: { food: mine, reason: "your_choice" as const }, refused: false } : await linkedFood(db, principalId, code, k);
  let warning: Warning | null = null;
  const candidates: Food[] = [];
  /** The foods that say «senza» what the label has are left out, but never in silence. */
  const offer = (food: Food) => {
    const contrast = against(food);
    warning ??= contrast;
    if (!contrast && !candidates.some((c) => c.id === food.id)) candidates.push(food);
  };
  /** The one food it surely is: proposed, or first among the candidates, since it can still be used once. */
  const sure = (answer: { food: Food; reason: Reason }): BarcodeFoodAnswer | null => {
    warning = against(answer.food);
    if (!warning) return propose(answer);
    candidates.push(answer.food);
    return null;
  };
  if (linked && "food" in linked) {
    const answer = sure(linked);
    if (answer) return answer;
  } else if (linked) linked.conflict.forEach(offer);

  if (k.product && !refused) {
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
    const named = match.ingredientId ? foods.get(match.ingredientId) : undefined;
    if (!linked && named) {
      const answer = sure({ food: named, reason: "name" });
      if (answer) return answer;
    }
    for (const id of ids) {
      const food = foods.get(id);
      if (food && !candidates.some((c) => c.id === food.id)) offer(food);
    }
  }
  return {
    ...NOTHING_KNOWN,
    allergenWarning: warning ?? aboutProduct(label),
    candidates: candidates.slice(0, MAX_CANDIDATES).map((f) => ({ ingredientId: f.id, name: f.canonicalName })),
  };
}

/** What a person new to this product would be proposed with only this answer of Open Food Facts: for the trial by hand. */
export async function foodFromOff(db: Db, code: ValidCode, off: OffRow): Promise<BarcodeFoodAnswer> {
  const found = off.outcome === "found";
  const product = found ? { name: off.name!, brand: off.brand, netQuantity: quantityOf(off.netQuantity, off.netUnit), productId: null } : null;
  return foodAnswer(db, NOBODY, code, { own: undefined, shared: undefined, products: [], off: found ? off : null, best: undefined, product, declaredAllergens: declaredOf(off), onlyOff: true });
}

/** What a code's label is known to declare, for what is kept with the code (§4.1). Null: nobody said. */
export async function labelAllergens(db: Db, code: ValidCode): Promise<DeclaredAllergens | null> {
  if (code.kind !== "gtin") return null;
  const [row] = await db.select().from(s.offProducts).where(eq(s.offProducts.gtin, code.gtin));
  return declaredOf(row ?? null);
}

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
  const declared = code.kind === "gtin" ? declaredOf((await deps.off.cached(code.gtin)).row) : null;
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
    .select({ gtin: s.barcodeFoods.gtin, owner: s.barcodeFoods.ownerPrincipalId, ingredientId: s.barcodeFoods.ingredientId, isFood: s.barcodeFoods.isFood, updatedAt: s.barcodeFoods.updatedAt })
    .from(s.barcodeFoods)
    .where(and(inArray(s.barcodeFoods.gtin, shared), isNull(s.barcodeFoods.retailerId)));
  // Public foods only: somebody's own food can't become everybody's, nor is it named here.
  const foods = await loadEffectiveIngredients(db, rows.flatMap((r) => r.ingredientId ?? []), null);
  type Group = { food: Food | null; isFood: boolean; people: number; latestAt: Date };
  const codes = new Map<string, { current: BarcodeProposals["items"][number]["current"]; groups: Map<string, Group> }>();
  const named = (food: Food | null) => (food ? { ingredientId: food.id, name: food.canonicalName } : null);
  for (const r of rows) {
    const food = (r.ingredientId && foods.get(r.ingredientId)) || null;
    const of = codes.get(r.gtin) ?? { current: null, groups: new Map<string, Group>() };
    codes.set(r.gtin, of);
    if (r.owner === null) {
      of.current = { isFood: r.isFood, ingredient: named(food) };
      continue;
    }
    // One row for each person and code, so rows are people.
    const key = food?.id ?? String(r.isFood);
    const g = of.groups.get(key) ?? { food, isFood: r.isFood, people: 0, latestAt: r.updatedAt };
    of.groups.set(key, g);
    g.people++;
    if (r.updatedAt > g.latestAt) g.latestAt = r.updatedAt;
  }
  return [...codes]
    .flatMap(([code, { current, groups }]) => {
      const all = [...groups.values()].sort((a, b) => b.people - a.people || (a.food?.canonicalName ?? "").localeCompare(b.food?.canonicalName ?? ""));
      return all
        .filter((g) => g.food && g.people >= 2 && g.food.id !== current?.ingredient?.ingredientId)
        .map((g) => ({
          code,
          ingredient: named(g.food)!,
          userCount: g.people,
          latestAt: g.latestAt.toISOString(),
          current,
          others: all.filter((o) => o !== g).map((o) => ({ isFood: o.isFood, ingredient: named(o.food), userCount: o.people })),
        }));
    })
    .sort((a, b) => b.userCount - a.userCount || b.latestAt.localeCompare(a.latestAt) || a.code.localeCompare(b.code));
}

export async function listBarcodeProposals(db: Database): Promise<BarcodeProposals> {
  const all = await loadBarcodeProposals(db);
  return { items: all.slice(0, MAX_PROPOSALS), total: all.length };
}

/** The operator reviewed it: from now on everybody gets this food as a proposal, never as a choice made. */
export async function approveBarcodeProposal(deps: { db: Database; off: OpenFoodFacts }, operatorId: string, code: ValidCode, ingredientId: string) {
  const declared = declaredOf((await deps.off.cached(code.gtin)).row);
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
