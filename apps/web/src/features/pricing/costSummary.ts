import type { CostMetric, Quote, UnresolvedReason } from "@boh/contracts";
import { euro } from "./format.ts";

/** The person can settle these («Da confermare»): the price is not what is missing. */
const TO_CONFIRM: ReadonlySet<UnresolvedReason> = new Set(["ingredient_unresolved", "quantity_unknown", "unit_not_convertible", "pantry_quantity_unknown"]);

/** What keeps a metric from being complete: the prices we don't have, and the lines still to confirm. */
export function costGaps(m: Pick<CostMetric, "totalGroups" | "coveredGroups" | "unresolved">): { prices: number; toConfirm: number } {
  const toConfirm = m.unresolved.filter((u) => TO_CONFIRM.has(u.reason)).length;
  return { prices: m.totalGroups - m.coveredGroups - toConfirm, toConfirm };
}

/** The same in words; `of`: also out of how many. */
export function gapsText(m: Parameters<typeof costGaps>[0], of = false): string {
  const { prices, toConfirm } = costGaps(m);
  return [
    prices > 0 ? `${prices === 1 ? "manca 1 prezzo" : `mancano ${prices} prezzi`}${of ? ` su ${m.totalGroups}` : ""}` : null,
    toConfirm > 0 ? `${toConfirm} ${toConfirm === 1 ? "ingrediente" : "ingredienti"} da confermare` : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

/**
 * The cost in a few words, for the closed row: what is still to pay, always as an estimate.
 * What is missing is said with its count and never reads as zero or as a full total. The engine
 * counts what the pantry covers as «covered» with nothing to pay, so a zero is never a price.
 */
export function costSummary(q: Pick<Quote, "costs" | "budget">): { main: string; more: string | null } {
  const m = q.costs.missingPurchase;
  const cents = m.totalCents ?? m.estimatedTotalCents;
  if (m.totalGroups === 0 || cents === 0) return { main: "Hai già tutto", more: null };
  const over = q.budget?.status === "over" ? "oltre il budget" : null;
  const old = m.freshness === "stale" || m.freshness === "mixed" ? "prezzi non recenti" : null;
  const more = (...parts: Array<string | null>) => parts.filter(Boolean).join(" · ") || null;
  if (cents !== null) return { main: `Circa ${euro(cents)}`, more: more(old, over) };
  const gaps = gapsText(m, true);
  if (m.knownSubtotalCents === 0) return { main: gaps.charAt(0).toUpperCase() + gaps.slice(1), more: over };
  return { main: `Almeno ${euro(m.knownSubtotalCents)}`, more: more(gaps, old, over) };
}
