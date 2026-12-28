import type { ItemProduct, ItemSeen, ItemState, ListPriceChange, PantryGap, PantryHolds, ProposedItem, Quantity, RecalculationChange, ShoppingItem } from "@boh/contracts";
import { D, toDecimalString } from "../decimal.ts";
import { packagesIn } from "../cost/engine.ts";
import { fromBase, toBase } from "../quantity.ts";
import { answerPantry, settlePackages, stateOfItem, withRemoved } from "./pantry-check.ts";
import { asOne, type FoodsNow, foodsOfRequirement, NO_MERGES, readGaps, readRows, together } from "./merged.ts";

export interface ExistingItem {
  id: string;
  origin: "recipe" | "manual" | "restock";
  content: ProposedItem | null;
  checked: boolean;
  state: ItemState;
  topUp: Quantity | null;
  /** «Controlla se basta», and nobody has looked yet. */
  toCheck?: boolean;
  /** The need it was last said for: said again only for a bigger one, or it would come back at every recalculation. */
  checkedFor?: NeedToCheck | null;
  /**
   * What of this row went into a pantry, one entry per «Aggiungi gli acquisti alla dispensa»;
   * missing or empty: never. `here`: the pantry these sums are made with. `quantity` is what was
   * really bought, null when nobody said how much.
   */
  entered?: readonly PantryEntry[];
  /** The row as it is written, when `readRows` gave it the ids of today. */
  stored?: ExistingItem;
  /** Its food was merged into the one it reads as. */
  merged?: boolean;
}

/** What a bought row was needed for when nobody could tell whether it was enough. */
export interface NeedToCheck {
  required: Quantity | null;
  /** How far the pantry went for the meals to come: it can hold less with nothing more to cook. */
  gaps?: readonly PantryGap[];
  /** Some of it had no amount. */
  hasUnknownPart: boolean;
  /** Packages needed, when they were more than the ones bought («1 rotolo», then three). */
  packages?: string;
  /** The needs it is about, when they are not the row's own: two foods merged into one (`readRows`). */
  of?: readonly string[];
}

export interface PantryEntry {
  here: boolean;
  quantity: Quantity | null;
  /** Of a row bought for several foods («tuorlo, uovo») or as another one (hamburger for mince): the one it went in as. */
  as?: string;
}

export type RecalculationOp =
  | { op: "add"; item: ProposedItem }
  /** Unchecked row: its content is replaced. */
  | { op: "update"; itemId: string; item: ProposedItem }
  /** Checked row: the tick and what was bought stay; the new need is recorded (spec §15.3). */
  | { op: "keep_checked"; itemId: string; item: ProposedItem; topUp: Quantity | null; check: Check | null }
  /** Bought row that did its job, nothing left to buy for it: an old top-up goes. */
  | { op: "settle"; itemId: string }
  /** Bought row whose missing part can't be known: everything stays, and the row says to check. Null: the answer is on another row of the same need. */
  | { op: "to_check"; itemId: string; check: Check | null; reserved?: ProposedItem["reserved"] }
  /** Checked row no longer needed: kept in "già acquistato, non più necessario". */
  | { op: "not_needed"; itemId: string }
  /** Unchecked row no longer needed. */
  | { op: "remove"; itemId: string };

/** `open`: to say on the row; false when someone has already looked, for this need or a bigger one. */
export type Check = NeedToCheck & { open: boolean };

export interface RecalculationPlan {
  ops: RecalculationOp[];
  changes: RecalculationChange[];
  manualKept: number;
}

/** The quantity to compare: what is still to buy, else the whole need. */
const amount = (i: ProposedItem | null): Quantity | null => (i ? (i.missing ?? i.required) : null);

function sameQuantity(a: Quantity | null, b: Quantity | null): boolean {
  if (a === null || b === null) return a === b;
  return a.unit === b.unit && new D(a.value).eq(b.value);
}

/** Same product, but a choice was made or taken back since: the row says so, nothing to buy changes. */
const sameChoice = (a: ProposedItem, b: ProposedItem): boolean => {
  const same = (x?: ItemProduct | null, y?: ItemProduct | null) => x?.choice?.outcome === y?.choice?.outcome && x?.choice?.extraCents === y?.choice?.extraCents;
  return same(a.product, b.product) && same(a.pantryCheck?.ifBought.product, b.pantryCheck?.ifBought.product);
};

/** Same price, but the offer behind it ends or starts on another day: the row's note changes, nothing to buy does. */
const sameOfferDay = (a: ProposedItem, b: ProposedItem): boolean => {
  const same = (x?: ItemProduct | null, y?: ItemProduct | null) => x?.offerDay?.kind === y?.offerDay?.kind && x?.offerDay?.date === y?.offerDay?.date;
  return same(a.product, b.product) && same(a.pantryCheck?.ifBought.product, b.pantryCheck?.ifBought.product);
};

