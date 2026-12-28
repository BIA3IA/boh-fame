import type { ItemPantryCheck, ItemProduct, ItemState, PantryAnswer, ProposedItem, Quantity, Requirement, SufficiencyConfirmation } from "@boh/contracts";
import { computeQuote, packagesIn, packagesNeeded, type EngineInput } from "../cost/engine.ts";
import { D, toDecimalString } from "../decimal.ts";

/**
 * «Forse ce l'hai»: the pantry has some of what a recipe needs, but nobody knows whether it is
 * enough (no amount, a «q.b.») or still good (past its usual life). The list neither counts on it
 * nor buys it: whoever shops says which (docs/algoritmi/spesa.md §4.3, frigo.md §8.2).
 */

/** The amounts known in the pantry reach all the need whose amount is known. */
const amountsReach = ({ pantry }: Requirement): boolean => !pantry?.uncovered || new D(pantry.uncovered).lte(0);

/** Part of the need has no amount («q.b.»), there is some of it, and the rest is covered. */
const heldButVague = (r: Requirement): boolean => r.hasUnknownPart && (r.pantry?.holds ?? "nothing") !== "nothing" && amountsReach(r);

/**
 * The needs only a person can settle. One already answered in the list's own inputs is not asked
 * again, nor one that known amounts surely don't reach: «c'è» would drop what is missing.
 */
export const pantryDoubts = (requirements: readonly Requirement[]): Requirement[] =>
  requirements.filter(
    (r) =>
      r.status === "to_confirm" &&
      r.ingredient !== null &&
      !r.confirmation?.valid &&
      (r.presenceUnknownLotIds.length > 0 || heldButVague(r)),
  );

/**
 * The lots past their usual life become «there, who knows», so that somebody looks at them: only
 * where, at the amount written, they and the others cover the need. Where they don't, they count for
 * what they are: the rest is to buy anyway, and an answer about the lot can't say otherwise.
 */
export function doubtOldFood(engine: EngineInput, pastLotIds: ReadonlySet<string>): EngineInput {
  const old = new Set((engine.lots ?? []).filter((l) => l.state === "known" && pastLotIds.has(l.lotId)).map((l) => l.lotId));
  if (old.size === 0) return engine;
  const doubting = (ids: ReadonlySet<string>): EngineInput => ({
    ...engine,
    lots: engine.lots!.map((l) => (ids.has(l.lotId) ? { ...l, state: "present_unknown" as const, quantity: null } : l)),
  });
  const covered = (r: Requirement) => r.status === "available" || heldButVague(r);
  const short = new Set(computeQuote(engine).requirements.flatMap((r) => (covered(r) ? [] : [r.requirementId])));
  const all = doubting(old);
  if (short.size === 0) return all;
  // A lot more than one need may use is doubted only if none of them is short.
  for (const r of computeQuote(all).requirements) if (short.has(r.requirementId)) for (const id of r.presenceUnknownLotIds) old.delete(id);
  return doubting(old);
}

/** What to tell the engine to know what those needs would cost if bought: no amount asks for one package, «2 rotoli» for two. */
export const asIfBought = (doubts: readonly Requirement[]): SufficiencyConfirmation[] =>
  doubts.map((r) => {
    const packages = packagesNeeded(r);
    return { requirementId: r.requirementId, kind: r.hasUnknownPart && !packagesIn(r.unmeasured) ? "one_package" : "not_enough", requiredQuantity: r.required, scale: r.scale, packages };
  });

type IfBought = ItemPantryCheck["ifBought"];

/** What `all` has more than `part`, two purchases of the same product; null when that is nothing. */
function morePackages(all: ItemProduct, part: ItemProduct): ItemProduct | null {
  const packages = all.packages - part.packages;
  if (packages <= 0) return null;
  const purchased = { ...all.purchased, value: toDecimalString(new D(all.purchased.value).minus(part.purchased.value)) };
  const costCents = all.costCents === null || part.costCents === null ? null : Math.max(all.costCents - part.costCents, 0);
  return { ...all, packages, purchased, costCents, estimatedCostCents: Math.max(all.estimatedCostCents - part.estimatedCostCents, 0) };
}

/**
 * One package bought for several needs, at least one of them in doubt (`asked`, in the order of the
 * list): who has it and its price. It is on one row only: the one that buys it anyway, if any, or the
 * first in doubt, which also gets the packages needed on top of the other row's.
 */
function shareOut(row: ProposedItem, asked: readonly ProposedItem[], items: readonly ProposedItem[]): Map<string, Omit<IfBought, "missing">> {
  const others = items.filter((i) => !asked.includes(i) && i.requirementIds.some((id) => row.requirementIds.includes(id)));
  const inPackageOf = (key: string) => ({ product: null, uncertainty: "in_other_package" as const, inPackageOf: key });
  const first = asked[0]!;
  const withFirst = (product: ItemProduct) => new Map(asked.map((i) => [i.key, i === first ? { product, uncertainty: row.uncertainty } : inPackageOf(first.key)]));
  if (others.length === 0) return withFirst(row.product!);
  const [other] = others;
  if (others.length > 1 || other!.product?.productId !== row.product!.productId) {
    // Together they would be another purchase than the one already in the list: its price is not known here.
    return new Map(asked.map((i) => [i.key, { product: null, uncertainty: "missing_price" as const }]));
  }
  const more = morePackages(row.product!, other!.product);
  return more ? withFirst(more) : new Map(asked.map((i) => [i.key, inPackageOf(other!.key)]));
}

