import type { ItemState, PantryGap, PantryHolds, ProposedItem, Quantity, RecalculationChange } from "@boh/contracts";
import { D } from "../decimal.ts";
import { fromBase, toBase } from "../quantity.ts";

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
}

/** What a bought row was needed for when nobody could tell whether it was enough. */
export interface NeedToCheck {
  required: Quantity | null;
  /** How far the pantry went for the meals to come: it can hold less with nothing more to cook. */
  gaps?: readonly PantryGap[];
  /** Some of it had no amount. */
  hasUnknownPart: boolean;
}

export interface PantryEntry {
  here: boolean;
  quantity: Quantity | null;
}

export type RecalculationOp =
  | { op: "add"; item: ProposedItem }
  /** Unchecked row: its content is replaced. */
  | { op: "update"; itemId: string; item: ProposedItem }
  /** Checked row: the tick and what was bought stay; the new need is recorded (spec §15.3). */
  | { op: "keep_checked"; itemId: string; item: ProposedItem; topUp: Quantity | null; check: Check | null }
  /** Bought row that did its job, nothing left to buy for it: an old top-up goes. */
  | { op: "settle"; itemId: string }
  /** Bought row whose missing part can't be known: everything stays, and the row says to check. */
  | { op: "to_check"; itemId: string; check: Check }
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

function sameContent(a: ProposedItem, b: ProposedItem): boolean {
  return (
    sameQuantity(amount(a), amount(b)) &&
    a.product?.productId === b.product?.productId &&
    a.product?.packages === b.product?.packages &&
    a.product?.costCents === b.product?.costCents &&
    a.uncertainty === b.uncertainty &&
    a.recipes.map((r) => r.recipeId).join() === b.recipes.map((r) => r.recipeId).join()
  );
}

/** What the engine asks for, and what the pantry covers, with some meals counted in. */
export interface Need {
  items: ReadonlyArray<Pick<ProposedItem, "key" | "requirementIds" | "required" | "missing" | "hasUnknownPart">>;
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
}

/** «tuorlo, albume»: a row of two needs is covered when both are. */
const isCovered = (name: string, covered: ReadonlySet<string>): boolean => covered.has(name) || name.split(", ").every((n) => covered.has(n));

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
 */
function stillToBuy(e: ExistingItem, p: ProposedItem, all: Pick<ProposedItem, "required" | "missing"> | undefined): Quantity | null | "unknown" {
  // «q.b.» asks for no amount: see `checkFor`.
  if (p.required === null && p.missing === null) return null;
  const entered = e.entered ?? [];
  const outside = entered.length ? entered.flatMap((x) => (x.here ? [] : [x.quantity])) : [amount(e.content)];
  // Never in a pantry, and this one holds some without saying how much: as if it held none.
  const ofPantry = (i: Pick<ProposedItem, "required" | "missing">) => i.missing ?? (entered.length ? null : i.required);
  const now = ofPantry(p);
  if (!now) return "unknown";
  const { dimension, value: missing } = toBase(now);
  const result = (left: D) => (left.gt(0) ? fromBase({ dimension, value: left }) : null);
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
  if (outside.length < entered.length && most.gt(0) && least.lte(0)) return "unknown";
  // Never more than what the pantry lacks for the meals to come.
  return result(D.min(missing, most));
}

/**
 * Whether to say «controlla se basta» on a bought row: the missing part is unknown, or some of the
 * need has no amount («spaghetti», «q.b.») while the row was bought for amounts one knew. The need is
 * the one with the meals gone by, which only grows with new meals: looked at once, it is said again
 * only when there is more to cook, or less in the pantry.
 */
function checkFor(e: ExistingItem, p: ProposedItem, unknown: boolean, all: Pick<ProposedItem, "required" | "hasUnknownPart">): Check | null {
  // In this pantry, the meals gone by are already taken away.
  const allHere = !!e.entered?.length && e.entered.every((x) => x.here);
  const noAmount = p.hasUnknownPart || (all.hasUnknownPart && !allHere);
  // Salt and oil: with no amount to compare, all one can tell is that the pantry has none left.
  const gone = allHere && noAmount && !!p.gaps?.some((g) => g.holds === "nothing");
  if (!unknown && !gone && !(noAmount && !e.content!.hasUnknownPart)) return null;
  const now: NeedToCheck = { required: all.required, gaps: p.gaps ?? [], hasUnknownPart: all.hasUnknownPart };
  // An answer is about what there was when it was given: until then, the row keeps up.
  if (e.checkedFor && !e.toCheck && !more(e.checkedFor, now)) return { ...e.checkedFor, open: false };
  return { ...now, open: true };
}

function more(before: NeedToCheck, now: NeedToCheck): boolean {
  return (now.hasUnknownPart && !before.hasUnknownPart) || bigger(before.required, now.required) || (now.gaps ?? []).some((g) => wider(before.gaps?.find((x) => x.requirementId === g.requirementId), g));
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
  return a.dimension !== b.dimension || b.value.gt(a.value);
}

