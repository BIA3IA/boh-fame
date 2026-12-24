import { isLotExpired } from "../pantry/expiry.ts";
import type {
  ChoiceOutcome,
  Availability,
  Budget,
  BudgetResult,
  ConfirmationKind,
  CostGaps,
  CostMetric,
  DataSourceType,
  Dimension,
  ExclusionReason,
  ExtraClass,
  Freshness,
  LotQuantityState,
  MetricKey,
  MetricQuality,
  ObservedAtPrecision,
  OfferDay,
  Promotion,
  PromotionStatus,
  ProductChoice,
  ProductOption,
  PurchaseLine,
  Quantity,
  QuantityKind,
  Requirement,
  RequirementStatus,
  ScalingStrategy,
  SufficiencyConfirmation,
  Unit,
  UnresolvedReason,
  UnresolvedRequirement,
  Unmeasured,
} from "@boh/contracts";
import { D, parseDecimalString, toDecimalString } from "../decimal.ts";
import { BASE_UNIT, dimensionOf, fromBase, toBase, unitToBaseFactor } from "../quantity.ts";
import { scaleLine } from "../scaling.ts";
import { ONE_PIECE_PER_PACKAGE, unitByKey } from "../units.ts";
import { distributeCents, roundAndDistribute } from "./rounding.ts";
import { DEFAULT_TIME_ZONE, zonedDate } from "./time.ts";

/**
 * Cost and budget engine (spec §12). Pure and deterministic: the same input
 * always gives the same output; `now` is an input, never read from a clock.
 *
 * Order (spec §12.2): fix recipes, yields, alternatives and optionals →
 * resolve quantities → aggregate compatible needs → allocate the pantry once →
 * find compatible products → pick packages for the full and the missing need →
 * freeze SKUs, merge requirements sharing one, round once per product →
 * totals, coverages, leftovers → budget.
 */

export interface EngineLine {
  lineId: string;
  position: number;
  name: string;
  ingredientId: string | null;
  ingredientName: string | null;
  /**
   * Ingredients that satisfy the line. A specific need ("latte intero") has
   * one; a generic one ("latte") several. Defaults to [ingredientId].
   */
  acceptedIngredientIds?: string[];
  /** «Si compra come»: a piece of this one comes out of a piece of that one, yolks and whites out of eggs. */
  boughtAs?: string;
  /** What may be bought in its place when the shop has none, the closest first (docs/algoritmi/spesa.md §5.6). */
  substitutes?: EngineSubstitute[];
  baseDimension: Dimension | null;
  quantityKind: QuantityKind;
  quantityMin: string | null;
  quantityMax: string | null;
  unit: Unit | null;
  unitText: string | null;
  scaling: ScalingStrategy;
  optional: boolean;
  alternativeGroup: string | null;
}

export interface EngineSubstitute {
  ingredientId: string;
  name: string;
  /** How much of it does for one of the food, by weight: 0.13 g of dried chilli for 1 g of fresh. */
  ratio: string;
}

export interface EngineRecipe {
  recipeVersionId: string;
  /** target yield / original yield; "1" when not scalable. */
  scale: string;
  lines: EngineLine[];
  selectedAlternativeIds: string[];
  selectedOptionalIds: string[];
  /** lineId → chosen value in the line's own unit (explicit rounding). */
  quantityOverrides: Record<string, string>;
}

/** 1 `from` = factor `toUnit`, for one ingredient or (ingredientId null) for any. */
export interface EngineConversion {
  ingredientId: string | null;
  fromUnit: Unit | null;
  fromUnitText: string | null;
  toUnit: Unit;
  factor: string;
  provenance: string;
}

export interface EngineLot {
  lotId: string;
  ingredientId: string;
  state: LotQuantityState;
  quantity: Quantity | null;
  expiresOn: string | null;
  createdAt: string;
}

export interface EngineProduct {
  productId: string;
  name: string;
  brand: string | null;
  packageLabel: string;
  ingredientIds: string[];
  /** Usable quantity of one selling unit (drained, total of a multipack...). */
  usable: Quantity;
  /** "circa 500 g": the cost is indicative and cannot prove a budget (spec §12.5). */
  variableWeight: boolean;
  /** Loose products: smallest purchasable step. Price refers to `usable`. */
  increment: Quantity | null;
}

export interface EngineObservation {
  observationId: string;
  productId: string;
  priceCents: number;
  observedAt: string;
  observedAtPrecision: ObservedAtPrecision;
  sourceType: DataSourceType;
  availability: Availability;
  promotion: Promotion | null;
  /** Only the offer is known: `priceCents` is the offer's, and outside it there is no price at all (docs/algoritmi/spesa.md A.5). */
  offerOnly?: true;
  validUntil: string | null;
  /** Freshness limit of the provider (spec §11.7). */
  maxAgeHours: number;
  /**
   * The source itself is indicative: nobody knows whether the caller's store has this price
   * (docs/algoritmi/spesa.md §4). Such a price gives an estimate, never a proof of the budget.
   */
  indicative?: boolean;
}

export interface ProductPreference {
  /** Chosen in this chain. */
  productId: string | null;
  /** Of the last product chosen for this food, in any chain. */
  brand: string | null;
  /** That product only stood in for the food: its brand counts when something has to again. */
  standIn?: boolean;
}

export interface EngineInput {
  now: string;
  /** When the shopping is done, for the dates of the offers (docs/algoritmi/spesa.md A.5); missing: now. The age of a price is always from now. */
  shoppingAt?: string;
  timeZone?: string;
  recipes: EngineRecipe[];
  /** null: no pantry chosen. */
  lots: EngineLot[] | null;
  products: EngineProduct[];
  /** The caller's for this context, the preferred first: after an offer alone, the full price for when the offer does not apply. */
  observations: EngineObservation[];
  /** Products the price list of this store's chain never had: «not in store». Missing: the store has no such list, and nothing is said. */
  notStocked?: readonly string[];
  conversions: EngineConversion[];
  excludedIngredients: Array<{ ingredientId: string; reason: "tap_water" }>;
  loyaltyEligibility: boolean;
  /** requirementId → productId chosen by the user among compatible ones. */
  productOverrides: Record<string, string>;
  /** ingredientId → what its reader chose before (docs/algoritmi/spesa.md A.4): never against availability. */
  preferences?: Record<string, ProductPreference>;
  confirmations: SufficiencyConfirmation[];
  budget: Budget | null;
  people: number | null;
  evaluationMode: DataSourceType;
  /** Suggested recheck delay (spec §12.11: default 15 minutes). */
  recheckMinutes?: number;
}

export interface EngineResult {
  costs: { consumption: CostMetric; fullPurchase: CostMetric; missingPurchase: CostMetric };
  budget: BudgetResult | null;
  extras: { extraMin: number; extraMax: number };
  requirements: Requirement[];
  purchaseLines: PurchaseLine[];
  /** For the needs without an amount: what one would buy, in no total. */
  possibleLines: PurchaseLine[];
  excluded: Array<{ lineId: string; name: string; reason: ExclusionReason }>;
  unresolvedRequirements: UnresolvedRequirement[];
  assumptions: string[];
  recheckAfter: string;
}

const ZERO = new D(0);

/** What a price is compared by on a shelf label. */
const PRICE_PER: Record<Dimension, { base: number; unit: "kg" | "l" | "pz" }> = {
  mass: { base: 1000, unit: "kg" },
  volume: { base: 1000, unit: "l" },
  count: { base: 1, unit: "pz" },
};

// ---------------------------------------------------------------------------
// Units
// ---------------------------------------------------------------------------

function sortedConversions(conversions: EngineConversion[], ingredientIds: string[]): EngineConversion[] {
  return conversions
    .filter((c) => c.ingredientId === null || ingredientIds.includes(c.ingredientId))
    .sort((a, b) => Number(a.ingredientId === null) - Number(b.ingredientId === null));
}

/**
 * A unit a quantity can be in: a dimension (in its base unit) or a culinary or
 * piece word of one food ("spicchio"), which only that food's conversions know.
 */
type UnitNode = `dim:${Dimension}` | `text:${string}`;

interface ConversionEdge {
  from: UnitNode;
  to: UnitNode;
  /** 1 `from` (base unit, or one text unit) = rate `to`. */
  rate: D;
  conversion: EngineConversion;
  order: number;
}

/** Every registered conversion usable for these ingredients, both ways (alimenti.md §5.2). */
function conversionEdges(ingredientIds: string[], conversions: EngineConversion[]): ConversionEdge[] {
  const edges: ConversionEdge[] = [];
  sortedConversions(conversions, ingredientIds).forEach((c, order) => {
    const to: UnitNode = `dim:${dimensionOf(c.toUnit)}`;
    let from: UnitNode;
    let rate: D;
    if (c.fromUnit) {
      from = `dim:${dimensionOf(c.fromUnit)}`;
      // 1 base(from) = factor × toBase(to) / toBase(from) base(to)
      rate = parseDecimalString(c.factor).times(unitToBaseFactor(c.toUnit)).div(unitToBaseFactor(c.fromUnit));
    } else if (c.fromUnitText && c.ingredientId !== null) {
      // A word like "spicchio" means something only for its own food.
      from = `text:${c.fromUnitText}`;
      rate = parseDecimalString(c.factor).times(unitToBaseFactor(c.toUnit));
    } else return;
    if (from === to || rate.lte(0)) return;
    edges.push({ from, to, rate, conversion: c, order });
    edges.push({ from: to, to: from, rate: new D(1).div(rate), conversion: c, order });
  });
  return [...edges, ...otherSpoon(edges)];
}

/**
 * A tablespoon is three teaspoons (15 and 5 ml): a food weighed by one of the two is known by the
 * other as well. The food's own conversion for that spoon, when it has one, is the only one used.
 */