/** Kept for the same earlier meals: only the row's note depends on it. */
const sameReserved = (a: ProposedItem, b: ProposedItem): boolean => {
  const said = (i: ProposedItem) => (i.reserved ?? []).map((r) => `${r.mealId} ${new D(r.quantity.value).toString()} ${r.quantity.unit}`).join();
  return said(a) === said(b);
};

/** A row with no product for want of a price, not because of a question or another row's package. A q.b. has one when the store sells it. */
const PRICELESS: ReadonlySet<ProposedItem["uncertainty"]> = new Set(["missing_price", "no_product", "not_in_store", "unavailable", "no_store", "quantity_unknown", "unit_not_convertible"] as const);

/** The price of the row before and after, when it differs. */
function costChange(a: ProposedItem, b: ProposedItem): Pick<RecalculationChange, "cost"> {
  if ([a, b].some((i) => !i.product && !PRICELESS.has(i.uncertainty))) return {};
  const [beforeCents, afterCents] = [a.product?.estimatedCostCents ?? null, b.product?.estimatedCostCents ?? null];
  const indicative = [a, b].some((i) => i.product?.costCents === null);
  return beforeCents === afterCents ? {} : { cost: { beforeCents, afterCents, ...(indicative ? { indicative } : {}) } };
}

/** The words of an amount with no measure («2 rotoli», «q.b.»), in any order. */
const wordsOf = ({ unmeasured: u }: ProposedItem): string =>
  u ? `${u.amounts.map((a) => `${a.unit} ${new D(a.value).toString()} ${a.wholePackage ?? false}`).sort().join()}|${u.toTaste}` : "";

/** The packages a need counts, alone or next to an amount («431 g e 3 rotoli»); null when it counts none. */
function countedIn({ unmeasured }: Pick<ProposedItem, "unmeasured">): string | null {
  const packages = packagesIn(unmeasured);
  return packages && toDecimalString(packages);
}

/** More packages than before; not when nobody counted them. */
const morePackages = (before: string | null | undefined, now: string | null | undefined): boolean => !!now && new D(now).gt(before ?? 0);

function sameContent(a: ProposedItem, b: ProposedItem): boolean {
  return (
    sameQuantity(amount(a), amount(b)) &&
    // A row of before does not have the words: nothing changed for that.
    (!a.unmeasured || countedIn(a) === countedIn(b)) &&
    a.product?.productId === b.product?.productId &&
    a.product?.packages === b.product?.packages &&
    a.product?.costCents === b.product?.costCents &&
    a.product?.estimatedCostCents === b.product?.estimatedCostCents &&
    a.uncertainty === b.uncertainty &&
    a.recipes.map((r) => r.recipeId).join() === b.recipes.map((r) => r.recipeId).join()
  );
}

/** The two questions, or answers, say the same. What the row would cost if bought can change on its own. */
function sameCheck({ pantryCheck: a }: ProposedItem, { pantryCheck: b }: ProposedItem): boolean {
  if (!a || !b) return a === b;
  const [x, y] = [a.ifBought, b.ifBought];
  return (
    a.reason === b.reason &&
    a.answer === b.answer &&
    sameQuantity(a.answeredFor ?? null, b.answeredFor ?? null) &&
    sameQuantity(x.missing, y.missing) &&
    x.uncertainty === y.uncertainty &&
    x.inPackageOf === y.inPackageOf &&
    x.product?.productId === y.product?.productId &&
    x.product?.packages === y.product?.packages &&
    x.product?.costCents === y.product?.costCents &&
    x.product?.estimatedCostCents === y.product?.estimatedCostCents
  );
}

/**
 * The new row with the answer already given, while there is still something to ask. «Da comprare»
 * holds for any amount; «c'è» for what it was said for: with more to cook, it is asked again.
 */
function withAnswer(before: ProposedItem, p: ProposedItem): ProposedItem {
  // Taken off the list by who shops: another amount doesn't change that.
  if (before.removed) return withRemoved(withAnswer(withRemoved(before, false), p), true);
  const { answer, answeredFor = null } = before.pantryCheck ?? {};
  if (!answer || !p.pantryCheck) return p;
  if (answer === "buy") return answerPantry(p, answer);
  return bigger(answeredFor, p.required) || (p.hasUnknownPart && !before.hasUnknownPart) || (!!before.unmeasured && morePackages(countedIn(before), countedIn(p))) ? p : answerPantry(p, answer, answeredFor);
}

/** What the engine asks for, and what the pantry covers, with some meals counted in. */
export interface Need {
  items: ReadonlyArray<Pick<ProposedItem, "key" | "requirementIds" | "required" | "missing" | "hasUnknownPart" | "unmeasured" | "gaps" | "pantryCheck">>;
  /** Names of what the pantry covers. */
  covered: readonly string[];
}