/**
 * Plan a recalculation (spec §15.3): manual and restock rows are untouched, ticks and
 * bought products are never erased, a grown need shows the top-up, a row no
 * longer needed but already bought is kept apart. Pure: the same inputs give
 * the same plan, so preview and apply agree.
 */
export function planRecalculation(existing: readonly ExistingItem[], proposed: readonly ProposedItem[], options: RecalculationOptions = {}): RecalculationPlan {
  const { frozen = new Set<string>(), covered = [], withPast, unseen = false } = options;
  const ops: RecalculationOp[] = [];
  const changes: RecalculationChange[] = [];
  const byKey = new Map<string, ExistingItem>();
  let manualKept = 0;
  for (const e of existing) {
    // Manual rows are notes; restock rows came from the pantry when the list was made
    // (frigo.md §8.2): neither is the recipes' to change.
    if (e.origin !== "recipe" || !e.content) {
      if (e.origin === "manual") manualKept++;
      continue;
    }
    byKey.set(e.content.key, e);
  }
  const future: Need = { items: proposed, covered };
  const needOf = (e: ExistingItem): Need => withPast?.get(e.content!.countedFrom ?? "") ?? future;
  /** The row's own need among those; one bought together with more counts for all of it. */
  const ownIn = (need: Need, e: ExistingItem) => need.items.find((i) => i.key === e.content!.key) ?? need.items.find((i) => includesAll(i.requirementIds, e.content!.requirementIds));

  const matched = new Set<string>();
  const proposedKeys = new Set(proposed.map((p) => p.key));
  /**
   * The row a need is for. One bought for two needs («tuorlo, albume») of which only one is left,
   * because a meal went by, is still that row: a second one would buy it twice.
   */
  const rowFor = (p: ProposedItem): ExistingItem | undefined =>
    byKey.get(p.key) ??
    [...byKey.values()].find(
      (e) =>
        e.checked &&
        !matched.has(e.id) &&
        !proposedKeys.has(e.content!.key) &&
        needOf(e).items.some((i) => i.key === e.content!.key) &&
        includesAll(e.content!.requirementIds, p.requirementIds),
    );

  for (const p of proposed) {
    const e = rowFor(p);
    if (!e) {
      ops.push({ op: "add", item: p });
      changes.push({ kind: "add", itemId: null, name: p.name, before: null, after: amount(p) });
      continue;
    }
    matched.add(e.id);
    if (e.checked) {
      const all = ownIn(needOf(e), e);
      const topUp = stillToBuy(e, p, all);
      const check = checkFor(e, p, topUp === "unknown", all ?? p);
      if (topUp === "unknown") ops.push({ op: "to_check", itemId: e.id, check: check! });
      else ops.push({ op: "keep_checked", itemId: e.id, item: p, topUp, check });
      if (check?.open && (topUp === "unknown" || topUp === null)) changes.push({ kind: "to_check", itemId: e.id, name: p.name, before: amount(e.content), after: null });
      else if (topUp === "unknown") changes.push({ kind: "unchanged_checked", itemId: e.id, name: p.name, before: amount(e.content), after: amount(p) });
      else if (topUp) changes.push({ kind: "top_up", itemId: e.id, name: p.name, before: amount(e.content), after: topUp });
      else changes.push(stays(e, amount(p)));
      continue;
    }
    if (frozen.has(e.id) && !grown(e.content!, p)) continue;
    if (e.state !== "needed" || !sameContent(e.content!, p)) {
      ops.push({ op: "update", itemId: e.id, item: p });
      changes.push({ kind: "update", itemId: e.id, name: p.name, before: amount(e.content), after: amount(p) });
    } else if (!sameQuantity(amount(p), amountOf(ownIn(needOf(e), e)))) {
      // The same to buy, for other meals: from now on the row counts from today. Nothing to say.
      ops.push({ op: "update", itemId: e.id, item: p });
    }
  }

  const coveredNow = new Set(covered);
  for (const e of byKey.values()) {
    if (matched.has(e.id) || frozen.has(e.id)) continue;
    const { name } = e.content!;
    const need = needOf(e);
    const byPantry = isCovered(name, coveredNow);
    // Only meals gone by needed it.
    const byPast = need !== future && !ownIn(future, e) && (ownIn(need, e) !== undefined || isCovered(name, new Set(need.covered)));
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
      changes.push({ kind: "remove", itemId: e.id, name, before: amount(e.content), after: null });
    }
  }
  return { ops, changes, manualKept };
}

const amountOf = (i: Pick<ProposedItem, "required" | "missing"> | undefined): Quantity | null => i?.missing ?? i?.required ?? null;

/** More is needed than when the row was written, in the same unit. */
function grown(before: ProposedItem, after: ProposedItem): boolean {
  const [a, b] = [amount(before), amount(after)];
  return !!a && !!b && a.unit === b.unit && new D(b.value).gt(a.value);
}

/** A bought row with nothing more to buy: said only when until now there was. */
const stays = (e: ExistingItem, after: Quantity | null): RecalculationChange =>
  e.topUp
    ? { kind: "top_up_done", itemId: e.id, name: e.content!.name, before: e.topUp, after: null }
    : { kind: "unchanged_checked", itemId: e.id, name: e.content!.name, before: amount(e.content), after };
