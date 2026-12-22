import type { PantryFood, ProposedItem, Quantity } from "@boh/contracts";
import { fromBase, toBase } from "../quantity.ts";

/**
 * What «Aggiungi gli acquisti alla dispensa» proposes for one row of a list
 * (docs/algoritmi/frigo.md §4.1, spesa.md §5.5): the whole packages bought, not
 * just what the recipes needed. Servono 300 g, si compra il pacco da 500 g:
 * in the pantry go 500 g, and after cooking 200 g are left.
 */
export interface PurchaseProposal {
  /** What goes in the pantry, editable; null when not known («non so quanto»), never zero. */
  quantity: Quantity | null;
  /** How many packages and how big one is, when the list chose a product. */
  packages: number | null;
  packageQuantity: Quantity | null;
  /** What the recipes needed after the pantry, to show beside it. */
  needed: Quantity | null;
}

export function purchaseProposal(content: ProposedItem | null): PurchaseProposal {
  const needed = content?.missing ?? null;
  const product = content?.product ?? null;
  if (!product) return { quantity: needed, packages: null, packageQuantity: null, needed };
  return { quantity: product.purchased, packages: product.packages, packageQuantity: packageOf(product.purchased, product.packages), needed };
}

/**
 * What goes in when a row also has something to top up («da integrare»): the top-up alone when what
 * was bought before is already in a pantry, else both. Null when a part is not known.
 */
export function topUpProposal(content: ProposedItem | null, topUp: Quantity, boughtInPantry: boolean): Quantity | null {
  if (boughtInPantry) return topUp;
  const bought = purchaseProposal(content).quantity;
  if (!bought) return null;
  const a = toBase(bought);
  const b = toBase(topUp);
  return a.dimension === b.dimension ? fromBase({ dimension: a.dimension, value: a.value.plus(b.value) }) : null;
}

/** One package of `purchased` bought as `packages` of them, in the base unit. */
function packageOf(purchased: Quantity, packages: number): Quantity | null {
  if (packages < 1) return null;
  const b = toBase(purchased);
  if (b.value.lte(0)) return null;
  return fromBase({ dimension: b.dimension, value: b.value.div(packages) });
}

/**
 * The packages of what was really bought, for the event (frigo.md §6.2: «L'ho aperto» on
 * «2 × 1 l» opens one bottle). The package size is the list's product; the count is how
 * many of them fit the bought amount, or null when it is not a whole number of them
 * (somebody wrote 750 g of a 500 g pack) or the units do not compare.
 */
export function purchasePackaging(content: ProposedItem | null, bought: Quantity | null): { packages: number | null; packageQuantity: Quantity | null } {
  const product = content?.product ?? null;
  const { packageQuantity } = purchaseProposal(content);
  if (!product || !packageQuantity) return { packages: null, packageQuantity: null };
  if (!bought) return { packages: null, packageQuantity };
  const all = toBase(product.purchased);
  const have = toBase(bought);
  if (all.dimension !== have.dimension) return { packages: null, packageQuantity: null };
  // From the whole purchase, not the rounded size of one package: 1 kg in 3 packages still counts.
  const count = have.value.times(product.packages).div(all.value);
  const whole = count.isInteger() && count.gte(1) && count.lte(999);
  return { packages: whole ? count.toNumber() : null, packageQuantity };
}

/**
 * What a row bought for several ingredients can go in as, the one to propose first (spesa.md §5.5):
 * the one another of them is bought as (yolks are bought as eggs, alimenti.md §5.4), else the first
 * by name. Only among those the row was bought for: for yolks and whites alone, eggs are not one.
 */
export function pantryFoodsOf(foods: readonly PantryFood[], boughtAs: ReadonlyMap<string, string>): PantryFood[] {
  const sorted = [...foods].sort((a, b) => a.name.localeCompare(b.name, "it") || (a.ingredientId < b.ingredientId ? -1 : 1));
  const first = sorted.find((x) => sorted.some((o) => o !== x && boughtAs.get(o.ingredientId) === x.ingredientId));
  return first ? [first, ...sorted.filter((x) => x !== first)] : sorted;
}
