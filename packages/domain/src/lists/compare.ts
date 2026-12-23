import type { Freshness, ItemState, PantryAnswer, PriceAttribution, ProposedItem } from "@boh/contracts";
import { listTotals } from "./build.ts";
import { answerPantry, isPantryQuestion, settlePackages, stateOfItem } from "./pantry-check.ts";

/** The same list in one store (docs/algoritmi/spesa.md §6.2): what is still to buy there, never a total with holes called complete. */
export interface StoreFigures {
  /** To buy, whatever the store knows of them. */
  rows: number;
  unpricedRows: number;
  /** The rows with a price; null when none has one. */
  estimatedCents: number | null;
  /** No indicative price in it. */
  exact: boolean;
  freshness: Freshness;
  oldestObservedAt: string | null;
  credits: PriceAttribution[];
  /** The rows to buy, those in another one's package too. */
  open: ProposedItem[];
}

export interface SettledNeeds {
  /** Requirements of rows already ticked, or said not to be needed. */
  done: ReadonlySet<string>;
  /** «C'è» or «Da comprare», by requirement. */
  answers: ReadonlyMap<string, PantryAnswer>;
}

/** The rows of one engine run in a store, less what the list has already settled. `toCheck`: nobody knows yet if they are to buy, in any store. */
export function storeFigures(items: readonly ProposedItem[], { done, answers }: SettledNeeds): StoreFigures & { toCheck: number } {
  const open = items
    .filter((i) => !i.requirementIds.every((id) => done.has(id)))
    .map((i) => {
      const answer = i.pantryCheck ? i.requirementIds.map((id) => answers.get(id)).find((a) => a !== undefined) : undefined;
      const content = answer ? answerPantry(i, answer) : i;
      return { content, state: stateOfItem(content) satisfies ItemState, checked: false };
    });
  const settled = settlePackages(open).filter((r) => r.state === "needed");
  const toBuy = settled.filter((r) => !isPantryQuestion(r));
  const rows = toBuy.filter((r) => r.content.uncertainty !== "in_other_package");
  const totals = listTotals(rows, true);
  const products = rows.flatMap((r) => (r.content.product ? [r.content.product] : []));
  const fresh = products.filter((p) => p.fresh).length;
  return {
    rows: rows.length,
    unpricedRows: totals.unpricedRows,
    estimatedCents: products.length ? totals.estimatedCents : null,
    exact: products.every((p) => p.costCents !== null),
    freshness: products.length === 0 ? "not_applicable" : fresh === products.length ? "fresh" : fresh === 0 ? "stale" : "mixed",
    oldestObservedAt: products.reduce<string | null>((old, p) => (old === null || Date.parse(p.observedAt) < Date.parse(old) ? p.observedAt : old), null),
    credits: [...new Map(products.flatMap((p) => (p.attribution ? [[p.attribution.providerKey, p.attribution] as const] : []))).values()],
    open: toBuy.map((r) => r.content),
    toCheck: settled.filter(isPantryQuestion).length,
  };
}

const FRESHNESS: Record<Freshness, number> = { fresh: 0, mixed: 1, stale: 2, not_applicable: 3 };

/** The best first (§7.1): fewer rows without a price, then the lower total, then fresher prices. A lower subtotal with a hole never wins. */
export function compareStores(a: StoreFigures & { id: string }, b: StoreFigures & { id: string }): number {
  return (
    a.unpricedRows - b.unpricedRows ||
    (a.estimatedCents ?? Infinity) - (b.estimatedCents ?? Infinity) ||
    FRESHNESS[a.freshness] - FRESHNESS[b.freshness] ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}
