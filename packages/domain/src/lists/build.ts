import type {
  Department,
  ItemRecipeRef,
  ItemUncertainty,
  PantryGap,
  ProposedItem,
  PurchaseLine,
  Quantity,
  Requirement,
  UnresolvedRequirement,
} from "@boh/contracts";
import { DEPARTMENT_ORDER } from "@boh/contracts";
import { D, toDecimalString } from "../decimal.ts";
import { unitByKey } from "../units.ts";

/** How a recipe line writes its amount, for the word of a need counted in pieces. */
export interface LineUnit {
  ingredientId: string | null;
  quantityMax: string | null;
  unit: string | null;
  unitText: string | null;
}

/** A conversion of a food from a word to pieces: «aglio, 1 spicchio = 0.1 piece». */
export interface PieceConversion {
  ingredientId: string | null;
  fromUnitText: string | null;
  toUnit: string;
  factor: string;
}

/** The part of an engine result a shopping list is built from. */
export interface ListSource {
  requirements: Requirement[];
  purchaseLines: PurchaseLine[];
  missingUnresolved: UnresolvedRequirement[];
  /**
   * What one would buy for a need without an amount («q.b.», «un po'»): one package, as in the cost
   * detail of a recipe. Shown as an estimate on its row, never in the certain total.
   */
  possibleLines?: PurchaseLine[];
}

export interface ListBuildContext {
  /** Which recipe each recipe line belongs to, for "per: Carbonara, Amatriciana". */
  lineRecipe: ReadonlyMap<string, ItemRecipeRef>;
  departmentOfIngredient: (ingredientId: string | null) => Department;
  /** By line id: how each line writes its amount, and the foods' conversions, for `countUnit`. */
  lineUnit?: ReadonlyMap<string, LineUnit>;
  conversions?: readonly PieceConversion[];
  /** Without a store there are no products: rows say so instead of "missing price". */
  hasStore: boolean;
}

export interface BuiltList {
  items: ProposedItem[];
  /** Requirement names fully covered by the pantry (not listed). */
  coveredByPantry: string[];
}

const countUnitIn = (reqs: Requirement[], ctx: ListBuildContext): Pick<ProposedItem, "countUnit"> => {
  const countUnit = countUnitOf(reqs, ctx);
  return countUnit ? { countUnit } : {};
};

/** One package of a possible line: the line may hold more needs of the same product, each one package. */
const onePackCents = (line: PurchaseLine): number => Math.round(line.estimatedCostCents / line.packages);

const keyOf = (requirementIds: readonly string[]) => [...requirementIds].sort().join("|");

function recipesOf(reqs: Requirement[], ctx: ListBuildContext): ItemRecipeRef[] {
  const out = new Map<string, ItemRecipeRef>();
  for (const r of reqs) for (const lineId of r.lineIds) {
    const ref = ctx.lineRecipe.get(lineId);
    if (ref && !out.has(ref.recipeId)) out.set(ref.recipeId, ref);
  }
  return [...out.values()];
}

/**
 * The word a need in pieces is said in (docs/decisions.md, «Lista: dosi scritte e pezzi interi»): «7
 * spicchi», not «0,7 pz» of garlic counted in heads. Only when every line with an amount writes the
 * same word of a piece, and the food converts it to pieces; «pezzo» itself, or two words, say nothing.
 */
export function countUnitOf(reqs: readonly Requirement[], ctx: Pick<ListBuildContext, "lineUnit" | "conversions">): ProposedItem["countUnit"] {
  if (reqs.length !== 1 || reqs[0]!.baseUnit !== "piece" || !ctx.lineUnit || !ctx.conversions) return undefined;
  const lines = reqs[0]!.lineIds.flatMap((id) => ctx.lineUnit!.get(id) ?? []).filter((l) => l.quantityMax !== null);
  const words = new Set(lines.map((l) => (l.unit ? `unit:${l.unit}` : (l.unitText ?? ""))));
  const [word] = [...words];
  if (words.size !== 1 || !word || word.startsWith("unit:") || word === "pezzo" || unitByKey(word)?.kind !== "pezzo") return undefined;
  const foods = new Set(lines.map((l) => l.ingredientId));
  const factors = new Set(
    [...foods].map((food) => ctx.conversions!.find((c) => c.ingredientId === food && food !== null && c.fromUnitText === word && c.toUnit === "piece")?.factor ?? null),
  );
  const [pieces] = [...factors];
  return factors.size === 1 && pieces && new D(pieces).gt(0) ? { unit: word, pieces: toDecimalString(new D(pieces)) } : undefined;
}