export interface RecalculationOptions {
  /**
   * Rows (by id) that stay as they were, unless what is computed now needs more: those of a recipe
   * that no longer exists, so its need cannot be computed again (calendario.md §8.3).
   */
  frozen?: ReadonlySet<string>;
  /** Names the pantry covers now: a bought row among them did its job, it is not «non più necessario». */
  covered?: readonly string[];
  /**
   * The same need with the meals already past counted in too, by the day they are counted from
   * (`countedFrom` of a row; "" from the first). A day that is missing: no meal went by since.
   */
  withPast?: ReadonlyMap<string, Need>;
  /** Applied with no preview («Fai la spesa» on an open list): rows only past meals needed stay. */
  unseen?: boolean;
  /** The catalogue now: rows written before a merge of two foods, or its undo, are read through it. */
  foods?: FoodsNow;
}

/** «tuorlo, albume»: a row of two needs is covered when both are. */
const isCovered = (name: string, covered: ReadonlySet<string>): boolean => covered.has(name) || name.split(", ").every((n) => covered.has(n));

/**
 * Up to this, in grams, millilitres or pieces, a difference is what rounding a converted amount
 * leaves. Quantities keep six decimals, and a conversion multiplies what they lost: a third of a
 * piece of 3 kg is 999.999 g. So it grows with the need.
 */
const roundingOf = (need: D): D => D.max("0.001", need.times("0.00001"));

/** How much a row asks for, as whoever ticks it sees it. */
export const seenOf = (i: Pick<ShoppingItem, "content" | "quantityText">): ItemSeen => ({
  required: i.content?.required ?? null,
  missing: i.content?.missing ?? null,
  hasUnknownPart: i.content?.hasUnknownPart ?? false,
  // A row of before the words were kept does not say: not the same as one with no packages.
  ...(i.content?.hasUnknownPart && !i.content.unmeasured ? {} : { packages: i.content ? countedIn(i.content) : null }),
  quantityText: i.quantityText,
});

/**
 * Whether a tick put on `seen` holds for `now`: the same amount to buy, which is what a tick
 * counts as bought (`amount`). More would never be asked for again, less would be asked for twice.
 */
export function sameToBuy(seen: ItemSeen, now: ItemSeen): boolean {
  if (seen.hasUnknownPart !== now.hasUnknownPart || (seen.quantityText ?? "") !== (now.quantityText ?? "")) return false;
  const [a, b] = [seen.missing ?? seen.required, now.missing ?? now.required];
  if (!a && !b) return seen.packages === undefined || now.packages === undefined || seen.packages === now.packages;
  if (!a || !b) return false;
  const [x, y] = [toBase(a), toBase(b)];
  return x.dimension === y.dimension && x.value.minus(y.value).abs().lte(roundingOf(D.max(x.value, y.value)));
}

const includesAll = (a: readonly string[], b: readonly string[]) => b.every((x) => a.includes(x));

/**
 * What is still to buy for a row already bought (docs/algoritmi/spesa.md §8.1):
 *
 *     need − this pantry now − what was bought and never went in this pantry
 *
 * What is in the pantry goes down as people cook, so there only the meals from today count. What
 * never went in goes down with no trace: against it the need counts the meals gone by too
 * (`all`), since they ate it. When one can't tell which of the two they ate, and it decides
 * whether anything is missing, or when a quantity is not known, the answer is "unknown": never a
 * number too small, and not zero.
 *
 * `rows`: more than one after two foods were merged, each with its own purchase. `sameMeals`: they
 * were counted for the same ones; otherwise the need with the meals gone by may be too big, and the
 * same holds: "unknown" when it decides.
 *
 * `otherFood`: what was bought is in this pantry under another name. A box for yolks and eggs went in
 * as eggs, so the pantry says the yolks are missing: how many the eggs give is for people to say.
 */
function stillToBuy(rows: readonly ExistingItem[], p: ProposedItem, all: Pick<ProposedItem, "required" | "missing"> | undefined, sameMeals: boolean, otherFood: boolean): Quantity | null | "unknown" {
  // «q.b.» asks for no amount: see `checkFor`.
  if (p.required === null && p.missing === null) return null;
  if (otherFood) return "unknown";
  const entered = rows.flatMap((e) => e.entered ?? []);
  const outside = rows.flatMap((e) => (e.entered?.length ? e.entered.flatMap((x) => (x.here ? [] : [x.quantity])) : [amount(e.content)]));
  // Never in a pantry, and this one holds some without saying how much: as if it held none.
  const ofPantry = (i: Pick<ProposedItem, "required" | "missing">) => i.missing ?? (entered.length ? null : i.required);
  const now = ofPantry(p);
  if (!now) return "unknown";
  const { dimension, value: missing } = toBase(now);
  const rounding = roundingOf(toBase((all ?? p).required ?? now).value);
  const result = (left: D) => (left.gt(rounding) ? fromBase({ dimension, value: left }) : null);
  if (outside.length === 0) return result(missing);
  let bought = new D(0);
  for (const q of outside) {
    const b = q ? toBase(q) : null;
    if (!b || b.dimension !== dimension) return "unknown";
    bought = bought.plus(b.value);
  }
  const withPast = all ? ofPantry(all) : null;
  if (!withPast || toBase(withPast).dimension !== dimension) return "unknown";
  const most = toBase(withPast).value.minus(bought);
  const least = missing.minus(bought);
  if ((entered.some((x) => x.here) || !sameMeals) && most.gt(rounding) && least.lte(rounding)) return "unknown";
  // Never more than what the pantry lacks for the meals to come.
  return result(D.min(missing, most));
}