function otherSpoon(edges: ConversionEdge[]): ConversionEdge[] {
  const out: ConversionEdge[] = [];
  for (const [known, other, ratio] of SPOONS) {
    for (const e of edges) {
      const food = e.conversion.ingredientId;
      if (e.from !== `text:${known}` || edges.some((x) => x.from === `text:${other}` && x.conversion.ingredientId === food)) continue;
      const rate = e.rate.times(ratio);
      const conversion = { ...e.conversion, fromUnitText: other, provenance: `${e.conversion.provenance}; 1 cucchiaio = 3 cucchiaini` };
      out.push({ from: `text:${other}`, to: e.to, rate, conversion, order: e.order }, { from: e.to, to: `text:${other}`, rate: new D(1).div(rate), conversion, order: e.order });
    }
  }
  return out;
}
const SPOONS = [
  ["cucchiaino", "cucchiaio", new D(3)],
  ["cucchiaio", "cucchiaino", new D(1).div(3)],
] as const;

interface ConversionPath {
  rate: D;
  conversions: EngineConversion[];
}

/**
 * The rate from one unit to another through at most two registered conversions
 * (alimenti.md §5.2: «aglio 10 g» → 2 spicchi → 0,2 teste). Fewer steps first,
 * then fewer general conversions, then the order of the catalogue (stable).
 * Two steps through a food's own word must both be conversions of that food.
 */
function findConversionPath(from: UnitNode, to: UnitNode, ingredientIds: string[], conversions: EngineConversion[]): ConversionPath | null {
  if (from === to) return { rate: new D(1), conversions: [] };
  // One path per pair of units, whatever the direction: there and back give the same
  // quantity, so a pantry lot is never counted twice through two different words.
  if (from > to) {
    const back = findConversionPath(to, from, ingredientIds, conversions);
    return back ? { rate: new D(1).div(back.rate), conversions: [...back.conversions].reverse() } : null;
  }
  const edges = conversionEdges(ingredientIds, conversions);
  const direct = edges.find((e) => e.from === from && e.to === to);
  if (direct) return { rate: direct.rate, conversions: [direct.conversion] };
  let best: { path: ConversionPath; key: [number, number, number] } | null = null;
  for (const first of edges) {
    if (first.from !== from || first.to === to) continue;
    for (const second of edges) {
      if (second.from !== first.to || second.to !== to || second.conversion === first.conversion) continue;
      if (first.to.startsWith("text:") && first.conversion.ingredientId !== second.conversion.ingredientId) continue;
      const general = Number(first.conversion.ingredientId === null) + Number(second.conversion.ingredientId === null);
      const key: [number, number, number] = [general, first.order, second.order];
      if (!best || compareKeys(key, best.key) < 0) {
        best = { path: { rate: first.rate.times(second.rate), conversions: [first.conversion, second.conversion] }, key };
      }
    }
  }
  return best?.path ?? null;
}

function compareKeys(a: [number, number, number], b: [number, number, number]): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

/** Convert a base quantity between dimensions only through registered conversions (spec §9.3, AC-13). */
export function convertBase(value: D, from: Dimension, to: Dimension, ingredientIds: string[], conversions: EngineConversion[]): D | null {
  if (from === to) return value;
  const path = findConversionPath(`dim:${from}`, `dim:${to}`, ingredientIds, conversions);
  return path ? value.times(path.rate) : null;
}

// ---------------------------------------------------------------------------
// Requirements (steps 1–3)
// ---------------------------------------------------------------------------

type UnknownReason = "quantity_unknown" | "unit_not_convertible";

interface Req {
  id: string;
  accepted: string[];
  ingredientId: string | null;
  ingredientName: string | null;
  name: string;
  dimension: Dimension;
  lineIds: string[];
  known: D;
  hasKnown: boolean;
  unknownReasons: Set<UnknownReason>;
  /** Amounts in words with no conversion, by unit: «rotolo» → 1. */
  unconverted: Map<string, { value: D; wholePackage: boolean }>;
  /** Sum of the scales of the meals using it: one per meal, even for the same revision (spesa.md A.2). */
  scale: D;
  mealsSeen: Set<number>;
  order: [number, number];
  assumptions: string[];
  unresolvedIngredient: boolean;
  /** The food this one is bought as, when it is counted: see `EngineLine.boughtAs`. */
  whole: string | null;
  substitutes: EngineSubstitute[];
}

interface ResolvedLine {
  known: D | null;
  dimension: Dimension;
  unknown: UnknownReason | null;
  /** With `unit_not_convertible`: how many of which unit. */
  unconverted?: { unit: string; value: D; wholePackage?: boolean };
  assumptions: string[];
}

function formatIt(v: D): string {
  return toDecimalString(v).replace(".", ",");
}

function resolveLine(line: EngineLine, recipe: EngineRecipe, conversions: EngineConversion[]): ResolvedLine {
  const fallbackDim: Dimension = line.baseDimension ?? "count";
  const assumptions: string[] = [];
  let value: D | null = null;
  const override = recipe.quantityOverrides[line.lineId];
  if (override !== undefined) {
    value = parseDecimalString(override);
  } else {
    const scaled = scaleLine(
      {
        quantityKind: line.quantityKind,
        quantityMin: line.quantityMin,
        quantityMax: line.quantityMax,
        unit: line.unit,
        unitText: line.unitText,
        scaling: line.scaling,
      },
      parseDecimalString(recipe.scale),
    );
    switch (scaled.kind) {
      case "to_taste":
      case "unspecified":
        return { known: null, dimension: fallbackDim, unknown: "quantity_unknown", assumptions };
      case "manual":
        assumptions.push(`${line.name}: quantità originale, da adattare a mano.`);
        value = parseDecimalString(scaled.max);
        break;
      case "fixed":
        value = parseDecimalString(scaled.max);
        break;
      case "scaled":
        value = parseDecimalString(scaled.max);
        if (scaled.rounding) assumptions.push(`${line.name}: in proporzione ${formatIt(value)}, arrotondamento non scelto.`);
        break;
    }
    if (line.quantityKind === "range") assumptions.push(`${line.name}: intervallo, per la spesa usiamo il massimo.`);
  }

  const ids = line.ingredientId ? [line.ingredientId] : [];
  // Into the food's own dimension before grouping (spesa.md A.3): «aglio 10 g» and
  // «2 spicchi» are one need in heads. Without a path the line keeps its dimension.
  const toFood = (from: UnitNode, amount: D, label: string): ResolvedLine | null => {
    if (!line.baseDimension) return null;
    const path = findConversionPath(from, `dim:${line.baseDimension}`, ids, conversions);
    if (!path) return null;
    if (path.conversions.length) assumptions.push(`${line.name}: ${label} convertito con ${path.conversions.map((c) => c.provenance).join(" e ")}.`);
    return { known: amount.times(path.rate), dimension: line.baseDimension, unknown: null, assumptions };
  };
  // «2 pezzi di pasta sfoglia»: two packages, whatever they weigh.
  const byThePiece = line.baseDimension !== "count" && ONE_PIECE_PER_PACKAGE.has(line.ingredientName?.toLocaleLowerCase("it") ?? "");
  if (line.unit) {
    const base = toBase({ value: toDecimalString(value), unit: line.unit });
    const inFood = toFood(`dim:${base.dimension}`, base.value, line.unit);
    if (!inFood && byThePiece && base.dimension === "count") {
      return { known: null, dimension: fallbackDim, unknown: "unit_not_convertible", unconverted: { unit: "pezzo", value: base.value, wholePackage: true }, assumptions };
    }
    return inFood ?? { known: base.value, dimension: base.dimension, unknown: null, assumptions };
  }
  if (line.unitText) {
    const inFood = toFood(`text:${line.unitText}`, value, line.unitText);
    if (inFood) return inFood;
    const conv = sortedConversions(conversions, ids).find((c) => c.fromUnitText === line.unitText && c.ingredientId !== null);
    if (conv) {
      const toBaseValue = value.times(conv.factor).times(unitToBaseFactor(conv.toUnit));
      assumptions.push(`${line.name}: ${line.unitText} convertito con ${conv.provenance}.`);
      return { known: toBaseValue, dimension: dimensionOf(conv.toUnit), unknown: null, assumptions };
    }
    // Decision 12 of alimenti.md: a spoon the food has no conversion of its own for is 15 ml (a
    // teaspoon 5 ml), an estimate, and only towards a volume: it counts only when that volume
    // reaches the food's own dimension (a liquid, or a food with a registered density).
    const general = unitByKey(line.unitText)?.generalMl;
    if (general) {
      const before = assumptions.length;
      assumptions.push(`${line.name}: ${line.unitText} convertito con la stima generale (1 ${line.unitText} ≈ ${general} ml).`);
      const inVolume = toFood("dim:volume", value.times(general), "ml");
      if (inVolume) return inVolume;
      assumptions.length = before;
    }
    return { known: null, dimension: fallbackDim, unknown: "unit_not_convertible", unconverted: { unit: line.unitText, value, wholePackage: byThePiece && line.unitText === "pezzo" }, assumptions };
  }
  return { known: null, dimension: fallbackDim, unknown: "quantity_unknown", assumptions };
}

/**
 * How many packages amounts with no conversion ask for, when every one counts whole packages: «1 rotolo
 * di pasta sfoglia» is one to buy, whatever it weighs. Null when an amount is missing or in other words.
 */
export function packagesIn(unmeasured: Unmeasured | undefined): D | null {
  if (!unmeasured || unmeasured.toTaste || unmeasured.amounts.length === 0) return null;
  if (!unmeasured.amounts.every((a) => a.wholePackage || unitByKey(a.unit)?.wholePackage)) return null;
  const sum = unmeasured.amounts.reduce((n, a) => n.plus(a.value), ZERO);
  return sum.gt(0) ? sum : null;
}