/** Sum quantities only when they share one unit; otherwise the total is not shown as one number. */
function sumSameUnit(qs: Array<Quantity | null>): Quantity | null {
  if (qs.length === 0 || qs.some((q) => q === null)) return null;
  const unit = qs[0]!.unit;
  if (qs.some((q) => q!.unit !== unit)) return null;
  return { value: toDecimalString(qs.reduce((acc, q) => acc.plus(q!.value), new D(0))), unit };
}

/** What a row asks for in words, when it is for one need: two foods' «1 rotolo» are not one amount. */
const unmeasuredIn = (reqs: Requirement[]): Pick<ProposedItem, "unmeasured"> => (reqs.length === 1 && reqs[0]!.unmeasured ? { unmeasured: reqs[0]!.unmeasured } : {});

const gapOf = ({ requirementId, baseUnit: unit, pantry }: Requirement): PantryGap[] =>
  pantry ? [{ requirementId, uncovered: pantry.uncovered === null ? null : { value: pantry.uncovered, unit }, holds: pantry.holds }] : [];

function uncertaintyFor(req: Requirement, unresolved: Map<string, UnresolvedRequirement["reason"]>, ctx: ListBuildContext): ItemUncertainty | null {
  const reason = unresolved.get(req.requirementId);
  if (!reason) return null;
  if ((reason === "no_product" || reason === "not_in_store" || reason === "missing_price") && !ctx.hasStore) return "no_store";
  return reason;
}

/** The product of a purchase line as a row carries it. */
const productOf = (line: PurchaseLine): NonNullable<ProposedItem["product"]> => ({
  productId: line.productId,
  name: line.productName,
  brand: line.brand,
  packageLabel: line.packageLabel,
  packages: line.packages,
  purchased: line.purchased,
  leftover: line.leftover,
  costCents: line.costCents,
  estimatedCostCents: line.estimatedCostCents,
  observedAt: line.observedAt,
  sourceType: line.sourceType,
  fresh: line.fresh,
  // The licence credit travels with the price into the list (ODbL).
  ...(line.attribution ? { attribution: line.attribution } : {}),
  ...(line.choice ? { choice: line.choice } : {}),
  ...(line.offerDay ? { offerDay: line.offerDay } : {}),
  ...(line.substitutes ? { substitutes: line.substitutes } : {}),
  ...(line.boughtAs ? { boughtAs: line.boughtAs } : {}),
});

/**
 * Shopping rows from one engine run over all the list's recipes (spec §15.1):
 * needs were aggregated before the pantry and the packages (fixture C), so a
 * product shared by several requirements is one row, bought once.
 */
