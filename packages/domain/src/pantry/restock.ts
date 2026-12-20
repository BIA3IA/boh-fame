import type { LotQuantityState, Quantity, RestockReason } from "@boh/contracts";
import { D } from "../decimal.ts";
import { type BaseQuantity, fromBase, toBase } from "../quantity.ts";

/**
 * «Da ricomprare» from facts only (docs/algoritmi/frigo.md §5.5, §10 step 3). No estimate, no
 * rhythm: a staple goes in when every lot is finished, when the pantry has none at all, or when
 * what the pantry records is under the threshold. A lot «c'è, non so quanto» keeps it out:
 * unknown stays unknown, and never becomes a number or a reason to buy (§3, decision 5).
 *
 * Pure: no database, no network. The caller passes lots by the ingredient they read as (a merged
 * ingredient as its target), and gets the entries in the order of the staples.
 */

export interface RestockStaple {
  ingredientId: string;
  /** In the ingredient's base dimension; null: only when it is finished. */
  threshold: Quantity | null;
}

export interface RestockLot {
  ingredientId: string;
  quantityState: LotQuantityState;
  quantity: Quantity | null;
  /** The «Finito» or «Buttato» that left the lot as it is, if any (frigo.md §4.3). */
  lastEvent: { type: "finished" | "discarded"; at: string } | null;
}

export interface RestockEntry {
  ingredientId: string;
  reason: RestockReason;
  /** below_threshold only: what the pantry records. */
  recorded: Quantity | null;
  threshold: Quantity | null;
  /** How much to buy; null when nothing says how much (never zero). */
  suggested: Quantity | null;
  /** finished and discarded: the lot whose event finished it, for who and when. */
  lastEventAt: string | null;
}

export interface RestockInput {
  staples: readonly RestockStaple[];
  lots: readonly RestockLot[];
  /**
   * One package of the last purchase of each ingredient in this pantry, or the whole of it when
   * the package is not known (frigo.md A.4, «confezione di riferimento»).
   */
  lastPackage: ReadonlyMap<string, Quantity>;
}

/**
 * What the pantry records of one ingredient, from its lots: the sum of the lots still there,
 * when every one of them has a known quantity in the same dimension. Null otherwise: nothing is
 * there (that is «finished», not a zero), one is «c'è, non so quanto», or the units do not compare.
 * An expired lot counts: it is still there until somebody says «Buttato» (§6.3).
 */
export function recordedOf(lots: readonly Pick<RestockLot, "quantityState" | "quantity">[]): BaseQuantity | null {
  const present = lots.filter((l) => l.quantityState !== "absent");
  if (present.length === 0) return null;
  let sum: BaseQuantity | null = null;
  for (const l of present) {
    if (l.quantityState !== "known" || !l.quantity) return null;
    const b = toBase(l.quantity);
    if (sum && sum.dimension !== b.dimension) return null;
    sum = sum ? { dimension: sum.dimension, value: sum.value.plus(b.value) } : b;
  }
  return sum;
}

/** The larger of two amounts in the same dimension; the other one when they do not compare. */
function atLeast(a: BaseQuantity | null, b: BaseQuantity | null): BaseQuantity | null {
  if (!a) return b;
  if (!b) return a;
  if (a.dimension !== b.dimension) return b;
  return a.value.gte(b.value) ? a : b;
}

const shown = (b: BaseQuantity | null): Quantity | null => (b && b.value.gt(0) ? fromBase(b) : null);

export function restockFromFacts(input: RestockInput): RestockEntry[] {
  const byIngredient = new Map<string, RestockLot[]>();
  for (const l of input.lots) {
    const list = byIngredient.get(l.ingredientId);
    if (list) list.push(l);
    else byIngredient.set(l.ingredientId, [l]);
  }
  const out: RestockEntry[] = [];
  const seen = new Set<string>();
  for (const staple of input.staples) {
    if (seen.has(staple.ingredientId)) continue;
    seen.add(staple.ingredientId);
    const lots = byIngredient.get(staple.ingredientId) ?? [];
    const pack = input.lastPackage.get(staple.ingredientId);
    const packBase = pack ? toBase(pack) : null;
    const threshold = staple.threshold ? toBase(staple.threshold) : null;

    if (lots.every((l) => l.quantityState === "absent")) {
      // The latest «Finito» or «Buttato» among the lots says which; a recipe that used the last
      // of it, or a correction, leaves no such event: it is simply finished.
      const last = lots
        .flatMap((l) => (l.lastEvent ? [l.lastEvent] : []))
        .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0))[0];
      out.push({
        ingredientId: staple.ingredientId,
        reason: lots.length === 0 ? "missing" : last?.type === "discarded" ? "discarded" : "finished",
        recorded: null,
        threshold: staple.threshold,
        // One package as last time, or the threshold when that is more (a 1 l bottle under
        // «avvisami sotto 2 l» would be «Da ricomprare» again at once); without either, unknown.
        suggested: pack && atLeast(packBase, threshold) === packBase ? pack : (staple.threshold ?? pack ?? null),
        lastEventAt: last?.at ?? null,
      });
      continue;
    }

    if (!threshold) continue;
    const recorded = recordedOf(lots);
    // Unknown, or not comparable with the threshold: no reason to buy from facts.
    if (!recorded || recorded.dimension !== threshold.dimension) continue;
    if (recorded.value.gte(threshold.value)) continue;
    const deficit: BaseQuantity = { dimension: threshold.dimension, value: D.max(threshold.value.minus(recorded.value), 0) };
    out.push({
      ingredientId: staple.ingredientId,
      reason: "below_threshold",
      recorded: fromBase(recorded),
      threshold: staple.threshold,
      // In the unit it was bought in when that is the answer: «1 l», not «1000 ml».
      suggested: pack && atLeast(packBase, deficit) === packBase ? pack : shown(deficit),
      lastEventAt: null,
    });
  }
  return out;
}