/**
 * Whether to say «controlla se basta» on a bought row: the missing part is unknown, or some of the
 * need has no amount («spaghetti», «q.b.») while the row was bought for amounts one knew, or it is
 * more packages than were bought («1 rotolo», then three: no amount can say it). The need is
 * the one with the meals gone by, which only grows with new meals: looked at once, it is said again
 * only when there is more to cook, or less in the pantry.
 */
function checkFor(rows: readonly ExistingItem[], p: ProposedItem, unknown: boolean, all: Pick<ProposedItem, "required" | "hasUnknownPart" | "unmeasured">): Check | null {
  const e = rows[0]!;
  // In this pantry, the meals gone by are already taken away.
  const allHere = rows.every((r) => !!r.entered?.length && r.entered.every((x) => x.here));
  const noAmount = p.hasUnknownPart || (all.hasUnknownPart && !allHere);
  // Salt and oil: with no amount to compare, all one can tell is that the pantry has none left.
  const gone = allHere && noAmount && !!p.gaps?.some((g) => g.holds === "nothing");
  const boughtPackages = packagesOfAll(rows.map(packagesBought));
  const needPackages = countedIn(allHere ? p : all);
  const short = boughtPackages !== null && morePackages(boughtPackages, needPackages);
  if (!unknown && !gone && !short && !(noAmount && !rows.some((r) => r.content!.hasUnknownPart))) return null;
  const now: NeedToCheck = { required: all.required, gaps: p.gaps ?? [], hasUnknownPart: all.hasUnknownPart, ...(short ? { packages: needPackages! } : {}) };
  // An answer is about what there was when it was given: until then, the row keeps up.
  const answer = answerOf(rows);
  if (answer && !more(answer, now)) {
    // Kept as it was written, in the words it was given: a merge undone finds it again.
    const own = (e.stored ?? e).checkedFor;
    return own ? { ...own, open: false } : null;
  }
  return { ...now, ...(e.stored && e.stored.content!.key !== e.content!.key ? { of: p.requirementIds } : {}), open: true };
}

/**
 * What somebody already looked at, null when nobody did or a question is still open. Of rows that
 * became one need, each answer is about its own part: together they are about the sum, and a row
 * with nothing to ask was enough for what it was bought for. An answer about all of them (`of`) is
 * the answer.
 */
function answerOf(rows: readonly ExistingItem[]): NeedToCheck | null {
  if (rows.some((r) => r.toCheck)) return null;
  const whole = rows.find((r) => r.checkedFor?.of)?.checkedFor;
  if (whole) return whole;
  if (rows.length === 1) return rows[0]!.checkedFor ?? null;
  if (rows.every((r) => !r.checkedFor) || rows.some((r) => !r.checkedFor && r.topUp)) return null;
  const each = rows.map((r): NeedToCheck => r.checkedFor ?? r.content!);
  const packages = packagesOfAll(rows.map((r) => r.checkedFor?.packages ?? packagesBought(r)));
  return { required: together(each.map((x) => x.required)), gaps: readGaps(each.flatMap((x) => x.gaps ?? [])), hasUnknownPart: each.some((x) => x.hasUnknownPart), ...(packages ? { packages } : {}) };
}

/** Whole ones, as the shop sells them: half a roll was bought as one, and is enough for a whole one too. */
function packagesBought(r: ExistingItem): string | null {
  const needed = countedIn(r.content!);
  // Next to an amount, some of the packages bought are for the amount.
  return needed && toDecimalString(D.max(new D(needed).ceil(), r.content!.required === null ? (r.content!.product?.packages ?? 0) : 0));
}

/** The packages of several rows; null when one does not count them. */
const packagesOfAll = (each: ReadonlyArray<string | null>): string | null =>
  each.some((x) => x === null) ? null : toDecimalString(each.reduce((sum, x) => sum.plus(x!), new D(0)));

function more(before: NeedToCheck, now: NeedToCheck): boolean {
  return (now.hasUnknownPart && !before.hasUnknownPart) || bigger(before.required, now.required) || morePackages(before.packages, now.packages) || (now.gaps ?? []).some((g) => wider(before.gaps?.find((x) => x.requirementId === g.requirementId), g));
}

const HOLDS = ["nothing", "known", "unknown"] as const satisfies readonly PantryHolds[];

