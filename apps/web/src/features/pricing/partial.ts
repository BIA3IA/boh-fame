import type { CostGaps, CostMetric } from "@boh/contracts";
import { euro } from "./format.ts";

/** What keeps a cost from being complete, in words: «manca 1 prezzo · 2 ingredienti da confermare». `of`: also out of how many. */
export function gapsText({ prices, toConfirm }: CostGaps, of?: number): string {
  return [
    prices > 0 ? `${prices === 1 ? "manca 1 prezzo" : `mancano ${prices} prezzi`}${of ? ` su ${of}` : ""}` : null,
    toConfirm > 0 ? (toConfirm === 1 ? "1 ingrediente da confermare" : `${toConfirm} ingredienti da confermare`) : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

/**
 * An approximate sum, for a glance: «156 €», in cents only under 10 €. The cents of a sum of indicative
 * prices would promise a precision that is not there.
 */
export const aboutEuro = (cents: number): string => (cents < 1000 ? euro(cents) : `${Math.round(cents / 100).toLocaleString("it-IT")}\u00a0€`);

/**
 * The part of an incomplete cost we have a price for: «circa» when some of it is indicative (then it can be
 * too high, and «almeno» would be wrong), «almeno» when every price in it is certain. null
 * when there is none: the engine counts what the pantry covers as covered with nothing to pay, so
 * a zero here is never a price.
 */
export function partialCost(m: Pick<CostMetric, "knownSubtotalCents" | "estimatedSubtotalCents">): string | null {
  const cents = m.estimatedSubtotalCents ?? m.knownSubtotalCents;
  if (cents === 0) return null;
  return `${cents !== m.knownSubtotalCents ? "circa" : "almeno"} ${euro(cents)}`;
}