export function buildListItems(source: ListSource, ctx: ListBuildContext): BuiltList {
  const byId = new Map(source.requirements.map((r) => [r.requirementId, r]));
  const unresolved = new Map(source.missingUnresolved.map((u) => [u.requirementId, u.reason]));
  const needing = source.requirements.filter((r) => r.status !== "available");
  const covered = new Set<string>();
  const items: ProposedItem[] = [];

  for (const line of source.purchaseLines) {
    if (line.metric !== "missing_purchase") continue;
    const reqs = line.requirementIds.map((id) => byId.get(id)).filter((r): r is Requirement => r !== undefined && r.status !== "available");
    if (reqs.length === 0) continue;
    for (const r of reqs) covered.add(r.requirementId);
    const first = reqs[0]!;
    items.push({
      key: keyOf(reqs.map((r) => r.requirementId)),
      requirementIds: reqs.map((r) => r.requirementId).sort(),
      ingredientId: reqs.length === 1 ? first.ingredient?.id ?? null : null,
      name: reqs.map((r) => r.name).join(", "),
      department: ctx.departmentOfIngredient(first.ingredient?.id ?? null),
      required: sumSameUnit(reqs.map((r) => (r.required !== null ? { value: r.required, unit: r.baseUnit } : null))),
      missing: reqs.length === 1 && first.missing !== null ? { value: first.missing, unit: first.baseUnit } : line.packagesAssumed && reqs.every((r) => r.required === null) ? null : line.needed,
      hasUnknownPart: reqs.some((r) => r.hasUnknownPart),
      ...unmeasuredIn(reqs),
      gaps: reqs.flatMap(gapOf),
      product: productOf(line),
      uncertainty: line.variableWeight ? "variable_weight" : line.indicativeSource ? "indicative_source" : line.packagesAssumed ? "package_assumed" : line.availability === "unavailable" ? "unavailable" : null,
      recipes: recipesOf(reqs, ctx),
      ...countUnitIn(reqs, ctx),
    });
  }

  // One package of what has no amount (PR #203: the same as the cost detail of a recipe). Always «circa»:
  // nobody said how much of it is needed, so the price is never certain and never in the certain total.
  const possible = new Map<string, PurchaseLine>();
  for (const line of source.possibleLines ?? []) for (const id of line.requirementIds) if (!possible.has(id)) possible.set(id, line);

  for (const r of needing) {
    if (covered.has(r.requirementId)) continue;
    // A food that may be at home asks first («C'è?»): a package is counted only when it surely has to be bought.
    const onePack = r.extra === "certain" ? possible.get(r.requirementId) : undefined;
    items.push({
      key: keyOf([r.requirementId]),
      requirementIds: [r.requirementId],
      ingredientId: r.ingredient?.id ?? null,
      name: r.name,
      department: ctx.departmentOfIngredient(r.ingredient?.id ?? null),
      required: r.required !== null ? { value: r.required, unit: r.baseUnit } : null,
      missing: r.missing !== null ? { value: r.missing, unit: r.baseUnit } : null,
      hasUnknownPart: r.hasUnknownPart,
      ...unmeasuredIn([r]),
      gaps: gapOf(r),
      product: onePack ? { ...productOf(onePack), packages: 1, purchased: onePack.packages === 1 ? onePack.purchased : onePack.usable, leftover: null, costCents: null, estimatedCostCents: onePackCents(onePack) } : null,
      uncertainty: uncertaintyFor(r, unresolved, ctx) ?? (r.status === "to_confirm" ? (r.presenceUnknownLotIds.length ? "pantry_quantity_unknown" : "quantity_unknown") : null),
      recipes: recipesOf([r], ctx),
      ...countUnitIn([r], ctx),
    });
  }

  const order = (d: Department) => DEPARTMENT_ORDER.indexOf(d);
  items.sort((a, b) => order(a.department) - order(b.department) || a.name.localeCompare(b.name, "it") || a.key.localeCompare(b.key));
  const coveredByPantry = source.requirements.filter((r) => r.status === "available").map((r) => r.name);
  return { items, coveredByPantry };
}

/**
 * Determined cost still to buy, and how many rows have none (spec §12.8: no zero for unknown).
 * Apart, the same with the indicative prices too: shown with «circa», it never makes a total complete. A
 * row in another one's package has its price there. The rows as `settlePackages` gives them.
 */
export function listTotals(items: Array<{ content: ProposedItem | null; checked: boolean; state: "needed" | "not_needed" }>, hasStore: boolean) {
  if (!hasStore) {
    const rows = items.filter((i) => i.content && i.state === "needed").length;
    return { knownCents: null, undeterminedRows: rows, estimatedCents: null, unpricedRows: rows, complete: false };
  }
  let known = 0;
  let undetermined = 0;
  let estimated = 0;
  let unpriced = 0;
  for (const i of items) {
    if (!i.content || i.state !== "needed" || i.content.uncertainty === "in_other_package") continue;
    const product = i.content.product;
    const cost = product?.costCents ?? null;
    if (cost === null) undetermined++;
    else known += cost;
    if (!product) unpriced++;
    else estimated += cost ?? product.estimatedCostCents;
  }
  return { knownCents: known, undeterminedRows: undetermined, estimatedCents: estimated, unpricedRows: unpriced, complete: undetermined === 0 };
}