/** The packages somebody answers about, next to an amount too: «431 g e 3 rotoli» are three, and five ask again. */
export function packagesNeeded(need: { unmeasured?: Unmeasured | undefined }): string | null {
  const packages = packagesIn(need.unmeasured);
  return packages && toDecimalString(packages);
}

function unmeasuredOf(req: Req): Unmeasured | undefined {
  if (req.unknownReasons.size === 0) return undefined;
  return { amounts: [...req.unconverted].map(([unit, a]) => ({ unit, value: toDecimalString(settled(a.value)), ...(a.wholePackage ? { wholePackage: true } : {}) })), toTaste: req.unknownReasons.has("quantity_unknown") };
}

/** A need all in packages. */
const packagesOf = (req: Req): D | null => (req.hasKnown ? null : packagesIn(unmeasuredOf(req)));

/** The same, or packages next to an amount: «431 g e 3 rotoli», which the weight of the shop's package adds up. */
function inPackagesOf(req: Req): { packages: D; plus: D } | null {
  const packages = packagesIn(unmeasuredOf(req));
  return packages && { packages, plus: req.known };
}

interface Excluded {
  lineId: string;
  name: string;
  reason: ExclusionReason;
}

function buildRequirements(input: Pick<EngineInput, "recipes" | "conversions" | "excludedIngredients">): { reqs: Req[]; excluded: Excluded[] } {
  const groups = new Map<string, Req>();
  const excluded: Excluded[] = [];
  const excludedIngredients = new Map(input.excludedIngredients.map((e) => [e.ingredientId, e.reason]));

  input.recipes.forEach((recipe, recipeIndex) => {
    const lines = [...recipe.lines].sort((a, b) => a.position - b.position || a.lineId.localeCompare(b.lineId));
    const chosenInGroup = new Map<string, string>();
    for (const l of lines) {
      if (!l.alternativeGroup) continue;
      const selected = recipe.selectedAlternativeIds.includes(l.lineId);
      if (selected) chosenInGroup.set(l.alternativeGroup, l.lineId);
    }
    for (const l of lines) {
      if (l.alternativeGroup && !chosenInGroup.has(l.alternativeGroup)) chosenInGroup.set(l.alternativeGroup, l.lineId);
    }
    for (const line of lines) {
      if (line.alternativeGroup && chosenInGroup.get(line.alternativeGroup) !== line.lineId) {
        excluded.push({ lineId: line.lineId, name: line.name, reason: "alternative_not_selected" });
        continue;
      }
      if (line.optional && !recipe.selectedOptionalIds.includes(line.lineId)) {
        excluded.push({ lineId: line.lineId, name: line.name, reason: "optional_not_selected" });
        continue;
      }
      const exclusion = line.ingredientId ? excludedIngredients.get(line.ingredientId) : undefined;
      if (exclusion) {
        excluded.push({ lineId: line.lineId, name: line.name, reason: exclusion });
        continue;
      }
      const resolved = resolveLine(line, recipe, input.conversions);
      const accepted = line.ingredientId
        ? [...new Set(line.acceptedIngredientIds?.length ? line.acceptedIngredientIds : [line.ingredientId])].sort()
        : [];
      const id = accepted.length ? `ing:${accepted.join("+")}:${resolved.dimension}` : `line:${line.lineId}`;
      let req = groups.get(id);
      if (!req) {
        req = {
          id,
          accepted,
          ingredientId: line.ingredientId,
          ingredientName: line.ingredientName,
          name: line.ingredientName ?? line.name,
          dimension: resolved.dimension,
          lineIds: [],
          known: ZERO,
          hasKnown: false,
          unknownReasons: new Set(),
          unconverted: new Map(),
          scale: ZERO,
          mealsSeen: new Set(),
          order: [recipeIndex, line.position],
          assumptions: [],
          unresolvedIngredient: accepted.length === 0,
          whole: resolved.dimension === "count" ? (line.boughtAs ?? null) : null,
          substitutes: line.substitutes ?? [],
        };
        groups.set(id, req);
      }
      req.lineIds.push(line.lineId);
      // Per meal (index), not per revision: the same recipe cooked twice needs twice the q.b.
      if (!req.mealsSeen.has(recipeIndex)) {
        req.mealsSeen.add(recipeIndex);
        req.scale = req.scale.plus(parseDecimalString(recipe.scale));
      }
      if (resolved.known !== null) {
        req.known = req.known.plus(resolved.known);
        req.hasKnown = true;
      }
      if (resolved.unknown) req.unknownReasons.add(resolved.unknown);
      if (resolved.unconverted) {
        const { unit, value, wholePackage = false } = resolved.unconverted;
        req.unconverted.set(unit, { value: value.plus(req.unconverted.get(unit)?.value ?? 0), wholePackage });
      }
      req.assumptions.push(...resolved.assumptions);
    }
  });

  const reqs = [...groups.values()].sort((a, b) => a.order[0] - b.order[0] || a.order[1] - b.order[1] || a.id.localeCompare(b.id));
  return { reqs, excluded };
}

// ---------------------------------------------------------------------------
// Confirmations and pantry allocation (step 4, spec §10.4)
// ---------------------------------------------------------------------------

function validConfirmation(c: SufficiencyConfirmation, req: Req): boolean {
  if (req.hasKnown) {
    if (c.requiredQuantity === null) return false;
    if (req.known.gt(parseDecimalString(c.requiredQuantity))) return false;
  }
  if (req.unknownReasons.size > 0 && req.scale.gt(parseDecimalString(c.scale))) return false;
  if (c.kind === "one_package" && req.unknownReasons.size === 0) return false;
  const packages = packagesIn(unmeasuredOf(req));
  if (packages && c.packages) return packages.lte(parseDecimalString(c.packages));
  // Said before anyone counted the packages: one is not an answer about three.
  return !(packages && c.kind === "one_package" && packages.gt(1));
}

/** Whether a food in the pantry or on a shelf does for the need, as itself or as the whole it comes out of. */
const covers = (req: Pick<Req, "accepted"> & { whole?: string | null | undefined }, ingredientId: string): boolean => req.accepted.includes(ingredientId) || req.whole === ingredientId;

interface Allocation {
  lotId: string;
  quantity: D;
  unit: Unit;
}

interface ReqState {
  req: Req;
  confirmation: { kind: ConfirmationKind; valid: boolean } | null;
  confirmed: ConfirmationKind | null;
  allocated: D;
  allocations: Allocation[];
  presenceUnknownLotIds: string[];
  hasPresence: boolean;
  missing: D | null;
  uncovered: D;
  status: RequirementStatus;
  extra: ExtraClass;
  /** What comes out of whole pieces of the pantry already set aside for another part: the whites of the eggs opened for the yolks. */
  shared: D;
}

type AllocationInput = Pick<EngineInput, "now" | "timeZone" | "lots" | "conversions" | "confirmations">;