/**
 * The rows with their question. `bought`: the needs and the rows of the same engine run with
 * `asIfBought`. There one package may serve this need and another row too: see `shareOut`.
 */
export function withPantryChecks(
  items: readonly ProposedItem[],
  doubts: readonly Requirement[],
  bought: { items: readonly ProposedItem[]; requirements: readonly Requirement[] },
  { pastLotIds, hasStore }: { pastLotIds: ReadonlySet<string>; hasStore: boolean },
): ProposedItem[] {
  const byId = new Map(doubts.map((r) => [r.requirementId, r]));
  const doubtOf = (i: ProposedItem) => (i.requirementIds.length === 1 ? byId.get(i.requirementIds[0]!) : undefined);
  const shared = new Map(
    bought.items.flatMap((row) => {
      const asked = row.product && row.requirementIds.length > 1 ? items.filter((i) => doubtOf(i) && row.requirementIds.includes(i.key)) : [];
      return asked.length ? [...shareOut(row, asked, items)] : [];
    }),
  );
  return items.map((item) => {
    const r = doubtOf(item);
    if (!r) return item;
    const own = bought.items.find((i) => i.key === item.key);
    const need = bought.requirements.find((x) => x.requirementId === r.requirementId);
    const missing = own ? own.missing : need?.missing ? { value: need.missing, unit: need.baseUnit } : null;
    const past = r.presenceUnknownLotIds.length > 0 && r.presenceUnknownLotIds.every((id) => pastLotIds.has(id));
    const purchase = own ? { product: own.product, uncertainty: own.uncertainty } : (shared.get(item.key) ?? { product: null, uncertainty: hasStore ? ("missing_price" as const) : ("no_store" as const) });
    return { ...item, pantryCheck: { reason: past ? "past_usual_life" : "unknown_quantity", ifBought: { missing, ...purchase } } };
  });
}

/**
 * The rows as they are to show: «in the package of another row» is true only while that row buys it.
 * When it doesn't («c'è», taken off the list, or nobody has said yet), the first row that counted on it has the package.
 */
export function settlePackages<T extends Row>(rows: readonly T[]): T[] {
  const buyer = new Map<string, string>();
  return rows.map((row) => {
    const { content } = row;
    const key = content?.pantryCheck?.ifBought.inPackageOf;
    if (!content || !key || content.uncertainty !== "in_other_package" || row.state !== "needed") return row;
    const holder = rows.find((x) => x.content?.key === key);
    if ((holder?.state === "needed" && holder.content!.product) || (buyer.has(key) && buyer.get(key) !== content.key)) return row;
    // A row taken off the list still has its own purchase written.
    const spare = holder?.content?.pantryCheck?.ifBought ?? (holder?.content?.removed ? holder.content : undefined);
    if (!spare?.product) return { ...row, content: { ...content, uncertainty: "missing_price" as const } };
    buyer.set(key, content.key);
    return { ...row, content: { ...content, product: spare.product, uncertainty: spare.uncertainty } };
  });
}

/** One package serves this row and another: neither can become another product on its own. */
export const sharesPackage = (item: ProposedItem, rows: readonly { content: ProposedItem | null }[]): boolean =>
  !!item.pantryCheck?.ifBought.inPackageOf || rows.some((r) => r.content?.pantryCheck?.ifBought.inPackageOf === item.key);

/** The row once answered. `answeredFor`: the need the answer was given for. The other answer is still one tap away. */
export function answerPantry(item: ProposedItem, answer: PantryAnswer, answeredFor: Quantity | null = item.required): ProposedItem {
  const check = item.pantryCheck;
  if (!check) return item;
  const { missing, product, uncertainty } = check.ifBought;
  const row = answer === "buy" ? { missing, product, uncertainty } : { missing: null, product: null, uncertainty: "pantry_quantity_unknown" as const };
  return { ...item, ...row, pantryCheck: { ...check, answer, answeredFor } };
}

/** «C'è» and «Togli dalla lista» take the row off what is to buy. */
export const stateOfItem = (item: Pick<ProposedItem, "pantryCheck" | "removed">): ItemState => (item.removed || item.pantryCheck?.answer === "have" ? "not_needed" : "needed");

type Row = { content: ProposedItem | null; state: ItemState };

/** Nobody has answered yet. A ticked row was bought: whoever shows it leaves those out. */
export const isPantryQuestion = (i: Row): boolean => i.state === "needed" && !!i.content?.pantryCheck && !i.content.pantryCheck.answer;

/** Somebody said it is at home, and nobody has bought it since. */
export const isAtHome = (i: Row & { checked: boolean }): boolean => !i.checked && i.state === "not_needed" && i.content?.pantryCheck?.answer === "have" && !i.content.removed;

/** «Togli dalla lista» on what a recipe asks for, and nobody has bought it since. */
export const isRemoved = (i: Row & { checked: boolean }): boolean => !i.checked && i.state === "not_needed" && !!i.content?.removed;

/** The row taken off the list, or put back as it was. */
export function withRemoved(item: ProposedItem, removed: boolean): ProposedItem {
  const { removed: _, ...rest } = item;
  return removed ? { ...rest, removed: true } : rest;
}

/** What a tick makes of a row that was not to buy: somebody bought it all the same. Null when it was to buy already. */
export function boughtAnyway(i: Row & { checked: boolean }): ProposedItem | null {
  if (!i.content || i.checked) return null;
  if (isAtHome(i)) return answerPantry(i.content, "buy");
  return isRemoved(i) ? withRemoved(i.content, false) : null;
}