/** The pantry goes less far for a need than it did: an amount went, or something with no amount. */
function wider(before: PantryGap | undefined, now: PantryGap): boolean {
  if (now.uncovered && new D(now.uncovered.value).lte(0)) return false;
  return HOLDS.indexOf(now.holds) < HOLDS.indexOf(before?.holds ?? "nothing") || bigger(before?.uncovered ?? null, now.uncovered);
}

/** An amount where there was none is bigger; none now can't be told. */
function bigger(before: Quantity | null, now: Quantity | null): boolean {
  if (!now) return false;
  if (!before) return true;
  const [a, b] = [toBase(before), toBase(now)];
  return a.dimension !== b.dimension || b.value.minus(a.value).gt(roundingOf(b.value));
}

/**
 * Plan a recalculation (spec §15.3): manual and restock rows are untouched, ticks and
 * bought products are never erased, a grown need shows the top-up, a row no
 * longer needed but already bought is kept apart. Pure: the same inputs give
 * the same plan, so preview and apply agree.
 *
 * Two foods merged into one (alimenti.md §3.6) can leave two rows for one need. Those already
 * bought both stay, and both count; one still to buy goes, its amount is in the other. What is
 * missing is said on one of them only.
 */
export function planRecalculation(written: readonly ExistingItem[], proposed: readonly ProposedItem[], options: RecalculationOptions = {}): RecalculationPlan {
  const { frozen = new Set<string>(), covered = [], withPast, unseen = false, foods = NO_MERGES } = options;
  const existing = readRows(written, [...proposed, ...[...(withPast?.values() ?? [])].flatMap((n) => n.items)], foods);
  const ops: RecalculationOp[] = [];
  const changes: RecalculationChange[] = [];
  const rows: ExistingItem[] = [];
  const byKey = new Map<string, ExistingItem[]>();
  let manualKept = 0;
  for (const e of existing) {
    // Manual rows are notes; restock rows came from the pantry when the list was made
    // (frigo.md §8.2): neither is the recipes' to change.
    if (e.origin !== "recipe" || !e.content) {
      if (e.origin === "manual") manualKept++;
      continue;
    }
    rows.push(e);
    byKey.set(e.content.key, [...(byKey.get(e.content.key) ?? []), e]);
  }
  const future: Need = { items: proposed, covered };
  const needOf = (e: ExistingItem): Need => withPast?.get(e.content!.countedFrom ?? "") ?? future;
  /** The row's own need among those; one bought together with more counts for all of it. */
  const ownIn = (need: Need, e: ExistingItem) => need.items.find((i) => i.key === e.content!.key) ?? need.items.find((i) => includesAll(i.requirementIds, e.content!.requirementIds));

  /** A row that is in this pantry as one of its foods, or as what stood in for it, and as which. */
  const wentInAs = (e: ExistingItem) => (e.entered ?? []).flatMap((x) => (x.here && x.as ? [foods.into.get(x.as) ?? x.as] : []));

  /** Taken off the list: in a pantry or not, it stays off, and without a word. */
  const takenOff = (e: ExistingItem) => e.state === "not_needed" && !!e.content!.removed;
  /** What those rows were for. Needs can be grouped in another way («tuorlo, uovo» in one row, then in two). */
  const unwanted = new Set(rows.filter(takenOff).flatMap((e) => e.content!.requirementIds));

  const matched = new Set<string>();
  const proposedKeys = new Set(proposed.map((p) => p.key));
  /** The rows of a need, the one to write on first: bought, then of the food that went, whose words tell what was said before from what is said now. */
  const rowsWith = (key: string): ExistingItem[] => {
    const all = byKey.get(key) ?? [];
    if (all.length < 2) return all;
    // Those of a recipe that is gone are not in what was computed: they stay on their own.
    const live = all.filter((e) => !frozen.has(e.id));
    // Still to buy, the other way round: the row of the food that stayed is already the right one.
    // One taken off the list comes last: the other is still to buy.
    const rank = (e: ExistingItem) => (e.checked ? 0 : 2) + ((e.merged ?? false) === e.checked ? 0 : 1) + (takenOff(e) ? 4 : 0);
    return (live.length ? live : all.slice(0, 1)).sort((a, b) => rank(a) - rank(b));
  };
  /**
   * The row a need is for. One bought for two needs («tuorlo, albume») of which only one is left,
   * because a meal went by, or because it went in the pantry as the other, is still that row: a
   * second one would buy it twice.
   */
  const widerFor = (p: ProposedItem): ExistingItem | undefined =>
    rows.find(
      (e) =>
        e.checked &&
        !proposedKeys.has(e.content!.key) &&
        (wentInAs(e).length > 0 || needOf(e).items.some((i) => i.key === e.content!.key)) &&
        includesAll(e.content!.requirementIds, p.requirementIds),
    );
  /**
   * The needs left of each of those rows. Without a product for both, or with an amount nobody
   * knows, «uovo» and «tuorlo» come apart: the box answers for them together, not for the first only.
   */
  const partsOf = new Map<string, ProposedItem[]>();
  for (const p of proposed) {
    const e = byKey.has(p.key) ? undefined : widerFor(p);
    if (e) partsOf.set(e.id, [...(partsOf.get(e.id) ?? []), p]);
  }
  /** What such a row is needed for with the meals gone by too; undefined when a part is also in another need. */
  const partsIn = (need: Need, e: ExistingItem) => {
    const own = e.content!.requirementIds;
    const touching = need.items.filter((i) => i.requirementIds.some((id) => own.includes(id)));
    return touching.length > 0 && touching.every((i) => includesAll(own, i.requirementIds)) ? asOne(touching) : undefined;
  };

  for (const one of proposed) {
    const same = rowsWith(one.key);
    const wider = same.length ? undefined : widerFor(one);
    // Already answered together with the first of its parts.
    if (wider && matched.has(wider.id)) continue;
    const parts = wider ? partsOf.get(wider.id)! : [one];
    const p = parts.length > 1 ? { ...one, ...asOne(parts), key: wider!.content!.key, name: parts.map((i) => i.name).join(", "), ingredientId: null, product: null, pantryCheck: undefined } : one;
    const [e, ...others] = wider ? [wider] : same;
    if (!e) {
      if (p.requirementIds.length > 0 && p.requirementIds.every((id) => unwanted.has(id))) {
        ops.push({ op: "add", item: withRemoved(p, true) });
        continue;
      }
      ops.push({ op: "add", item: p });
      changes.push({ kind: "add", itemId: null, name: p.name, before: null, after: amount(p) });
      continue;
    }
    for (const r of [e, ...others]) matched.add(r.id);
    // Before the row that takes its place, which may take its key too.
    for (const r of others) if (!r.checked) {
      ops.push({ op: "remove", itemId: r.id });
      if (!takenOff(r)) changes.push({ kind: "remove", itemId: r.id, name: r.content!.name, before: amount(r.content), after: null });
    }
    // Already in a pantry, and whoever took it off doesn't want more of it.
    if (e.checked && takenOff(e)) continue;
    if (e.checked) {
      const bought = [e, ...others.filter((r) => r.checked)];
      const first = bought.reduce((a, b) => ((b.content!.countedFrom ?? "") < (a.content!.countedFrom ?? "") ? b : a));
      // Bought knowing that what the pantry had was not to count on: it is not counted now either.
      const answered = <T extends Pick<ProposedItem, "missing" | "pantryCheck">>(i: T): T =>
        e.content!.pantryCheck?.answer === "buy" && i.pantryCheck ? { ...i, missing: i.pantryCheck.ifBought.missing } : i;
      const now = answered(p);
      const own = ownIn(needOf(first), e);
      const all = own ? answered(own) : parts.length > 1 ? partsIn(needOf(first), e) : undefined;
      const asked = p.requirementIds.flatMap(foodsOfRequirement).map((id) => foods.into.get(id) ?? id);
      // The eggs bought for the yolks are counted for them in the pantry too: nothing to ask.
      const wholes = bought.flatMap((r) => r.content!.product?.boughtAs ?? []).map((x) => foods.into.get(x.ingredientId) ?? x.ingredientId);
      const otherFood = bought.flatMap(wentInAs).some((id) => !asked.includes(id) && !wholes.includes(id));
      // Amounts of two kinds (pieces and grams) are not one number: nobody can tell, and it is not nothing.
      const mixed = !p.required && !p.missing && parts.some((i) => i.required || i.missing);
      const topUp = mixed ? "unknown" : stillToBuy(bought, now, all, bought.every((r) => needOf(r) === needOf(first)), otherFood);
      const check = checkFor(bought, p, topUp === "unknown", all ?? p);
      for (const r of bought.slice(1)) {
        // What is missing is on the first row; when nobody knows, the amount already written stays.
        if (r.topUp ? topUp !== "unknown" : r.toCheck || r.state === "not_needed") ops.push({ op: "settle", itemId: r.id });
        changes.push({ kind: "unchanged_checked", itemId: r.id, name: r.content!.name, before: amount(r.content), after: amount(r.content) });
      }
      if (topUp === "unknown") ops.push({ op: "to_check", itemId: e.id, check, ...(p.reserved ? { reserved: p.reserved } : {}) });
      else ops.push({ op: "keep_checked", itemId: e.id, item: now, topUp, check });
      if (check?.open && (topUp === "unknown" || topUp === null)) changes.push({ kind: "to_check", itemId: e.id, name: p.name, before: amount(e.content), after: null });
      else if (topUp === "unknown") changes.push({ kind: "unchanged_checked", itemId: e.id, name: p.name, before: amount(e.content), after: amount(now) });
      else if (topUp) changes.push({ kind: "top_up", itemId: e.id, name: p.name, before: amount(e.content), after: topUp });
      else changes.push(stays(e, amount(now)));
      continue;
    }
    const next = withAnswer(e.content!, p);
    if (frozen.has(e.id) && !grown(e.content!, next)) continue;
    // Still at home, or still taken off the list: nothing to buy before, nothing now.
    const atHome = e.state === "not_needed" && stateOfItem(next) === "not_needed";
    if (!atHome && (e.state !== stateOfItem(next) || !sameContent(e.content!, next))) {
      ops.push({ op: "update", itemId: e.id, item: next });
      changes.push({ kind: "update", itemId: e.id, name: p.name, before: amount(e.content), after: amount(next), ...costChange(e.content!, next) });
    } else if (!sameContent(e.content!, next) || !sameChoice(e.content!, next) || !sameOfferDay(e.content!, next) || !sameCheck(e.content!, next) || !sameReserved(e.content!, next) || wordsOf(e.content!) !== wordsOf(next) || (e.stored ?? e).content!.key !== p.key || !sameQuantity(amount(p), amountOf(ownIn(needOf(e), e)))) {
      // The same to buy, for other meals: from now on the row counts from today. Or of a food that
      // has another name now. Or only what the question is about moved. Nothing to say.
      ops.push({ op: "update", itemId: e.id, item: next });
    }
  }

  const coveredNow = new Set(covered);
  for (const e of rows) {
    if (matched.has(e.id) || frozen.has(e.id)) continue;
    const { name } = e.content!;
    const need = needOf(e);
    // In the pantry as one of its foods, and nobody needs the others any more: it did its job too.
    const byPantry = isCovered(name, coveredNow) || (wentInAs(e).length > 0 && name.split(", ").some((n) => coveredNow.has(n)));
    // Only meals gone by needed it.
    const byPast = need !== future && !ownIn(future, e) && (ownIn(need, e) !== undefined || isCovered(name, new Set(need.covered)));
    if (e.checked && takenOff(e)) continue;
    if (e.checked) {
      if (byPantry || byPast) {
        // Covered by the pantry, or eaten: nothing is missing, not even what was to top up.
        if (e.topUp || e.toCheck || (byPantry && e.state === "not_needed")) ops.push({ op: "settle", itemId: e.id });
        changes.push(stays(e, amount(e.content)));
      } else if (e.state !== "not_needed") {
        ops.push({ op: "not_needed", itemId: e.id });
        changes.push({ kind: "not_needed", itemId: e.id, name, before: amount(e.content), after: null });
      }
    } else if (!unseen || byPantry || !byPast) {
      ops.push({ op: "remove", itemId: e.id });
      // One already taken off the list goes without a word.
      if (!takenOff(e)) changes.push({ kind: "remove", itemId: e.id, name, before: amount(e.content), after: null });
    }
  }
  return { ops, changes, manualKept };
}