function allocate(input: AllocationInput, reqs: Req[]): { states: Map<string, ReqState>; capacity: Map<string, { dimension: Dimension; value: D }> } {
  const states = new Map<string, ReqState>();
  for (const req of reqs) {
    const c = input.confirmations.find((x) => x.requirementId === req.id);
    const valid = c ? validConfirmation(c, req) : false;
    states.set(req.id, {
      req,
      confirmation: c ? { kind: c.kind, valid } : null,
      confirmed: c && valid ? c.kind : null,
      allocated: ZERO,
      allocations: [],
      presenceUnknownLotIds: [],
      hasPresence: false,
      missing: null,
      uncovered: ZERO,
      status: "to_confirm",
      extra: "uncertain",
      shared: ZERO,
    });
  }

  const today = zonedDate(new Date(input.now), input.timeZone ?? DEFAULT_TIME_ZONE);
  const lots = (input.lots ?? []).filter((l) => !isLotExpired(l, today));
  // Remaining capacity of each known lot, in its own base dimension.
  const capacity = new Map<string, { dimension: Dimension; value: D }>();
  for (const l of lots) {
    if (l.state === "known" && l.quantity) {
      const b = toBase(l.quantity);
      if (b.value.gt(0)) capacity.set(l.lotId, { dimension: b.dimension, value: b.value });
    }
  }
  const lotOrder = [...lots].sort(
    (a, b) =>
      (a.expiresOn ?? "9999-12-31").localeCompare(b.expiresOn ?? "9999-12-31") ||
      a.createdAt.localeCompare(b.createdAt) ||
      a.lotId.localeCompare(b.lotId),
  );

  const measured = (req: Req) => req.hasKnown && req.unknownReasons.size === 0;
  const take = (st: ReqState, from: EngineLot[], taking: boolean) => {
    const { req } = st;
    for (const lot of from) {
      if (lot.state === "present_unknown") {
        st.presenceUnknownLotIds.push(lot.lotId);
        st.hasPresence = true;
        continue;
      }
      const cap = capacity.get(lot.lotId);
      if (!cap) continue;
      const capInReq = packagesOf(req) ? null : convertBase(cap.value, cap.dimension, req.dimension, [lot.ingredientId], input.conversions);
      if (capInReq === null) {
        // Same ingredient, measured in a way we cannot compare: presence, not quantity.
        st.presenceUnknownLotIds.push(lot.lotId);
        st.hasPresence = true;
        continue;
      }
      st.hasPresence = true;
      if (!taking) continue;
      const need = req.known.minus(st.allocated);
      if (need.lte(0)) break;
      const taken = D.min(need, capInReq);
      if (taken.lte(0)) continue;
      st.allocated = st.allocated.plus(taken);
      st.allocations.push({ lotId: lot.lotId, quantity: taken, unit: BASE_UNIT[req.dimension] });
      const usedInLot = convertBase(taken, req.dimension, cap.dimension, [lot.ingredientId], input.conversions)!;
      cap.value = D.max(cap.value.minus(usedInLot), ZERO);
    }
  };

  // Restrictive requirements first, then generic ones; stable id on ties (spec §10.4, fixture E).
  // The parts of a food come after the food itself: whole eggs before yolks and whites.
  const order = [...reqs].sort((a, b) => Number(!!a.whole) - Number(!!b.whole) || a.accepted.length - b.accepted.length || a.id.localeCompare(b.id));
  const parts = new Map<string, ReqState[]>();
  for (const req of order) {
    const st = states.get(req.id)!;
    if (req.unresolvedIngredient || st.confirmed === "sufficient") continue;
    // Each uses its own lots first: yolks already apart, before opening an egg.
    take(st, lotOrder.filter((l) => req.accepted.includes(l.ingredientId)), measured(req));
    if (req.whole) parts.set(req.whole, [...(parts.get(req.whole) ?? []), st]);
  }
  const leftOf = (st: ReqState) => st.req.known.minus(st.allocated);
  for (const [whole, group] of parts) {
    const wholes = lotOrder.filter((l) => l.ingredientId === whole);
    // The part that still needs the most opens the eggs; the others come out of the same ones.
    const [first, ...others] = group.filter((st) => measured(st.req)).sort((a, b) => leftOf(b).comparedTo(leftOf(a)));
    if (first) {
      const own = first.allocated;
      take(first, wholes, true);
      const opened = first.allocated.minus(own);
      for (const st of others) {
        st.shared = D.min(leftOf(st), opened);
        if (st.shared.lt(leftOf(st))) take(st, wholes, false);
        else if (st.shared.gt(0)) st.hasPresence = true;
      }
    }
    for (const st of group) if (!measured(st.req)) take(st, wholes, false);
  }

  // Nothing was set aside for a need with a q.b. in it. Its known part still has to come out of what
  // is left, once for each lot, or two needs of the same lot would both count it.
  for (const req of order) {
    const st = states.get(req.id)!;
    if (!req.hasKnown) continue;
    st.uncovered = D.max(req.known.minus(st.allocated).minus(st.shared), ZERO);
    if (req.unknownReasons.size === 0) continue;
    for (const lot of lotOrder) {
      const cap = covers(req, lot.ingredientId) ? capacity.get(lot.lotId) : undefined;
      const here = cap && convertBase(cap.value, cap.dimension, req.dimension, [lot.ingredientId], input.conversions);
      if (!cap || !here || here.lte(0) || st.uncovered.lte(0)) continue;
      const take = D.min(st.uncovered, here);
      st.uncovered = st.uncovered.minus(take);
      const used = take.eq(here) ? cap.value : convertBase(take, req.dimension, cap.dimension, [lot.ingredientId], input.conversions)!;
      cap.value = D.max(cap.value.minus(used), ZERO);
    }
  }

  for (const st of states.values()) {
    const { req } = st;
    if (req.unresolvedIngredient) {
      st.status = "to_confirm";
      st.extra = "uncertain";
      continue;
    }
    if (st.confirmed === "sufficient") {
      st.allocated = req.hasKnown ? req.known : ZERO;
      st.missing = ZERO;
      st.uncovered = ZERO;
      st.status = "available";
      st.extra = "none";
      continue;
    }
    if (req.unknownReasons.size > 0) {
      st.missing = null;
      if (st.confirmed === "one_package") {
        st.status = "to_buy";
        st.extra = "certain";
      } else if (inPackagesOf(req) && (!st.hasPresence || st.confirmed === "not_enough")) {
        st.status = "to_buy";
        st.extra = "certain";
      } else {
        st.status = "to_confirm";
        st.extra = st.hasPresence && st.confirmed !== "not_enough" ? "uncertain" : "certain";
      }
      continue;
    }
    const d = req.known.minus(st.allocated).minus(st.shared);
    if (d.lte(0)) {
      st.missing = ZERO;
      st.status = "available";
      st.extra = "none";
    } else if (st.presenceUnknownLotIds.length > 0 && st.confirmed !== "not_enough") {
      st.missing = null;
      st.status = "to_confirm";
      st.extra = "uncertain";
    } else {
      st.missing = d;
      st.status = st.allocated.plus(st.shared).gt(0) ? "partial" : "to_buy";
      st.extra = "certain";
    }
  }
  return { states, capacity };
}

/** What a meal before the shopping takes from a lot, in the base unit of the lot. */
export interface Reservation {
  mealId: string;
  lotId: string;
  ingredientId: string;
  quantity: Quantity;
}

/**
 * The pantry once some meals have been cooked (docs/algoritmi/spesa.md §4.4): one after the other, in
 * the order given, each takes its part of the lots as a list would, and the next finds what is left.
 * What has no amount, in the recipe or in the pantry, takes nothing and stays as it is.
 *
 * `aside`: how much of a lot, by its id, those meals can't take.
 */
export function commitPantry(
  input: Pick<EngineInput, "now" | "timeZone" | "conversions" | "excludedIngredients"> & { lots: EngineLot[]; aside?: ReadonlyMap<string, Quantity> },
  meals: ReadonlyArray<{ mealId: string; recipe: EngineRecipe }>,
): { lots: EngineLot[]; reserved: Reservation[] } {
  /** The lots with less in them; one with nothing left is as if it had never been there. */
  const without = (lots: EngineLot[], less: ReadonlyMap<string, { dimension: Dimension; value: D }>) =>
    lots.flatMap((lot) => {
      const out = less.get(lot.lotId);
      if (!out || !lot.quantity) return [lot];
      const { dimension, value } = toBase(lot.quantity);
      const left = dimension === out.dimension ? value.minus(out.value) : new D(0);
      return left.gt(0) ? [{ ...lot, quantity: fromBase({ dimension, value: left }) }] : [];
    });
  let free = without(input.lots, new Map([...(input.aside ?? [])].map(([id, q]) => [id, toBase(q)])));
  const taken = new Map<string, { dimension: Dimension; value: D }>();
  const reserved: Reservation[] = [];
  for (const { mealId, recipe } of meals) {
    const { reqs } = buildRequirements({ ...input, recipes: [recipe] });
    const { capacity } = allocate({ ...input, lots: free, confirmations: [] }, reqs);
    const now = new Map<string, { dimension: Dimension; value: D }>();
    for (const lot of free) {
      const left = capacity.get(lot.lotId);
      if (!left || !lot.quantity) continue;
      const used = { dimension: left.dimension, value: toBase(lot.quantity).value.minus(left.value) };
      if (used.value.lte(0)) continue;
      now.set(lot.lotId, used);
      taken.set(lot.lotId, { ...used, value: used.value.plus(taken.get(lot.lotId)?.value ?? 0) });
      reserved.push({ mealId, lotId: lot.lotId, ingredientId: lot.ingredientId, quantity: fromBase(used) });
    }
    free = without(free, now);
  }
  return { lots: without(input.lots, taken), reserved };
}

// ---------------------------------------------------------------------------
// Product selection (steps 5–7, spec §12.3–§12.6)
// ---------------------------------------------------------------------------

interface PricedObservation {
  obs: EngineObservation;
  basePrice: number;
  applied: number;
  promoStatus: PromotionStatus | null;
  offerDay: OfferDay | null;
  fresh: boolean;
}

export function applyPromotion(obs: EngineObservation, now: Date, loyalty: boolean): { applied: number; status: PromotionStatus | null } {
  const p = obs.promotion;
  if (!p) return { applied: obs.priceCents, status: null };
  const base = obs.priceCents;
  if (!p.modeled || p.priceCents === null || (p.kind !== "price_cut" && p.kind !== "loyalty_price")) return { applied: base, status: "not_modeled" };
  if (p.validUntil && now.getTime() > Date.parse(p.validUntil)) return { applied: base, status: "expired" };
  if (p.validFrom && now.getTime() < Date.parse(p.validFrom)) return { applied: base, status: "not_started" };
  if ((p.requiresLoyaltyCard || p.kind === "loyalty_price") && !loyalty) return { applied: base, status: "not_eligible" };
  if (p.priceCents >= base && !obs.offerOnly) return { applied: base, status: "not_cheaper" };
  return { applied: p.priceCents, status: "applied" };
}

/** An offer that is on now or on the day of the shopping, not on both; null for every other one. */
function offerDayOf(obs: EngineObservation, now: Date, shoppingAt: Date, loyalty: boolean, timeZone?: string): OfferDay | null {
  const p = obs.promotion;
  if (!p) return null;
  const [today, then] = [applyPromotion(obs, now, loyalty).status, applyPromotion(obs, shoppingAt, loyalty).status];
  if (today === "applied" && then === "expired") return { kind: "until", date: zonedDate(new Date(p.validUntil!), timeZone) };
  if (today === "not_started" && then === "applied") return { kind: "from", date: zonedDate(new Date(p.validFrom!), timeZone) };
  return null;
}

export function isFresh(obs: EngineObservation, now: Date): boolean {
  const age = now.getTime() - Date.parse(obs.observedAt);
  if (age > obs.maxAgeHours * 3_600_000) return false;
  if (obs.validUntil && now.getTime() > Date.parse(obs.validUntil)) return false;
  return true;
}

interface Candidate {
  product: EngineProduct;
  /** Usable quantity of one selling unit in the requirement's dimension. */
  usableInReq: D;
  priced: PricedObservation | null;
}

type PricedCandidate = Candidate & { priced: PricedObservation };

/** The part of a requirement that decides its products. */
type Wanted = Pick<Req, "id" | "ingredientId" | "accepted" | "dimension"> & Partial<Pick<Req, "whole" | "substitutes">>;

/** How much to buy: an amount in the requirement's dimension, a number of packages (and an amount more), or null for "one package". */
type Need = D | { packages: D; plus: D } | null;

