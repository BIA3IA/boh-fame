import type { ItemState, ProposedItem, Quantity, RecalculationChange } from "@boh/contracts";
import { D, toDecimalString } from "../decimal.ts";

export interface ExistingItem {
  id: string;
  origin: "recipe" | "manual" | "restock";
  content: ProposedItem | null;
  checked: boolean;
  state: ItemState;
  topUp: Quantity | null;
}

export type RecalculationOp =
  | { op: "add"; item: ProposedItem }
  /** Unchecked row: its content is replaced. */
  | { op: "update"; itemId: string; item: ProposedItem }
  /** Checked row: the tick and what was bought stay; the new need is recorded (spec §15.3). */
  | { op: "keep_checked"; itemId: string; item: ProposedItem; topUp: Quantity | null }
  /** Checked row no longer needed: kept in "già acquistato, non più necessario". */
  | { op: "not_needed"; itemId: string }
  /** Unchecked row no longer needed. */
  | { op: "remove"; itemId: string };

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

/** Growth of the need since the row was ticked, in the same unit; null when not comparable or not grown. */
function growth(before: Quantity | null, after: Quantity | null): Quantity | null {
  if (!before || !after || before.unit !== after.unit) return null;
  const diff = new D(after.value).minus(before.value);
  return diff.gt(0) ? { value: toDecimalString(diff), unit: after.unit } : null;
}

/**
 * Plan a recalculation (spec §15.3): manual and restock rows are untouched, ticks and
 * bought products are never erased, a grown need shows the top-up, a row no
 * longer needed but already bought is kept apart. Pure: the same inputs give
 * the same plan, so preview and apply agree.
 *
 * `frozen`: rows (by id) of a recipe that no longer exists, so its need cannot be computed again.
 * They stay as they were (calendario.md §8.3), unless the other recipes alone now need more.
 */
export function planRecalculation(existing: readonly ExistingItem[], proposed: readonly ProposedItem[], frozen: ReadonlySet<string> = new Set()): RecalculationPlan {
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
  const proposedKeys = new Set(proposed.map((p) => p.key));

  for (const p of proposed) {
    const e = byKey.get(p.key);
    if (!e) {
      ops.push({ op: "add", item: p });
      changes.push({ kind: "add", itemId: null, name: p.name, before: null, after: amount(p) });
      continue;
    }
    if (e.checked) {
      // The tick refers to what was bought then: the growth is measured from that snapshot.
      const topUp = growth(amount(e.content), amount(p));
      ops.push({ op: "keep_checked", itemId: e.id, item: p, topUp });
      changes.push({ kind: topUp ? "top_up" : "unchanged_checked", itemId: e.id, name: p.name, before: amount(e.content), after: topUp ?? amount(p) });
      continue;
    }
    if (frozen.has(e.id) && !growth(amount(e.content), amount(p))) continue;
    if (e.state !== "needed" || !sameContent(e.content!, p)) {
      ops.push({ op: "update", itemId: e.id, item: p });
      changes.push({ kind: "update", itemId: e.id, name: p.name, before: amount(e.content), after: amount(p) });
    }
  }

  for (const e of byKey.values()) {
    if (proposedKeys.has(e.content!.key) || frozen.has(e.id)) continue;
    if (e.checked) {
      if (e.state !== "not_needed") {
        ops.push({ op: "not_needed", itemId: e.id });
        changes.push({ kind: "not_needed", itemId: e.id, name: e.content!.name, before: amount(e.content), after: null });
      }
    } else {
      ops.push({ op: "remove", itemId: e.id });
      changes.push({ kind: "remove", itemId: e.id, name: e.content!.name, before: amount(e.content), after: null });
    }
  }
  return { ops, changes, manualKept };
}