const amountOf = (i: Pick<ProposedItem, "required" | "missing"> | undefined): Quantity | null => i?.missing ?? i?.required ?? null;

/** More is needed than when the row was written, in the same unit. */
function grown(before: ProposedItem, after: ProposedItem): boolean {
  const [a, b] = [amount(before), amount(after)];
  if (!a && !b) return !!before.unmeasured && morePackages(countedIn(before), countedIn(after));
  return !!a && !!b && a.unit === b.unit && new D(b.value).gt(a.value);
}

/** A bought row with nothing more to buy: said only when until now there was. */
const stays = (e: ExistingItem, after: Quantity | null): RecalculationChange =>
  e.topUp
    ? { kind: "top_up_done", itemId: e.id, name: e.content!.name, before: e.topUp, after: null }
    : { kind: "unchanged_checked", itemId: e.id, name: e.content!.name, before: amount(e.content), after };

/**
 * Of a recalculation with the same recipes, only what new prices change (docs/algoritmi/spesa.md
 * A.9): the product of rows still to buy, for the same need. No row comes, goes or asks for another
 * amount, so it can be done in the middle of the shopping. A row whose need moved too (the pantry
 * did, or a meal went by) is left whole for «Ricalcola»: its new product is for another amount. So
 * are those in the same package: one alone would count on a package that is no longer enough.
 * `complete`: nothing was left out.
 */