interface Selection {
  req: Req;
  candidate: PricedCandidate;
  choice: ProductChoice | null;
  substitute: EngineSubstitute | null;
  /** Needed quantity in the requirement's dimension; null for "one package". */
  need: D | null;
  /** The need was a number of packages: its amount is that of the shop's package. */
  assumed: boolean;
  /** The need whose whole pieces give this one too: the whites of the eggs bought for the yolks. */
  givenBy: Req | null;
}

type Picked = { ok: true; candidate: PricedCandidate; choice: ProductChoice | null; substitute: EngineSubstitute | null } | { ok: false; reason: UnresolvedReason };
type SelectOutcome = { ok: true; selection: Selection } | { ok: false; reason: UnresolvedReason };

/** Whether the product is the whole the food comes out of, and not the food itself: eggs for yolks, not a carton of yolks. */
const wholeOf = (req: Wanted, { candidate, substitute }: Pick<Selection, "substitute"> & { candidate: Candidate }): boolean =>
  !!req.whole && !substitute && !candidate.product.ingredientIds.some((id) => req.accepted.includes(id));

/** The need as an amount of this product. */
const amountOf = (c: Candidate, need: Need): D | null => (need === null || need instanceof D ? need : need.packages.times(c.usableInReq).plus(need.plus));

/**
 * A count this close to a whole number is that number: 125 g in ml and back is 125,00…1 g, and a recipe
 * for three made for two is scaled by 0.666667, so its 3 packages are 2.000001 and not three to buy.
 * The same tolerance the lists have (`roundingOf`, lists/diff.ts).
 */
const settled = (count: D): D => {
  const whole = count.round();
  return count.minus(whole).abs().lte(whole.times("0.00001")) ? whole : count;
};

const selectionOf = (req: Req, { candidate, choice, substitute }: Extract<Picked, { ok: true }>, need: Need, givenBy: Req | null = null): Selection =>
  ({ req, candidate, choice, substitute, need: amountOf(candidate, need), assumed: inPackages(need), givenBy });

/** Packages for a need; `need` null is «una confezione basta»: one package, leftover unknown (spesa.md A.8). */
function packagesFor(c: Candidate, wanted: Need): { purchased: D; packages: number; exactCost: D; leftover: D | null } {
  const need = amountOf(c, wanted);
  const price = new D(c.priced!.applied);
  const inc = c.product.increment ? convertIncrement(c) : null;
  if (need === null) {
    return { purchased: c.usableInReq, packages: 1, exactCost: price, leftover: null };
  }
  if (inc) {
    const steps = settled(need.div(inc)).ceil();
    const purchased = steps.times(inc);
    return { purchased, packages: Math.max(1, steps.toNumber()), exactCost: purchased.times(price).div(c.usableInReq), leftover: D.max(0, purchased.minus(need)) };
  }
  const n = settled(need.div(c.usableInReq)).ceil();
  const purchased = n.times(c.usableInReq);
  return { purchased, packages: n.toNumber(), exactCost: n.times(price), leftover: D.max(0, purchased.minus(need)) };
}

function convertIncrement(c: Candidate): D | null {
  if (!c.product.increment) return null;
  const inc = toBase(c.product.increment);
  const usable = toBase(c.product.usable);
  if (inc.dimension !== usable.dimension || usable.value.isZero()) return null;
  // Same ratio as the usable quantity, so it is expressed in the requirement's dimension.
  return c.usableInReq.times(inc.value).div(usable.value);
}

/** «Una confezione» of what is sold loose is no amount: an increment is a step of the scale, not a package. */
const countsPackages = (p: EngineProduct): boolean => p.increment === null;
const inPackages = (need: Need): need is { packages: D; plus: D } => need !== null && !(need instanceof D);

/** The package has no certain price: weighed, or sold loose. */
function isLoose(p: EngineProduct): boolean {
  return p.variableWeight || p.increment !== null;
}

/** The cost is an estimate: because of the package, or of the source of its price. */
function isIndicative(p: EngineProduct, obs: EngineObservation): boolean {
  return isLoose(p) || obs.indicative === true;
}

const roundCents = (v: D): number => v.toDecimalPlaces(0, D.ROUND_HALF_UP).toNumber();

/** «Barilla» and « BARILLA » are one brand. */
const brandKey = (brand: string | null): string | null => brand?.trim().replace(/\s+/g, " ").toLocaleLowerCase("it") || null;

class Selector {
  private readonly input: EngineInput;
  private readonly now: Date;
  private readonly priced = new Map<string, PricedObservation>();
  private readonly notStocked: ReadonlySet<string>;
  constructor(input: EngineInput) {
    this.input = input;
    this.now = new Date(input.now);
    this.notStocked = new Set(input.notStocked);
    const shoppingAt = input.shoppingAt ? new Date(input.shoppingAt) : this.now;
    for (const o of input.observations) {
      const { applied, status } = applyPromotion(o, shoppingAt, input.loyaltyEligibility);
      if (this.priced.has(o.productId) || (o.offerOnly && status !== "applied")) continue;
      const offerDay = offerDayOf(o, this.now, shoppingAt, input.loyaltyEligibility, input.timeZone);
      this.priced.set(o.productId, { obs: o, basePrice: o.priceCents, applied, promoStatus: status, offerDay, fresh: isFresh(o, this.now) });
    }
  }

  candidates(req: Wanted): Candidate[] {
    const out: Candidate[] = [];
    for (const p of this.input.products) {
      const shared = p.ingredientIds.filter((id) => covers(req, id));
      if (shared.length === 0) continue;
      const usable = toBase(p.usable);
      if (usable.value.lte(0)) continue;
      const inReq = convertBase(usable.value, usable.dimension, req.dimension, shared, this.input.conversions);
      if (inReq === null || inReq.lte(0)) continue;
      out.push({ product: p, usableInReq: inReq, priced: this.priced.get(p.productId) ?? null });
    }
    return out;
  }

  /** The same measured as this substitute: what one package of it does for, in the need's dimension. */
  substituteCandidates(req: Wanted, by: EngineSubstitute): Candidate[] {
    const ratio = parseDecimalString(by.ratio);
    const sold = this.candidates({ id: req.id, ingredientId: by.ingredientId, accepted: [by.ingredientId], dimension: "mass" });
    return sold.flatMap((c) => {
      const usableInReq = convertBase(c.usableInReq.div(ratio), "mass", req.dimension, req.accepted, this.input.conversions);
      return usableInReq ? [{ ...c, usableInReq }] : [];
    });
  }

  /** A dimension the shop sells the food in and its need can't be turned into: «3 pezzi» of what is sold by weight. */
  soldIn(req: Wanted): Dimension | null {
    return (["mass", "count", "volume"] as const).find((dimension) => dimension !== req.dimension && this.candidates({ ...req, dimension }).length > 0) ?? null;
  }

  select(req: Req, need: Need): SelectOutcome {
    const out = this.pick(req, need);
    return out.ok ? { ok: true, selection: selectionOf(req, out, need) } : out;
  }

  /** The product somebody chose for this very food, now or in the past; null when nobody did or it can't be bought. */
  chosen(req: Req, need: Need): PricedCandidate | null {
    const override = this.input.productOverrides[req.id];
    const remembered = req.ingredientId !== null && !!this.input.preferences?.[req.ingredientId];
    if (!override && !remembered) return null;
    const out = this.pick(req, need);
    if (!out.ok || out.substitute) return null;
    const followed = out.choice?.outcome === "product" || out.choice?.outcome === "brand";
    return out.candidate.product.productId === override || (remembered && followed) ? out.candidate : null;
  }

  /** What the remembered choice leaves among products that can all be bought; null when there is none. */
  private preferred(req: Wanted, usable: Candidate[], standIn: boolean): { outcome: ChoiceOutcome; pool: Candidate[] } | null {
    const own = this.follow(req.ingredientId, req, usable, standIn);
    if (own?.outcome === "product" || own?.outcome === "brand") return own;
    // The yolks somebody chose are not here: the eggs they chose are what they would buy.
    const whole = this.follow(req.whole, req, usable, standIn);
    return whole?.outcome === "product" || whole?.outcome === "brand" ? whole : (own ?? whole);
  }

  private follow(food: string | null | undefined, req: Wanted, usable: Candidate[], standIn: boolean): { outcome: ChoiceOutcome; pool: Candidate[] } | null {
    const pref = food ? this.input.preferences?.[food] : undefined;
    if (!pref) return null;
    const product = usable.filter((c) => c.product.productId === pref.productId);
    if (product.length) return { outcome: "product", pool: product };
    // Hamburgers chosen when there was no mince say nothing of the mince, nor of its brand.
    const picked = this.input.products.find((p) => p.productId === pref.productId);
    if (!standIn && (pref.standIn || (picked && !picked.ingredientIds.some((id) => covers(req, id))))) return null;
    const brand = brandKey(pref.brand);
    if (brand) {
      const same = usable.filter((c) => brandKey(c.product.brand) === brand);
      return same.length ? { outcome: "brand", pool: same } : { outcome: "brand_missing", pool: usable };
    }
    return pref.productId ? { outcome: "product_missing", pool: usable } : null;
  }

  /** A product of the food itself or, only when the shop has none one can buy, of what may stand in for it. */
  pick(req: Wanted, need: Need): Picked {
    const own = this.among(req, this.candidates(req), need);
    if (own.ok || own.reason === "unit_not_convertible" || inPackages(need)) return own;
    for (const substitute of req.substitutes ?? []) {
      const out = this.among(req, this.substituteCandidates(req, substitute), need, true);
      if (out.ok) return { ...out, substitute };
    }
    return own;
  }

