import type { ProposedItem, StoreSplit, TwoStoresPolicy } from "@boh/contracts";
import { distanceMeters, type LatLon } from "../places/geo.ts";
import type { StoreFigures } from "./compare.ts";

export interface SplitStore extends StoreFigures {
  id: string;
  /** The shop, which may have a context for each source of prices. */
  storeId: string | null;
  retailerId: string | null;
  position: LatLon | null;
}

/** Two shops of one chain this close are the same shop, known from two sources. */
const SAME_SHOP_M = 100;

const sameShop = (a: SplitStore, b: SplitStore, meters: number) =>
  (a.storeId !== null && a.storeId === b.storeId) || (a.retailerId !== null && a.retailerId === b.retailerId && meters < SAME_SHOP_M);

/** What is sure to be paid for the row: a fresh price, not an indicative one. */
const sureCents = (i: ProposedItem): number | null =>
  i.uncertainty === "in_other_package" ? 0 : i.product?.fresh && i.uncertainty !== "unavailable" ? i.product.costCents : null;

/** Every row has a price that is sure. */
const isSure = (s: StoreFigures) => s.open.length > 0 && s.open.every((i) => sureCents(i) !== null);

/**
 * The rows as they can be divided between two stores: needs that share a package in either of them
 * stay together. Each part has what it costs in the one and in the other.
 */
function groupsOf(a: SplitStore, b: SplitStore) {
  const parent = new Map<string, string>();
  const root = (x: string): string => {
    const up = parent.get(x) ?? x;
    return up === x ? x : root(up);
  };
  /** A need, or the package it is in, by the key of the row that has it. */
  const nodes = (i: ProposedItem) => [...i.requirementIds, `row:${i.key}`, ...(i.uncertainty === "in_other_package" && i.pantryCheck?.ifBought.inPackageOf ? [`row:${i.pantryCheck.ifBought.inPackageOf}`] : [])];
  for (const i of [...a.open, ...b.open]) {
    const [first, ...rest] = nodes(i);
    for (const x of rest) parent.set(root(x), root(first!));
  }
  const groups = new Map<string, { a: ProposedItem[]; b: ProposedItem[] }>();
  for (const side of ["a", "b"] as const) {
    for (const i of (side === "a" ? a : b).open) {
      const key = root(i.requirementIds[0]!);
      const g = groups.get(key) ?? { a: [], b: [] };
      g[side].push(i);
      groups.set(key, g);
    }
  }
  return [...groups.values()];
}

/** Null when one of the rows has no sure price there, or the store does not know the need at all. */
const costOf = (rows: ProposedItem[]): number | null =>
  rows.length === 0 ? null : rows.reduce<number | null>((sum, i) => (sum === null || sureCents(i) === null ? null : sum + sureCents(i)!), 0);

/**
 * Two stores, only when it is worth it (docs/algoritmi/spesa.md §7.2): near each other, every row
 * with a sure price, and enough less than the best store alone. `stores`: the physical ones, the best
 * first (`compareStores`). If the best one is not sure itself, neither is the saving: nothing is said.
 */
export function suggestSplit(stores: readonly SplitStore[], policy: TwoStoresPolicy): StoreSplit | null {
  const best = stores[0];
  if (!policy.enabled || !best || best.estimatedCents === null || !isSure(best)) return null;
  let found: StoreSplit | null = null;
  for (const [n, a] of stores.entries()) {
    for (const b of stores.slice(n + 1)) {
      if (!a.position || !b.position) continue;
      const meters = distanceMeters(a.position, b.position);
      if (meters > policy.maxDistanceMeters || sameShop(a, b, meters)) continue;
      const parts = [
        { contextId: a.id, totalCents: 0, rows: [] as string[] },
        { contextId: b.id, totalCents: 0, rows: [] as string[] },
      ];
      const covered = groupsOf(a, b).every((g) => {
        const [inA, inB] = [costOf(g.a), costOf(g.b)];
        if (inA === null && inB === null) return false;
        // At the same price, the better store: fewer things to look for in the other.
        const first = inB === null || (inA !== null && inA <= inB);
        const part = parts[first ? 0 : 1]!;
        part.totalCents += first ? inA! : inB!;
        part.rows.push(...(first ? g.a : g.b).map((i) => i.name));
        return true;
      });
      if (!covered || parts.some((p) => p.rows.length === 0)) continue;
      const savingCents = best.estimatedCents - parts[0]!.totalCents - parts[1]!.totalCents;
      if (savingCents <= 0 || savingCents < policy.minSavingCents) continue;
      // The stores come always in the same order: with all the rest equal, the first pair stays.
      if (found && (savingCents < found.savingCents || (savingCents === found.savingCents && meters >= found.distanceMeters))) continue;
      found = { savingCents, distanceMeters: meters, bestContextId: best.id, parts };
    }
  }
  return found;
}

/** The rows `here` has no price for, each with the store where it costs least (§7.3). Only fresh prices. */
export function pricedElsewhere(here: SplitStore, others: readonly SplitStore[]) {
  return here.open.flatMap((row) => {
    if (row.product || row.uncertainty === "in_other_package") return [];
    let best: { name: string; contextId: string; estimatedCents: number; exact: boolean } | null = null;
    for (const o of others) {
      const product = o.open.find((i) => i.key === row.key)?.product;
      if (!product?.fresh) continue;
      const estimatedCents = product.costCents ?? product.estimatedCostCents;
      if (!best || estimatedCents < best.estimatedCents) best = { name: row.name, contextId: o.id, estimatedCents, exact: product.costCents !== null };
    }
    return best ? [best] : [];
  });
}