export function onlyPrices(written: readonly ExistingItem[], { ops }: Pick<RecalculationPlan, "ops">): { ops: RecalculationOp[]; changes: ListPriceChange[]; complete: boolean } {
  const rows = new Map(written.map((r) => [r.id, r]));
  const taken: Array<{ itemId: string; before: ProposedItem; item: ProposedItem }> = [];
  const left = new Set<string>();
  // Who was bought counting on the package of another row: that one can cost more or less, not become another.
  const boughtInside = new Set(written.flatMap((r) => (r.checked && r.content ? packageKeys(r.content).slice(1) : [])));
  const leave = (...items: Array<ProposedItem | null | undefined>) => items.forEach((i) => i && packageKeys(i).forEach((k) => left.add(k)));
  for (const op of ops) {
    const row = "itemId" in op ? rows.get(op.itemId) : undefined;
    const before = row?.content;
    // Bought: it keeps its price, and a recalculation always has something to say about it.
    if (row?.checked && !("topUp" in op && op.topUp)) continue;
    if (op.op !== "update") leave(before, op.op === "add" ? op.item : null);
    else if (!before || row.state !== stateOfItem(op.item) || !sameNeed(before, op.item)) leave(before, op.item);
    else if (boughtInside.has(before.key) && (before.product?.productId !== op.item.product?.productId || before.product?.packages !== op.item.product?.packages)) leave(before, op.item);
    else taken.push({ itemId: op.itemId, before, item: op.item });
  }
  // Leaving one out can leave out who shares its package, and so on.
  for (let i = 0; i < taken.length; ) {
    const { before, item } = taken[i]!;
    if (![before, item].some((x) => packageKeys(x).some((k) => left.has(k)))) i++;
    else {
      leave(before, item);
      taken.splice(i, 1);
      i = 0;
    }
  }
  const next = new Map(
    taken.map(({ itemId, before, item: { product, uncertainty, pantryCheck } }) => [itemId, { ...before, product, uncertainty, ...(pantryCheck ? { pantryCheck } : {}) } satisfies ProposedItem]),
  );
  // Said as the list shows them: a package can be on the row of who counts on it.
  const shown = settlePackages(written);
  const after = settlePackages(written.map((r) => ({ ...r, content: next.get(r.id) ?? r.content })));
  const changes = shown.flatMap((r, i): ListPriceChange[] => {
    const [a, b] = [r.content, after[i]!.content];
    if (!a || !b || r.checked || r.state !== "needed") return [];
    const { cost } = costChange(a, b);
    const product = a.product && b.product && a.product.productId !== b.product.productId ? `${b.product.name}, ${b.product.packageLabel}` : null;
    if (!cost && !product) return [];
    const same = { beforeCents: a.product?.estimatedCostCents ?? null, afterCents: b.product?.estimatedCostCents ?? null };
    return [{ itemId: r.id, name: b.name, ...(cost ?? same), ...(product ? { product } : {}) }];
  });
  return { ops: [...next].map(([itemId, item]) => ({ op: "update", itemId, item })), changes, complete: left.size === 0 };
}