  private among(req: Wanted, found: Candidate[], need: Need, standIn = false): Picked {
    if (found.length === 0) return { ok: false, reason: this.soldIn(req) ? "unit_not_convertible" : "no_product" };
    const all = inPackages(need) ? found.filter((c) => countsPackages(c.product)) : found;
    if (all.length === 0) return { ok: false, reason: "unit_not_convertible" };
    const withPrice = all.filter((c) => c.priced !== null);
    if (withPrice.length === 0) return { ok: false, reason: all.every((c) => this.notStocked.has(c.product.productId)) ? "not_in_store" : "missing_price" };
    let usable = withPrice.filter((c) => c.priced!.obs.availability !== "unavailable");
    if (usable.length === 0) return { ok: false, reason: "unavailable" };
    const override = this.input.productOverrides[req.id];
    const forced = override ? usable.filter((c) => c.product.productId === override) : [];
    if (forced.length) usable = forced;
    const cheapest = this.cheapest(usable, need);
    // What was asked for this one computation wins over what is remembered.
    const preferred = forced.length ? null : this.preferred(req, usable, standIn);
    if (!preferred) return { ok: true, candidate: cheapest, choice: null, substitute: null };
    const candidate = this.cheapest(preferred.pool, need);
    const comparable = isIndicative(candidate.product, candidate.priced.obs) === isIndicative(cheapest.product, cheapest.priced.obs);
    const extra = roundCents(packagesFor(candidate, need).exactCost) - roundCents(packagesFor(cheapest, need).exactCost);
    return { ok: true, candidate, choice: { outcome: preferred.outcome, extraCents: comparable ? Math.max(0, extra) : null }, substitute: null };
  }

  private cheapest(usable: Candidate[], need: Need): PricedCandidate {
    // Determined candidates win over indicative ones: only they can prove a total.
    const determined = usable.filter((c) => !isIndicative(c.product, c.priced!.obs));
    const pool = determined.length ? determined : usable;
    const ranked = pool
      .map((c) => ({ c, p: packagesFor(c, need) }))
      .sort(
        (a, b) =>
          a.p.exactCost.comparedTo(b.p.exactCost) ||
          (a.p.leftover ?? ZERO).comparedTo(b.p.leftover ?? ZERO) ||
          Date.parse(b.c.priced!.obs.observedAt) - Date.parse(a.c.priced!.obs.observedAt) ||
          a.c.product.productId.localeCompare(b.c.product.productId),
      );
    return ranked[0]!.c as PricedCandidate;
  }
}

// ---------------------------------------------------------------------------
// Metrics (steps 8–9)
// ---------------------------------------------------------------------------

type Cell =
  | { kind: "zero" }
  | { kind: "unresolved"; reason: UnresolvedReason }
  | { kind: "priced"; exact: D; cents: number; indicative: boolean; fresh: boolean; sourceType: DataSourceType };

function q(value: D, dimension: Dimension): Quantity {
  return { value: toDecimalString(value), unit: BASE_UNIT[dimension] };
}

interface PurchaseResult {
  cells: Map<string, Cell>;
  lines: PurchaseLine[];
  used: PricedObservation[];
}

function purchaseMetric(
  metric: "full_purchase" | "missing_purchase",
  states: ReqState[],
  pick: (st: ReqState) => { kind: "zero" } | { kind: "need"; need: Need } | { kind: "unresolved"; reason: UnresolvedReason },
  selector: Selector,
): PurchaseResult & { selections: Map<string, Selection> } {
  const cells = new Map<string, Cell>();
  const selections = new Map<string, Selection>();
  const picks = states.map((st) => ({ st, p: pick(st) }));
  // Eggs for the cake and eggs for the yolks come out of one box: the whole amount chooses it. Three
  // yolks and two whites are three eggs, not five: the larger need pays and gives the others, but
  // only when eggs are what is bought. Otherwise each is a need like any other.
  const families = new Map<string, Array<{ req: Req; need: D }>>();
  for (const { st: { req }, p } of picks) {
    const food = req.whole ?? req.ingredientId;
    if (req.dimension !== "count" || food === null || p.kind !== "need" || !(p.need instanceof D)) continue;
    families.set(food, [...(families.get(food) ?? []), { req, need: p.need }]);
  }
  for (const [food, family] of families) {
    if (family.length < 2 || !family.some((x) => x.req.whole)) continue;
    const chosen = new Map(family.flatMap((x) => { const c = selector.chosen(x.req, x.need); return c ? [[x.req, c] as const] : []; }));
    // Who chose a carton of yolks gets that, and takes no part in the eggs. A box linked to yolks too is still eggs.
    const together = family
      .filter(({ req }) => !req.whole || !chosen.has(req) || chosen.get(req)!.product.ingredientIds.includes(food))
      .sort((a, b) => Number(!!a.req.whole) - Number(!!b.req.whole) || b.need.comparedTo(a.need));
    if (together.length < 2) continue;
    const largest = together.find((x) => x.req.whole);
    const paid = together.filter((x) => !x.req.whole || x === largest);
    const by = (together.find((x) => chosen.has(x.req)) ?? together[0]!).req;
    const out = selector.pick(by.whole ? { ...by, accepted: [food] } : by, paid.reduce((n, x) => n.plus(x.need), ZERO));
    if (!out.ok || out.substitute) continue;
    for (const x of together) selections.set(x.req.id, paid.includes(x) ? selectionOf(x.req, out, x.need) : selectionOf(x.req, out, ZERO, largest!.req));
  }
  for (const { st, p } of picks) {
    if (selections.has(st.req.id)) continue;
    if (p.kind === "zero") cells.set(st.req.id, { kind: "zero" });
    else if (p.kind === "unresolved") cells.set(st.req.id, { kind: "unresolved", reason: p.reason });
    else {
      const out = selector.select(st.req, p.need);
      if (out.ok) selections.set(st.req.id, out.selection);
      else cells.set(st.req.id, { kind: "unresolved", reason: out.reason });
    }
  }

  // Freeze SKUs, then merge requirements sharing one and round once per product (spec §12.4).
  const byProduct = new Map<string, Selection[]>();
  for (const sel of selections.values()) {
    const list = byProduct.get(sel.candidate.product.productId) ?? [];
    list.push(sel);
    byProduct.set(sel.candidate.product.productId, list);
  }
  const lines: PurchaseLine[] = [];
  const used: PricedObservation[] = [];
  const reqOrder = new Map(states.map((s, i) => [s.req.id, i]));
  const groups = [...byProduct.values()].sort((a, b) => reqOrder.get(a[0]!.req.id)! - reqOrder.get(b[0]!.req.id)!);
  for (const group of groups) {
    group.sort((a, b) => reqOrder.get(a.req.id)! - reqOrder.get(b.req.id)!);
    const first = group[0]!;
    const product = first.candidate.product;
    const priced = first.candidate.priced;
    const usable = toBase(product.usable);
    // Express every known need in the product's own dimension to add them up.
    const needs = group.map((sel) => (sel.need === null ? null : sel.need.times(usable.value.div(sel.candidate.usableInReq))));
    const total = needs.reduce<D>((s, n) => (n === null ? s : s.plus(n)), ZERO);
    const onePackage = needs.filter((n) => n === null).length;
    const unit: Candidate = { product, usableInReq: usable.value, priced };
    // «Una confezione basta» is not a whole package of need (spesa.md A.8): the known needs
    // decide the packages, at least one; what is left over is unknown. Something must be
    // left for the unknown need, though: when the known needs fill the packages exactly
    // one more is bought, and a loose product adds one selling unit, as on its own.
    let purchaseNeed: D | null = total;
    if (onePackage > 0) {
      if (total.isZero()) purchaseNeed = null;
      else if (product.increment || settled(total.div(usable.value)).isInteger()) purchaseNeed = total.plus(usable.value);
    }
    const pk = packagesFor(unit, purchaseNeed);
    const assumed = group.some((sel) => sel.assumed);
    // What was asked for in grams or pieces: a package assumed is not an amount anybody wrote.
    const known = needs.reduce<D>((s, n, i) => (n === null || group[i]!.assumed ? s : s.plus(n)), ZERO);
    const leftover = onePackage > 0 || assumed ? null : pk.leftover;
    const indicative = isIndicative(product, priced.obs) || assumed;
    const estimated = roundCents(pk.exactCost);
    // Known needs pay for what they use; the unknown ones share the rest of the purchase.
    const rest = D.max(pk.purchased.minus(total), ZERO);
    const weights = needs.map((n) => n ?? rest.div(onePackage));
    const weightTotal = weights.reduce((s, w) => s.plus(w), ZERO);
    const shares = distributeCents(
      weights.map((w) => (weightTotal.isZero() ? ZERO : w.times(estimated).div(weightTotal))),
      estimated,
    );
    group.forEach((sel, i) => {
      cells.set(sel.req.id, {
        kind: "priced",
        exact: new D(shares[i]!),
        cents: shares[i]!,
        indicative,
        fresh: priced.fresh,
        sourceType: priced.obs.sourceType,
      });
    });
    used.push(priced);
    lines.push({
      metric,
      productId: product.productId,
      productName: product.name,
      brand: product.brand,
      packageLabel: product.packageLabel,
      usable: q(usable.value, usable.dimension),
      variableWeight: isLoose(product),
      ...(priced.obs.indicative ? { indicativeSource: true } : {}),
      ...(assumed ? { packagesAssumed: true } : {}),
      ...(group.some((g) => g.substitute)
        ? { substitutes: group.flatMap((g) => (g.substitute ? [{ requirementId: g.req.id, ingredientId: g.substitute.ingredientId, name: g.substitute.name }] : [])) }
        : {}),
      ...(group.some((g) => wholeOf(g.req, g)) ? { boughtAs: group.flatMap((g) => (wholeOf(g.req, g) ? [{ requirementId: g.req.id, ingredientId: g.req.whole! }] : [])) } : {}),
      requirementIds: group.map((g) => g.req.id),
      // Only needs in packages: the packages are what was asked for. Mixed: the known part.
      needed: q(known.isZero() ? (onePackage > 0 && total.isZero() ? pk.purchased : total) : known, usable.dimension),
      packages: pk.packages,
      purchased: q(pk.purchased, usable.dimension),
      leftover: leftover === null ? null : q(leftover.isNegative() ? ZERO : leftover, usable.dimension),
      observationId: priced.obs.observationId,
      observedAt: priced.obs.observedAt,
      observedAtPrecision: priced.obs.observedAtPrecision,
      sourceType: priced.obs.sourceType,
      fresh: priced.fresh,
      basePriceCents: priced.basePrice,
      appliedPriceCents: priced.applied,
      promotion: priced.obs.promotion ? { description: priced.obs.promotion.description, status: priced.promoStatus! } : null,
      ...(priced.offerDay ? { offerDay: priced.offerDay } : {}),
      costCents: indicative ? null : estimated,
      estimatedCostCents: estimated,
      availability: priced.obs.availability,
      shares: group.map((g, i) => ({ requirementId: g.req.id, cents: shares[i]! })),
      ...(group.length === 1 && first.choice ? { choice: first.choice } : {}),
    });
  }
  return { cells, lines, used, selections };
}

