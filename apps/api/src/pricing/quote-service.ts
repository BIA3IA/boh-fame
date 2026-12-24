import { createHash } from "node:crypto";
import { attributionFor, ShelfLife, type Budget, type PriceAttribution, type Quantity, type Quote, type SufficiencyConfirmation, type Unit } from "@boh/contracts";
import { effectiveIngredients, ingredientOrMergedInto, ingredientUsableBy, loadBoughtAs, loadEffectiveIngredients, loadPublicIngredientsByKey, loadSubstitutes, recipeReadableBy, schema as s, type Database, type Tx } from "@boh/db";
import {
  commitPantry,
  computeQuote,
  dimensionOf,
  doubtOldFood,
  ENGINE_VERSION,
  isPastUsualLife,
  parseDecimalString,
  scaleFactor,
  toDecimalString,
  zonedDate,
  type EngineConversion,
  type EngineInput,
  type EngineLine,
  type EngineLot,
  type EngineObservation,
  type EngineProduct,
  type EngineRecipe,
  type EngineResult,
  type Reservation,
  shoppingTime,
} from "@boh/domain";
import { and, asc, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import type { z } from "zod";
import type { QuoteRecipeInput as QuoteRecipeInputSchema } from "@boh/contracts";
import type { Config } from "../config.ts";
import { AppError, notFound, versionConflict } from "../http/errors.ts";
import { pantryVisible } from "../houses/access.ts";
import { hasCard } from "./loyalty.ts";
import { loadPreferences } from "./preferences.ts";
import { dec, isOfferOnly, latestObservations, loadVisibleContext, matchVisible, neverStocked, productVisible, providerReadable, type ContextRow } from "./visibility.ts";

type Db = Database | Tx;
type RecipeInput = z.output<typeof QuoteRecipeInputSchema>;

/** Canonical JSON (sorted keys) so equal inputs hash equally. */
export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value as Record<string, unknown>)
      .filter((k) => (value as Record<string, unknown>)[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableStringify((value as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

export const unprocessable = (message: string, field: string) => new AppError(422, "VALIDATION_FAILED", message, { fieldErrors: { [field]: [message] } });

/**
 * Readable by id = public and ready, owned by the caller (spec §13.3 step 1), or shared with a
 * house the caller is in (condivisione.md §4): its cost, its list and «Ho cucinato» work like the
 * page. Listing and proposing recipes never use this (`recipeVisibleTo`).
 */
export const recipeVisible = recipeReadableBy;

/**
 * All ingredient lines of several revisions in one query (spec §13.6: no query per row). A line
 * reads its ingredient as `principalId` sees it: a merged one as its target, someone else's
 * private one as no ingredient (alimenti.md §3.4, §3.6), so it stays out of costs and lists.
 */
export async function loadEngineLines(db: Db, versionIds: string[], principalId: string | null): Promise<Map<string, EngineLine[]>> {
  const out = new Map<string, EngineLine[]>();
  for (const id of versionIds) out.set(id, []);
  if (versionIds.length === 0) return out;
  const eff = effectiveIngredients(principalId);
  // Personal corrections on someone else's public recipe count only for who saved them (alimenti.md §3.4).
  const rows = principalId
    ? await db
        .select({ line: s.recipeIngredients, ingredientId: eff.id, name: eff.canonicalName, dimension: eff.baseDimension })
        .from(s.recipeIngredients)
        .leftJoin(
          s.recipeIngredientCorrections,
          and(
            eq(s.recipeIngredientCorrections.recipeIngredientId, s.recipeIngredients.id),
            eq(s.recipeIngredientCorrections.principalId, principalId),
          ),
        )
        .leftJoin(eff, eq(eff.sourceId, sql`coalesce(${s.recipeIngredientCorrections.ingredientId}, ${s.recipeIngredients.ingredientId})`))
        .where(inArray(s.recipeIngredients.recipeVersionId, versionIds))
        .orderBy(asc(s.recipeIngredients.recipeVersionId), asc(s.recipeIngredients.position))
    : await db
        .select({ line: s.recipeIngredients, ingredientId: eff.id, name: eff.canonicalName, dimension: eff.baseDimension })
        .from(s.recipeIngredients)
        .leftJoin(eff, eq(eff.sourceId, s.recipeIngredients.ingredientId))
        .where(inArray(s.recipeIngredients.recipeVersionId, versionIds))
        .orderBy(asc(s.recipeIngredients.recipeVersionId), asc(s.recipeIngredients.position));
  const foods = rows.flatMap((r) => (r.ingredientId ? [r.ingredientId] : []));
  const accepted = await loadAcceptedChildren(db, foods, principalId);
  const boughtAs = await loadBoughtAs(db, foods);
  const substitutes = await loadSubstitutes(db, foods);
  for (const { line: l, ingredientId, name, dimension } of rows) {
    const children = ingredientId ? accepted.get(ingredientId) : undefined;
    out.get(l.recipeVersionId)!.push({
      lineId: l.id,
      position: l.position,
      name: l.name,
      ingredientId,
      ingredientName: name,
      ...(children ? { acceptedIngredientIds: [ingredientId!, ...children] } : {}),
      ...(ingredientId && boughtAs.has(ingredientId) ? { boughtAs: boughtAs.get(ingredientId)! } : {}),
      ...(ingredientId && substitutes.has(ingredientId) ? { substitutes: substitutes.get(ingredientId)! } : {}),
      baseDimension: dimension,
      quantityKind: l.quantityKind,
      quantityMin: dec(l.quantityMin),
      quantityMax: dec(l.quantityMax),
      unit: l.unit,
      unitText: l.unitText,
      scaling: l.scaling,
      optional: l.optional,
      alternativeGroup: l.alternativeGroup,
    });
  }
  return out;
}

/**
 * A line on a parent accepts its accepted children (alimenti.md §3.2): «200 ml di latte» is covered
 * by whole or semi-skimmed milk, in the pantry and on the shelf. One level, as the seed writes the
 * families; only the children `principalId` may use. Parent id → its accepted children, sorted.
 */
export async function loadAcceptedChildren(db: Db, ingredientIds: string[], principalId: string | null): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  const parents = [...new Set(ingredientIds)];
  if (parents.length === 0) return out;
  const rows = await db
    .select({ parentId: s.ingredients.parentId, id: s.ingredients.id })
    .from(s.ingredients)
    .where(and(inArray(s.ingredients.parentId, parents), eq(s.ingredients.acceptedByParent, true), ingredientUsableBy(principalId)))
    .orderBy(asc(s.ingredients.id));
  for (const r of rows) out.set(r.parentId!, [...(out.get(r.parentId!) ?? []), r.id]);
  return out;
}

export interface LoadedRecipe {
  recipeId: string;
  title: string;
  yieldKind: "servings" | "pieces" | "weight" | "unknown";
  yieldRaw: string | null;
  engine: EngineRecipe;
  targetYield: RecipeInput["targetYield"];
  input: RecipeInput;
  servings: number | null;
  /** It doesn't say for how many it is: computed as written, whatever people were asked. */
  asWritten: boolean;
}

/**
 * Validate the recipes of a request against their revisions and build their engine form, with one
 * query for the revisions and one for the lines: a list can hold every meal of a few weeks.
 */
async function loadQuoteRecipes(
  db: Db,
  principalId: string | null,
  inputs: readonly RecipeInput[],
  /** Revisions readable all the same: shared in a room (spec §14.6), or already in the list being computed again. */
  allowedVersionIds?: ReadonlySet<string>,
): Promise<LoadedRecipe[]> {
  const ids = [...new Set(inputs.map((i) => i.recipeVersionId))];
  if (ids.length === 0) return [];
  const allowed = ids.filter((id) => allowedVersionIds?.has(id));
  const rows = await db
    .select({
      versionId: s.recipeVersions.id,
      recipeId: s.recipes.id,
      title: s.recipeVersions.title,
      yieldKind: s.recipeVersions.yieldKind,
      yieldValue: s.recipeVersions.yieldValue,
      yieldRaw: s.recipeVersions.yieldRaw,
    })
    .from(s.recipeVersions)
    .innerJoin(s.recipes, eq(s.recipes.id, s.recipeVersions.recipeId))
    .where(and(inArray(s.recipeVersions.id, ids), allowed.length ? or(inArray(s.recipeVersions.id, allowed), recipeVisible(principalId)) : recipeVisible(principalId)));
  const versions = new Map(rows.map((r) => [r.versionId, r]));
  if (ids.some((id) => !versions.has(id))) throw notFound();
  const linesOf = await loadEngineLines(db, ids, principalId);
  return inputs.map((input, index) => quoteRecipe(versions.get(input.recipeVersionId)!, linesOf.get(input.recipeVersionId)!, input, index));
}

function quoteRecipe(
  v: { recipeId: string; title: string; yieldKind: LoadedRecipe["yieldKind"]; yieldValue: string | null; yieldRaw: string | null },
  lines: EngineLine[],
  asked: RecipeInput,
  index: number,
): LoadedRecipe {
  const original = { raw: v.yieldRaw, kind: v.yieldKind, value: dec(v.yieldValue) };
  // A recipe nobody knows for how many is computed as written, and the answer says so (no target):
  // lists, rooms and open pages can still ask for people of one that was thought to be in people.
  // Amounts picked for those people go with them.
  const input = original.kind === "unknown" && asked.targetYield ? { ...asked, targetYield: null, quantityOverrides: [] } : asked;
  let scale = "1";
  if (input.targetYield) {
    const k = scaleFactor(original, input.targetYield);
    if (!k) throw unprocessable("Questa ricetta non si può ridimensionare in questo modo.", `recipes.${index}.targetYield`);
    scale = toDecimalString(k);
  }

  const lineIds = new Set(lines.map((l) => l.lineId));
  for (const [field, ids] of [
    ["selectedAlternativeIds", input.selectedAlternativeIds],
    ["selectedOptionalIngredientIds", input.selectedOptionalIngredientIds],
    ["quantityOverrides", input.quantityOverrides.map((o) => o.lineId)],
  ] as const) {
    if (ids.some((id) => !lineIds.has(id))) throw unprocessable("Una scelta non appartiene a questa ricetta.", `recipes.${index}.${field}`);
  }
  const servingsTarget = input.targetYield?.kind === "servings" ? input.targetYield.value : original.kind === "servings" ? original.value : null;
  const servings = servingsTarget && /^\d+$/.test(servingsTarget) ? Number(servingsTarget) : null;
  return {
    recipeId: v.recipeId,
    title: v.title,
    yieldKind: v.yieldKind,
    yieldRaw: v.yieldRaw,
    targetYield: input.targetYield,
    input,
    servings,
    asWritten: original.kind === "unknown",
    engine: {
      recipeVersionId: input.recipeVersionId,
      scale,
      lines,
      selectedAlternativeIds: input.selectedAlternativeIds,
      selectedOptionalIds: input.selectedOptionalIngredientIds,
      quantityOverrides: Object.fromEntries(input.quantityOverrides.map((o) => [o.lineId, o.value])),
    },
  };
}

export interface PantryRef {
  id: string;
  name: string;
  version: number;
}

/**
 * A pantry the caller can see (their own or one of a house they are in) and
 * its lots; 404 for a foreign or missing id (AC-49, docs/algoritmi/condivisione.md §8.4).
 */
export async function loadPantryLots(
  db: Db,
  principalId: string,
  pantryId: string,
  expectedVersion: number | null = null,
  now: Date = new Date(),
): Promise<{ pantry: PantryRef; lots: EngineLot[]; pastLotIds: Set<string> }> {
  const [p] = await db
    .select()
    .from(s.pantries)
    .where(and(eq(s.pantries.id, pantryId), pantryVisible(principalId)));
  if (!p) throw notFound();
  if (expectedVersion !== null && expectedVersion !== p.version) throw versionConflict(p.version);
  const rows = await db.select().from(s.pantryLots).where(eq(s.pantryLots.pantryId, p.id)).orderBy(asc(s.pantryLots.id));
  // Lots count as the ingredient they read as; one of another member's private ingredients is
  // ignored (alimenti.md §3.4, §3.6).
  const eff = await loadEffectiveIngredients(db, rows.map((l) => l.ingredientId), principalId);
  const today = zonedDate(now);
  const past = rows.filter((l) => {
    const food = eff.get(l.ingredientId);
    const shelfLife = ShelfLife.safeParse(food?.shelfLife);
    return !!food && shelfLife.success && isPastUsualLife({ ...l, touchedOn: zonedDate(l.updatedAt) }, { shelfLife: shelfLife.data, department: food.department }, today);
  });
  return {
    pantry: { id: p.id, name: p.name, version: p.version },
    pastLotIds: new Set(past.map((l) => l.id)),
    lots: rows.filter((l) => eff.has(l.ingredientId)).map((l) => ({
      lotId: l.id,
      ingredientId: eff.get(l.ingredientId)!.id,
      state: l.quantityState,
      quantity: l.quantity !== null && l.unit ? { value: dec(l.quantity), unit: l.unit } : null,
      expiresOn: l.expiresOn,
      createdAt: l.createdAt.toISOString(),
    })),
  };
}

/**
 * Products and latest visible prices for some ingredients in one context. `ingredientIds` are
 * the ingredients lines read as: a match left on an ingredient merged into one of them counts
 * for it (alimenti.md §3.6). `shared`: for a room, where not everybody has an account (`visibility.ts`).
 */
export async function loadMarket(db: Db, config: Config, ctx: ContextRow, principalId: string | null, ingredientIds: string[], shared = false) {
  if (ingredientIds.length === 0) return { products: [] as EngineProduct[], observations: [] as EngineObservation[], notStocked: [] as string[], attributions: new Map<string, PriceAttribution>() };
  const demoContext = ctx.ctx.dataMode === "demo";
  const rows = await db
    .select({ product: s.products, ingredientId: s.productMatches.ingredientId })
    .from(s.productMatches)
    .innerJoin(s.products, eq(s.products.id, s.productMatches.productId))
    .where(
      and(
        ingredientOrMergedInto(s.productMatches.ingredientId, ingredientIds),
        eq(s.productMatches.status, "approved"),
        matchVisible(principalId),
        productVisible(principalId, demoContext, shared),
      ),
    )
    .orderBy(asc(s.products.id));
  const wanted = new Set(ingredientIds);
  const effective = await loadEffectiveIngredients(db, rows.map((r) => r.ingredientId), principalId);
  const byId = new Map<string, EngineProduct>();
  for (const { product: p, ingredientId: stored } of rows) {
    const ingredientId = effective.get(stored)?.id;
    if (!ingredientId || !wanted.has(ingredientId)) continue;
    const existing = byId.get(p.id);
    if (existing) {
      if (!existing.ingredientIds.includes(ingredientId)) existing.ingredientIds.push(ingredientId);
      continue;
    }
    byId.set(p.id, {
      productId: p.id,
      name: p.name,
      brand: p.brand,
      packageLabel: p.packageLabel,
      ingredientIds: [ingredientId],
      usable: { value: dec(p.usableQuantity), unit: p.usableUnit },
      variableWeight: p.variableWeight,
      increment: p.incrementQuantity ? { value: dec(p.incrementQuantity), unit: p.usableUnit } : null,
    });
  }
  const products = [...byId.values()];
  for (const p of products) p.ingredientIds.sort();

  const providers = await db
    .select({ id: s.priceProviders.id, key: s.priceProviders.key, policy: s.priceProviders.policy, isDemo: s.priceProviders.isDemo, status: s.priceProviders.status })
    .from(s.priceProviders);
  const maxAge = new Map(providers.map((p) => [p.id, (p.policy as { freshnessMaxAgeHours?: number }).freshnessMaxAgeHours ?? config.PRICE_MAX_AGE_HOURS]));
  // A source whose prices nobody can tie to the caller's store: an estimate, never a proof (spesa.md §4).
  const indicativeProviders = new Set(providers.filter((p) => (p.policy as { indicative?: boolean }).indicative === true).map((p) => p.id));
  const demoProviders = new Set(providers.filter((p) => p.isDemo).map((p) => p.id));
  const inactiveProviders = new Set(providers.filter((p) => !providerReadable(p.status)).map((p) => p.id));
  // A store of a source that is not active is never priced (spesa.md §10), even when the caller already holds it.
  if (ctx.ctx.providerId && inactiveProviders.has(ctx.ctx.providerId)) return { products, observations: [] as EngineObservation[], notStocked: [] as string[], attributions: new Map<string, PriceAttribution>() };
  const latest = await latestObservations(db, ctx.ctx.id, products.map((p) => p.productId), principalId, { shared });
  // An offer alone may be over on the day of the shopping, or need a card: behind it stays the last full price.
  const offers = [...latest.values()].filter(isOfferOnly).map((o) => o.productId);
  const full = await latestObservations(db, ctx.ctx.id, offers, principalId, { role: "full", shared });
  const keys = new Map(providers.map((p) => [p.id, p.key]));
  const observations: EngineObservation[] = [];
  const attributions = new Map<string, PriceAttribution>();
  for (const o of [...latest.values(), ...full.values()]) {
    // Demo prices never enter a real quote, not even through a public context (AC-53).
    if (!demoContext && (o.sourceType === "demo" || (o.providerId && demoProviders.has(o.providerId)))) continue;
    // latestObservations reads active sources only; checked again here, where prices enter a quote.
    if (o.providerId && inactiveProviders.has(o.providerId)) continue;
    const credit = o.sourceType === "provider" && o.providerId ? attributionFor(keys.get(o.providerId)) : null;
    if (credit) attributions.set(o.id, credit);
    observations.push({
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
      ...(o.providerId && indicativeProviders.has(o.providerId) ? { indicative: true } : {}),
    });
  }
  observations.sort((a, b) => a.productId.localeCompare(b.productId));
  const priced = new Set(observations.map((o) => o.productId));
  const notStocked = await neverStocked(db, ctx.ctx.id, products.map((p) => p.productId).filter((id) => !priced.has(id)), principalId, shared);
  return { products, observations, notStocked, attributions };
}

/**
 * Conversions of the ingredients lines read as. Those left on a merged ingredient are not read:
 * a merge moves them, and one that stays behind duplicates the target's own and waits for review
 * (alimenti.md §3.6). Only those for any size: a line does not store its size yet, so «uovo
 * grande ≈ 58 g» waits for one (docs/decisions.md, «Catalogo, passo 7»).
 * A child without a density of its own has its parent's («latte intero» weighs as «latte»), and
 * nothing else of the parent's: not its pieces, not its spoons (alimenti.md §5.2).
 */
export async function loadConversions(db: Db, ingredientIds: string[]): Promise<EngineConversion[]> {
  if (ingredientIds.length === 0) return [];
  const parents = new Map(
    (await db.select({ id: s.ingredients.id, parentId: s.ingredients.parentId }).from(s.ingredients).where(and(inArray(s.ingredients.id, ingredientIds), isNotNull(s.ingredients.parentId)))).map((r) => [r.id, r.parentId!]),
  );
  const asked = new Set(ingredientIds);
  const rows = await db
    .select()
    .from(s.unitConversions)
    .where(
      and(
        eq(s.unitConversions.status, "approved"),
        isNull(s.unitConversions.size),
        or(isNull(s.unitConversions.ingredientId), inArray(s.unitConversions.ingredientId, [...new Set([...asked, ...parents.values()])])),
      ),
    )
    .orderBy(asc(s.unitConversions.id));
  const densities = new Map<string, typeof rows>();
  for (const cv of rows) if (cv.ingredientId && isDensity(cv)) densities.set(cv.ingredientId, [...(densities.get(cv.ingredientId) ?? []), cv]);
  const inherited = [...parents].flatMap(([id, parentId]) => (densities.has(id) ? [] : (densities.get(parentId) ?? []).map((cv) => ({ ...cv, ingredientId: id }))));
  return [...rows.filter((cv) => cv.ingredientId === null || asked.has(cv.ingredientId)), ...inherited].map((cv) => ({
    ingredientId: cv.ingredientId,
    fromUnit: cv.fromUnit,
    fromUnitText: cv.fromUnitText,
    toUnit: cv.toUnit,
    factor: dec(cv.factor),
    provenance: cv.provenance,
  }));
}

/** Between a mass and a volume. */
const isDensity = (cv: { fromUnit: Unit | null; toUnit: Unit }) => cv.fromUnit !== null && [dimensionOf(cv.fromUnit), dimensionOf(cv.toUnit)].sort().join() === "mass,volume";

/** Tap water is excluded from food cost, with the assumption written (spec §12.9). */
export async function loadExclusions(db: Db): Promise<EngineInput["excludedIngredients"]> {
  const water = (await loadPublicIngredientsByKey(db, ["acqua"])).get("acqua");
  return water ? [{ ingredientId: water.id, reason: "tap_water" }] : [];
}

/** Every ingredient the lines may use: their own, for a parent its accepted children (§3.2), and what one buys as it or instead of it (§5.4, §5.5). */
export const ingredientIdsOf = (recipes: EngineRecipe[]) => ingredientIdsOfLines(recipes.flatMap((r) => r.lines));

export const ingredientIdsOfLines = (lines: readonly EngineLine[]) =>
  [...new Set(lines.flatMap((l) => (l.ingredientId ? [l.ingredientId, ...(l.acceptedIngredientIds ?? []), ...(l.boughtAs ? [l.boughtAs] : []), ...(l.substitutes ?? []).map((x) => x.ingredientId)] : [])))].sort();

export interface EvaluationRequest {
  recipes: RecipeInput[];
  pantryId: string | null;
  expectedPantryVersion: number | null;
  salesContextId: string | null;
  loyaltyEligibility: boolean;
  /** The day of the shopping, for the offers; missing: today. */
  shoppingDate?: string | null;
  productOverrides: Array<{ requirementId: string; productId: string }>;
  sufficiencyConfirmations: SufficiencyConfirmation[];
  budget: Budget | null;
  people: number | null;
  /** The house a list is of: its choices of products count, not those of who computes it. */
  houseId?: string | null;
  /**
   * Revisions the list being computed already holds: a recipe no longer shared with the house
   * keeps its rows instead of answering 404 (docs/algoritmi/condivisione.md §6.2).
   */
  allowedVersionIds?: ReadonlySet<string> | undefined;
  /**
   * For a shopping list: food with no date and past its usual life is there, but nobody knows
   * whether it is still good. Where it would be enough, it covers nothing until someone says so
   * (frigo.md §8.2).
   */
  doubtOldFood?: boolean;
  /** For a list with a calendar: the meals before it, in order, that take their part of the pantry first (spesa.md §4.4). */
  earlier?: EarlierMeals | undefined;
}

export interface EarlierMeals {
  meals: ReadonlyArray<{ mealId: string; input: RecipeInput }>;
  /** What was bought for the list itself, by the lot it went in: not for them. */
  bought: ReadonlyMap<string, Quantity>;
}

/**
 * A room evaluates as its host, with the availability members explicitly
 * shared instead of any private pantry (spec §14.3, §15.4).
 */
export interface RoomEvaluation {
  allowedVersionIds: ReadonlySet<string>;
  lots: EngineLot[];
}

export interface Evaluation {
  recipes: LoadedRecipe[];
  pantry: PantryRef | null;
  ctx: ContextRow | null;
  engineInput: EngineInput;
  result: EngineResult;
  /** Licence credit per observation id, for prices from a real provider (ODbL). */
  attributions: Map<string, PriceAttribution>;
  /** With `doubtOldFood`: the lots past their usual life. */
  pastLotIds: ReadonlySet<string>;
  /** What the `earlier` meals take, already out of the lots. */
  reserved: readonly Reservation[];
}

/** What an evaluation needs whatever the store: loaded once to compare several (spesa.md A.7). */
export interface LoadedNeeds {
  recipes: LoadedRecipe[];
  pantry: PantryRef | null;
  lots: EngineLot[] | null;
  pastLotIds: ReadonlySet<string>;
  reserved: readonly Reservation[];
  ingredientIds: string[];
  conversions: EngineConversion[];
  excludedIngredients: EngineInput["excludedIngredients"];
}

export async function loadNeeds(db: Db, principalId: string | null, body: EvaluationRequest, now: Date, room?: RoomEvaluation): Promise<LoadedNeeds> {
  const recipes = await loadQuoteRecipes(db, principalId, body.recipes, room?.allowedVersionIds ?? body.allowedVersionIds);
  if (!room && body.pantryId && !principalId) throw notFound();
  const pantryData = room || !principalId ? null : body.pantryId ? await loadPantryLots(db, principalId, body.pantryId, body.expectedPantryVersion, now) : null;
  const ingredientIds = ingredientIdsOf(recipes.map((r) => r.engine));
  const excludedIngredients = await loadExclusions(db);
  const left = pantryData?.lots.length && body.earlier?.meals.length ? await afterMeals(db, principalId, body.earlier, pantryData.lots, body.doubtOldFood ? pantryData.pastLotIds : new Set(), excludedIngredients, now) : null;
  return {
    recipes,
    pantry: pantryData?.pantry ?? null,
    lots: room ? room.lots : (left?.lots ?? pantryData?.lots ?? null),
    reserved: left?.reserved ?? [],
    pastLotIds: (body.doubtOldFood && pantryData?.pastLotIds) || new Set<string>(),
    ingredientIds,
    conversions: await loadConversions(db, ingredientIds),
    excludedIngredients,
  };
}

/**
 * The lots once those meals are cooked. Old food nobody has looked at is not promised to them: they
 * take the good one, and the list asks about the old. Whoever chose them has checked that their recipes can be read.
 */
async function afterMeals(db: Db, principalId: string | null, { meals, bought }: EarlierMeals, lots: EngineLot[], pastLotIds: ReadonlySet<string>, excludedIngredients: EngineInput["excludedIngredients"], now: Date) {
  const inputs = meals.map((m) => m.input);
  const aside = new Map([...bought, ...lots.flatMap((l) => (l.quantity && pastLotIds.has(l.lotId) ? [[l.lotId, l.quantity] as const] : []))]);
  const recipes = await loadQuoteRecipes(db, principalId, inputs, new Set(inputs.map((r) => r.recipeVersionId)));
  const conversions = await loadConversions(db, ingredientIdsOf(recipes.map((r) => r.engine)));
  return commitPantry({ now: now.toISOString(), lots, aside, conversions, excludedIngredients }, recipes.map((r, i) => ({ mealId: meals[i]!.mealId, recipe: r.engine })));
}

/** One engine run of those needs in one store; null: no store, so no products and no costs. */
export async function evaluateAt(db: Db, config: Config, principalId: string | null, body: EvaluationRequest, needs: LoadedNeeds, ctx: ContextRow | null, now: Date, room?: RoomEvaluation): Promise<Evaluation> {
  const { recipes, ingredientIds, pastLotIds } = needs;
  const market = ctx ? await loadMarket(db, config, ctx, principalId, ingredientIds, !!room) : { products: [], observations: [], notStocked: [], attributions: new Map<string, PriceAttribution>() };
  // Not in a room: what one person buys is not what the table buys, and it would tell the others.
  const preferences = ctx && principalId && !room ? await loadPreferences(db, body.houseId ? { houseId: body.houseId } : { principalId }, ctx, ingredientIds, principalId) : {};
  // Today is the same as no day: the same request, the same hash.
  const shoppingAt = shoppingTime(body.shoppingDate, now);
  const written: EngineInput = {
    now: now.toISOString(),
    ...(shoppingAt > now ? { shoppingAt: shoppingAt.toISOString() } : {}),
    recipes: recipes.map((r) => r.engine),
    lots: needs.lots,
    products: market.products,
    observations: market.observations,
    notStocked: market.notStocked,
    conversions: needs.conversions,
    excludedIngredients: needs.excludedIngredients,
    // A table has nobody's card.
    loyaltyEligibility: room ? false : await hasCard(db, principalId, ctx, body.loyaltyEligibility),
    productOverrides: Object.fromEntries(body.productOverrides.map((o) => [o.requirementId, o.productId])),
    ...(Object.keys(preferences).length ? { preferences } : {}),
    confirmations: body.sufficiencyConfirmations,
    budget: ctx ? body.budget : null,
    people: body.people ?? (recipes.length === 1 ? recipes[0]!.servings : null),
    evaluationMode: ctx?.ctx.dataMode ?? "manual",
    recheckMinutes: config.QUOTE_RECHECK_MINUTES,
  };
  const engineInput = doubtOldFood(written, pastLotIds);
  return { recipes, pantry: needs.pantry, ctx, engineInput, result: computeQuote(engineInput), attributions: market.attributions, pastLotIds, reserved: needs.reserved };
}

/**
 * Load everything the engine needs for one set of recipes and run it once
 * (spec §12.2). Without a store there are no products: quantities, pantry and
 * extras are still computed, costs stay unknown. `principalId` is whose
 * private data (recipes, pantry, store, prices) may be read: null for guests.
 */
export async function evaluateRecipes(db: Db, config: Config, principalId: string | null, body: EvaluationRequest, now: Date, room?: RoomEvaluation): Promise<Evaluation> {
  const ctx = body.salesContextId ? await loadVisibleContext(db, config, body.salesContextId, principalId, !!room) : null;
  if (body.salesContextId && !ctx) throw notFound();
  return evaluateAt(db, config, principalId, body, await loadNeeds(db, principalId, body, now, room), ctx, now, room);
}

/** Purchase lines with the licence credit of every price from a real provider (ODbL). */
export function attributedPurchaseLines(ev: Pick<Evaluation, "result" | "attributions">, lines = ev.result.purchaseLines): Quote["purchaseLines"] {
  return lines.map((l) => {
    const credit = ev.attributions.get(l.observationId);
    return credit ? { ...l, attribution: credit } : l;
  });
}

/** Persist an immutable quote snapshot of an evaluation with a store (spec §12.11). */
export async function storeQuote(db: Db, principalId: string, ev: Evaluation, now: Date): Promise<Quote> {
  const ctx = ev.ctx;
  if (!ctx) throw new Error("storeQuote richiede un contesto di vendita");
  const { result, engineInput, recipes, pantry } = ev;
  const requestHash = createHash("sha256")
    .update(stableStringify({ ...engineInput, now: undefined, engineVersion: ENGINE_VERSION }))
    .digest("hex");
  const quoteId = crypto.randomUUID();
  const quote: Quote = {
    quoteId,
    engineVersion: ENGINE_VERSION,
    dataMode: ctx.ctx.dataMode,
    createdAt: now.toISOString(),
    recheckAfter: result.recheckAfter,
    context: {
      salesContextId: ctx.ctx.id,
      storeName: ctx.store?.name ?? ctx.ctx.area,
      city: ctx.store?.city ?? null,
      channel: ctx.ctx.channel,
      fulfillment: ctx.ctx.fulfillment,
      currency: "EUR",
      scope: ctx.ctx.scope,
    },
    recipes: recipes.map((r) => ({
      recipeId: r.recipeId,
      recipeVersionId: r.engine.recipeVersionId,
      title: r.title,
      targetYield: r.targetYield,
      scale: toDecimalString(parseDecimalString(r.engine.scale)),
    })),
    pantry: pantry ? { pantryId: pantry.id, name: pantry.name, version: pantry.version } : null,
    loyaltyEligibility: engineInput.loyaltyEligibility,
    costs: result.costs,
    budget: result.budget,
    extras: result.extras,
    requirements: result.requirements,
    // Source and licence travel with every price from a real provider (ODbL attribution).
    purchaseLines: attributedPurchaseLines(ev),
    possibleLines: attributedPurchaseLines(ev, result.possibleLines),
    excluded: result.excluded,
    unresolvedRequirements: result.unresolvedRequirements,
    assumptions: result.assumptions,
    // R1 never claims current stock: a price does not prove availability (spec §11.3).
    availability: "unknown",
  };
  const write = async (tx: Db) => {
    await tx.insert(s.quotes).values({
      id: quoteId,
      ownerPrincipalId: principalId,
      requestHash,
      engineVersion: ENGINE_VERSION,
      salesContextId: ctx.ctx.id,
      pantryId: pantry?.id ?? null,
      pantryVersion: pantry?.version ?? null,
      dataMode: ctx.ctx.dataMode,
      inputSnapshot: engineInput,
      outputSnapshot: quote,
      createdAt: now,
      recheckAfter: new Date(result.recheckAfter),
    });
    const usedObservations = [...new Set(result.purchaseLines.map((l) => l.observationId))];
    const links = [
      ...recipes.map((r) => ({ quoteId, recipeVersionId: r.engine.recipeVersionId, observationId: null })),
      ...usedObservations.map((o) => ({ quoteId, recipeVersionId: null, observationId: o })),
    ];
    if (links.length) await tx.insert(s.quoteLinks).values(links);
  };
  await db.transaction(write);
  return quote;
}