/**
 * Of a recalculation with the same recipes, how many rows ask for something else: they come or go,
 * another amount, another question, more or less to top up. Prices and products don't count, nor
 * does what the preview would not show.
 */
export function needsMoved(written: readonly ExistingItem[], { ops, changes }: Pick<RecalculationPlan, "ops" | "changes">): number {
  const shown = new Set(changes.flatMap((c) => (c.itemId && c.kind !== "unchanged_checked" ? [c.itemId] : [])));
  const rows = new Map(written.map((r) => [r.id, r]));
  const seen = (content: ProposedItem) => seenOf({ content, quantityText: null });
  const moved = new Set<string>();
  let added = 0;
  for (const op of ops) {
    if (op.op === "add") {
      added++;
      continue;
    }
    const row = rows.get(op.itemId);
    const before = row?.content;
    if (!before || !shown.has(op.itemId)) continue;
    const same =
      op.op === "update"
        ? row.state === stateOfItem(op.item) && sameToBuy(seen(before), seen(op.item)) && before.pantryCheck?.reason === op.item.pantryCheck?.reason && before.pantryCheck?.answer === op.item.pantryCheck?.answer
        : op.op === "keep_checked"
          ? row.state === "needed" && sameQuantity(row.topUp, op.topUp) && !!row.toCheck === !!op.check?.open
          : op.op === "to_check"
            ? !!row.toCheck || !op.check?.open
            : op.op === "settle" && !row.topUp && !row.toCheck;
    if (!same) moved.add(op.itemId);
  }
  return moved.size + added;
}

/** The row, and the one whose package it is in. */
const packageKeys = (i: ProposedItem): string[] => [i.key, ...(i.pantryCheck?.ifBought.inPackageOf ? [i.pantryCheck.ifBought.inPackageOf] : [])];

/** The same thing to buy, asked the same way, in a package of its own or of the same row as before. */
function sameNeed(a: ProposedItem, b: ProposedItem): boolean {
  const seen = (content: ProposedItem) => seenOf({ content, quantityText: null });
  const [x, y] = [a.pantryCheck, b.pantryCheck];
  return (
    a.requirementIds.length === b.requirementIds.length &&
    includesAll(a.requirementIds, b.requirementIds) &&
    sameToBuy(seen(a), seen(b)) &&
    (a.uncertainty === "in_other_package") === (b.uncertainty === "in_other_package") &&
    x?.reason === y?.reason &&
    x?.answer === y?.answer &&
    x?.ifBought.inPackageOf === y?.ifBought.inPackageOf &&
    sameQuantity(x?.ifBought.missing ?? null, y?.ifBought.missing ?? null)
  );
}