export interface ProductsFor {
  /** Every product with a price and not sold out, the cheapest first. */
  options: Array<Omit<ProductOption, "attribution"> & { observationId: string; uncertainty: "variable_weight" | "indicative_source" | "package_assumed" | null }>;
  /** The one a list would have, with the choices remembered. */
  picked: { productId: string; choice: ProductChoice | null } | null;
}

/**
 * The products one shopping row could be, for its need alone (docs/algoritmi/spesa.md A.4), with the
 * rules of a whole computation. `amount` null: as many as `packages`, or «una confezione basta».
 */
export function productsFor(
  input: Pick<EngineInput, "now" | "shoppingAt" | "products" | "observations" | "conversions" | "loyaltyEligibility" | "preferences">,
  row: { ingredientId: string; acceptedIngredientIds: string[]; dimension: Dimension; amount: Quantity | null; packages?: D | null; boughtAs?: string | null; substitutes?: EngineSubstitute[] },
): ProductsFor {
  const selector = new Selector({ ...input, recipes: [], lots: null, excludedIngredients: [], productOverrides: {}, confirmations: [], budget: null, people: null, evaluationMode: "manual" });
  const wanted: Wanted = { id: "", ingredientId: row.ingredientId, accepted: row.acceptedIngredientIds, dimension: row.dimension, whole: row.dimension === "count" ? (row.boughtAs ?? null) : null, substitutes: row.substitutes ?? [] };
  const packages = row.packages ?? null;
  const amount = row.amount && toBase(row.amount).value;
  const need: Need = packages ? { packages, plus: amount ?? ZERO } : amount;
  const picked = selector.pick(wanted, need);
  const substitute = picked.ok ? picked.substitute : null;
  // What the list would choose among: the food itself, or the stand-in it had to fall back on.
  const options = (substitute ? selector.substituteCandidates(wanted, substitute) : selector.candidates(wanted))
    .filter((c): c is PricedCandidate => c.priced !== null && c.priced.obs.availability !== "unavailable" && (!packages || countsPackages(c.product)))
    .map((c) => {
      const usable = toBase(c.product.usable);
      const amount = amountOf(c, need);
      const pk = packagesFor({ ...c, usableInReq: usable.value }, amount === null ? null : amount.times(usable.value).div(c.usableInReq));
      const cents = roundCents(pk.exactCost);
      const per = PRICE_PER[usable.dimension];
      return {
        exact: pk.exactCost,
        option: {
          productId: c.product.productId,
          name: c.product.name,
          brand: c.product.brand,
          packageLabel: c.product.packageLabel,
          packages: pk.packages,
          purchased: q(pk.purchased, usable.dimension),
          leftover: pk.leftover === null || packages ? null : q(D.max(pk.leftover, ZERO), usable.dimension),
          costCents: isIndicative(c.product, c.priced.obs) || packages ? null : cents,
          estimatedCostCents: cents,
          observedAt: c.priced.obs.observedAt,
          sourceType: c.priced.obs.sourceType,
          fresh: c.priced.fresh,
          ...(c.priced.offerDay ? { offerDay: c.priced.offerDay } : {}),
          unitPrice: { cents: roundCents(new D(c.priced.applied).times(per.base).div(usable.value)), per: per.unit },
          observationId: c.priced.obs.observationId,
          ...(substitute ? { substitutes: [{ ingredientId: substitute.ingredientId, name: substitute.name }] } : {}),
          ...(wholeOf(wanted, { candidate: c, substitute }) ? { boughtAs: [{ ingredientId: wanted.whole! }] } : {}),
          uncertainty: isLoose(c.product) ? ("variable_weight" as const) : c.priced.obs.indicative ? ("indicative_source" as const) : packages ? ("package_assumed" as const) : null,
        },
      };
    })
    .sort((a, b) => a.exact.comparedTo(b.exact) || a.option.unitPrice.cents - b.option.unitPrice.cents || a.option.productId.localeCompare(b.option.productId))
    .map((x) => x.option);
  return { options, picked: picked.ok ? { productId: picked.candidate.product.productId, choice: picked.choice } : null };
}

function qualityOf(cells: Cell[]): MetricQuality | null {
  const kinds = new Set<MetricQuality>();
  for (const c of cells) {
    if (c.kind !== "priced") continue;
    if (c.indicative || c.sourceType === "reference_estimate") kinds.add("estimated");
    else kinds.add(c.sourceType === "provider" ? "observed" : c.sourceType === "manual" ? "manual" : "demo");
  }
  if (kinds.size === 0) return null;
  return kinds.size === 1 ? [...kinds][0]! : "mixed";
}

function freshnessOf(cells: Cell[]): Freshness {
  const priced = cells.filter((c): c is Extract<Cell, { kind: "priced" }> => c.kind === "priced");
  if (priced.length === 0) return "not_applicable";
  const fresh = priced.filter((c) => c.fresh).length;
  if (fresh === priced.length) return "fresh";
  return fresh === 0 ? "stale" : "mixed";
}

function summarize(metric: MetricKey, states: ReqState[], cells: Map<string, Cell>): CostMetric {
  const list = states.map((s) => cells.get(s.req.id)!);
  const unresolved: UnresolvedRequirement[] = [];
  states.forEach((s, i) => {
    const c = list[i]!;
    if (c.kind === "unresolved") unresolved.push({ requirementId: s.req.id, metric, reason: c.reason });
  });
  const determined = list.filter((c) => c.kind === "priced" && !c.indicative && c.sourceType !== "reference_estimate") as Array<
    Extract<Cell, { kind: "priced" }>
  >;
  const knownSubtotal = determined.reduce((s, c) => s + c.cents, 0);
  const eligibleSubtotal = determined.filter((c) => c.fresh).reduce((s, c) => s + c.cents, 0);
  const allDetermined = list.every((c) => c.kind === "zero" || (c.kind === "priced" && !c.indicative && c.sourceType !== "reference_estimate"));
  const allValued = list.every((c) => c.kind !== "unresolved");
  const estimated = list.reduce((s, c) => s + (c.kind === "priced" ? c.cents : 0), 0);
  const covered = list.filter((c) => c.kind !== "unresolved").length;
  return {
    totalCents: allDetermined ? knownSubtotal : null,
    estimatedTotalCents: allValued ? estimated : null,
    knownSubtotalCents: knownSubtotal,
    estimatedSubtotalCents: estimated,
    eligibleSubtotalCents: eligibleSubtotal,
    coverage: list.length === 0 || covered === list.length ? "complete" : covered === 0 ? "none" : "partial",
    coveredGroups: covered,
    totalGroups: list.length,
    freshness: freshnessOf(list),
    quality: qualityOf(list),
    unresolved,
  };
}

/** The person can settle these («Da confermare»): the price is not what is missing. */
const TO_CONFIRM: ReadonlySet<UnresolvedReason> = new Set(["ingredient_unresolved", "quantity_unknown", "unit_not_convertible", "pantry_quantity_unknown"]);

/** What keeps a metric from being complete: one entry of `unresolved` for every group without a value. */
export function costGaps(metric: Pick<CostMetric, "unresolved">): CostGaps {
  const toConfirm = metric.unresolved.filter((u) => TO_CONFIRM.has(u.reason)).length;
  return { prices: metric.unresolved.length - toConfirm, toConfirm };
}

// ---------------------------------------------------------------------------
// Budget (spec §12.7) and extras (spec §13.2)
// ---------------------------------------------------------------------------

export function evaluateBudget(budget: Budget, metric: CostMetric, people: number | null, evaluationMode: DataSourceType): BudgetResult {
  const base = { basis: budget.basis, mode: budget.mode, amountCents: budget.amountCents, people, evaluationMode };
  // Converted once (spec §12.7); the per-person value shown later is informative only.
  const totalBudget = budget.mode === "total" ? budget.amountCents : people !== null ? budget.amountCents * people : null;
  if (totalBudget === null) {
    return { ...base, totalBudgetCents: null, status: "unknown", reason: "Per un budget a persona serve sapere quante persone siete." };
  }
  const eligibleComplete =
    metric.totalCents !== null && (metric.freshness === "fresh" || metric.freshness === "not_applicable") && metric.quality !== "estimated";
  if (eligibleComplete) {
    const within = metric.totalCents! <= totalBudget;
    return { ...base, totalBudgetCents: totalBudget, status: within ? "within" : "over", reason: within ? "Entro il budget stimato." : "Oltre il budget." };
  }
  if (metric.eligibleSubtotalCents > totalBudget) {
    return { ...base, totalBudgetCents: totalBudget, status: "over", reason: "Già oltre il budget con i soli prezzi noti e recenti." };
  }
  let reason = "Mancano dei prezzi: non possiamo dire se rientra.";
  if (metric.unresolved.length === 0) {
    if (metric.totalCents === null) reason = "Alcuni prezzi sono indicativi: non provano il budget.";
    else reason = "Alcuni prezzi non sono recenti: non possiamo confermarlo.";
  }
  return { ...base, totalBudgetCents: totalBudget, status: "unknown", reason };
}

export type ExtraLimitStatus = "respected" | "exceeded" | "uncertain";

/** A limit holds when extraMax ≤ limit, fails when extraMin > limit, otherwise uncertain (spec §13.2). */
export function extraLimitStatus(extras: { extraMin: number; extraMax: number }, limit: number): ExtraLimitStatus {
  if (extras.extraMax <= limit) return "respected";
  if (extras.extraMin > limit) return "exceeded";
  return "uncertain";
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

function unknownReason(req: Req): UnresolvedReason {
  return req.unknownReasons.has("unit_not_convertible") ? "unit_not_convertible" : "quantity_unknown";
}

export function computeQuote(input: EngineInput): EngineResult {
  const now = new Date(input.now);
  const { reqs, excluded } = buildRequirements(input);
  const { states: stateMap } = allocate(input, reqs);
  const states = reqs.map((r) => stateMap.get(r.id)!);
  const selector = new Selector(input);

  const full = purchaseMetric(
    "full_purchase",
    states,
    (st) => {
      const r = st.req;
      if (r.unresolvedIngredient) return { kind: "unresolved", reason: "ingredient_unresolved" };
      if (r.unknownReasons.size > 0) {
        if (st.confirmed === "one_package") return { kind: "need", need: null };
        const packages = inPackagesOf(r);
        return packages ? { kind: "need", need: packages } : { kind: "unresolved", reason: unknownReason(r) };
      }
      return r.known.isZero() ? { kind: "zero" } : { kind: "need", need: r.known };
    },
    selector,
  );

  const missing = purchaseMetric(
    "missing_purchase",
    states,
    (st) => {
      const r = st.req;
      if (r.unresolvedIngredient) return { kind: "unresolved", reason: "ingredient_unresolved" };
      if (st.missing !== null) return st.missing.isZero() ? { kind: "zero" } : { kind: "need", need: st.missing };
      if (st.confirmed === "one_package") return { kind: "need", need: null };
      const packages = inPackagesOf(r);
      // The known part, less what the pantry has of it.
      if (packages) return st.status === "to_buy" ? { kind: "need", need: { ...packages, plus: st.uncovered } } : { kind: "unresolved", reason: "pantry_quantity_unknown" };
      return { kind: "unresolved", reason: r.unknownReasons.size > 0 ? unknownReason(r) : "pantry_quantity_unknown" };
    },
    selector,
  );

  // The needs without an amount, or with one no product can be compared to («3 pezzi» of what is sold
  // by weight): what one would buy, to show next to them. In no total.
  const possible = purchaseMetric(
    "full_purchase",
    states.flatMap((st) => {
      if (st.req.unresolvedIngredient || st.status === "available" || full.cells.get(st.req.id)?.kind !== "unresolved") return [];
      // Also without an amount: «basilico q.b.» where basil is sold by the pot.
      const otherDimension = selector.candidates(st.req).length === 0 ? selector.soldIn(st.req) : null;
      if (otherDimension) return [{ ...st, req: { ...st.req, dimension: otherDimension, known: ZERO } }];
      return st.req.unknownReasons.size > 0 ? [st] : [];
    }),
    (st) => ({ kind: "need", need: st.req.known.isZero() ? null : st.req.known }),
    selector,
  );

  // Consumption: r × reference price / reference usable quantity, with the
  // product chosen for the full purchase (spec §12.3).
  const consumptionCells = new Map<string, Cell>();
  const determinedExact: Array<{ id: string; exact: D }> = [];
  for (const st of states) {
    const r = st.req;
    if (r.unresolvedIngredient) {
      consumptionCells.set(r.id, { kind: "unresolved", reason: "ingredient_unresolved" });
      continue;
    }
    // «1 rotolo» is used whole; with «una confezione basta» nobody said how much of it.
    if (r.unknownReasons.size > 0 && (!inPackagesOf(r) || st.confirmed === "one_package")) {
      consumptionCells.set(r.id, { kind: "unresolved", reason: unknownReason(r) });
      continue;
    }
    if (r.unknownReasons.size === 0 && (r.known.isZero() || full.selections.get(r.id)?.givenBy)) {
      consumptionCells.set(r.id, { kind: "zero" });
      continue;
    }
    const sel = full.selections.get(r.id);
    if (!sel) {
      const cell = full.cells.get(r.id);
      consumptionCells.set(r.id, { kind: "unresolved", reason: cell?.kind === "unresolved" ? cell.reason : "missing_price" });
      continue;
    }
    const used = sel.assumed ? sel.need! : r.known;
    const exact = used.times(sel.candidate.priced.applied).div(sel.candidate.usableInReq);
    const indicative = isIndicative(sel.candidate.product, sel.candidate.priced.obs) || sel.assumed;
    const cell: Cell = {
      kind: "priced",
      exact,
      cents: indicative ? exact.toDecimalPlaces(0, D.ROUND_HALF_UP).toNumber() : 0,
      indicative,
      fresh: sel.candidate.priced.fresh,
      sourceType: sel.candidate.priced.obs.sourceType,
    };
    consumptionCells.set(r.id, cell);
    if (!indicative && sel.candidate.priced.obs.sourceType !== "reference_estimate") determinedExact.push({ id: r.id, exact });
  }
  // Round the proportional total once, then split it so the rows add up (spec §12.10).
  const split = roundAndDistribute(determinedExact.map((d) => d.exact));
  determinedExact.forEach((d, i) => {
    const cell = consumptionCells.get(d.id) as Extract<Cell, { kind: "priced" }>;
    cell.cents = split.rows[i]!;
  });

  const costs = {
    consumption: summarize("consumption", states, consumptionCells),
    fullPurchase: summarize("full_purchase", states, full.cells),
    missingPurchase: summarize("missing_purchase", states, missing.cells),
  };

  const basisMetric = (b: Budget["basis"]) =>
    b === "consumption" ? costs.consumption : b === "full_purchase" ? costs.fullPurchase : costs.missingPurchase;
  const budget = input.budget ? evaluateBudget(input.budget, basisMetric(input.budget.basis), input.people, input.evaluationMode) : null;

  const extras = {
    extraMin: states.filter((s) => s.extra === "certain").length,
    extraMax: states.filter((s) => s.extra !== "none").length,
  };

  const requirements: Requirement[] = states.map((st) => {
    const r = st.req;
    const cell = consumptionCells.get(r.id)!;
    const giver = full.selections.get(r.id)?.givenBy;
    return {
      requirementId: r.id,
      ingredient: r.ingredientId && r.ingredientName ? { id: r.ingredientId, name: r.ingredientName } : null,
      name: r.name,
      dimension: r.dimension,
      baseUnit: BASE_UNIT[r.dimension],
      lineIds: r.lineIds,
      required: r.hasKnown ? toDecimalString(r.known) : null,
      hasUnknownPart: r.unknownReasons.size > 0 || r.unresolvedIngredient,
      ...(r.unknownReasons.size > 0 ? { unmeasured: unmeasuredOf(r)! } : {}),
      scale: toDecimalString(r.scale),
      allocated: toDecimalString(st.allocated),
      missing: st.missing === null ? null : toDecimalString(st.missing),
      pantry: {
        uncovered: r.hasKnown ? toDecimalString(st.uncovered) : null,
        holds: st.presenceUnknownLotIds.length > 0 && st.confirmed !== "not_enough" ? "unknown" : st.hasPresence ? "known" : "nothing",
      },
      allocations: st.allocations.map((a) => ({ lotId: a.lotId, quantity: toDecimalString(a.quantity), unit: a.unit })),
      presenceUnknownLotIds: st.presenceUnknownLotIds,
      confirmation: st.confirmation,
      status: st.status,
      extra: st.extra,
      consumptionCents: cell.kind === "priced" ? cell.cents : cell.kind === "zero" ? 0 : null,
      consumptionIndicative: cell.kind === "priced" && cell.indicative,
      assumptions: giver ? [...r.assumptions, `${r.name}: escono dagli stessi pezzi comprati per ${giver.name}.`] : r.assumptions,
    };
  });

  const assumptions: string[] = [
    "Valore degli ingredienti usati calcolato con i prezzi della spesa da zero, non con quanto li hai pagati.",
    "Opzione meno costosa tra quelle confrontate: un formato per ingrediente.",
  ];
  if (excluded.some((e) => e.reason === "tap_water")) assumptions.push("Acqua del rubinetto ed energia escluse dal costo degli alimenti.");

  let recheck = now.getTime() + (input.recheckMinutes ?? 15) * 60_000;
  for (const p of [...full.used, ...missing.used]) {
    if (p.obs.validUntil) recheck = Math.min(recheck, Math.max(now.getTime(), Date.parse(p.obs.validUntil)));
    const until = p.obs.promotion?.validUntil;
    if ((p.promoStatus === "applied" || p.offerDay?.kind === "until") && until) recheck = Math.min(recheck, Math.max(now.getTime(), Date.parse(until)));
  }

  return {
    costs,
    budget,
    extras,
    requirements,
    purchaseLines: [...full.lines, ...missing.lines],
    possibleLines: possible.lines,
    excluded,
    unresolvedRequirements: [...costs.consumption.unresolved, ...costs.fullPurchase.unresolved, ...costs.missingPurchase.unresolved],
    assumptions,
    recheckAfter: new Date(recheck).toISOString(),
  };
}
