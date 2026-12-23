import type { Quote } from "@boh/contracts";
import { costGaps } from "@boh/domain";
import { euro } from "./format.ts";
import { gapsText, partialCost } from "./partial.ts";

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
  const gaps = gapsText(costGaps(m), m.totalGroups);
  const partial = partialCost(m);
  if (!partial) return { main: gaps.charAt(0).toUpperCase() + gaps.slice(1), more: over };
  // An indicative price may be higher than the real one: «almeno» would promise too much.
  const main = partial.approx ? `Circa ${euro(m.estimatedSubtotalCents ?? m.knownSubtotalCents)} + ?` : `Almeno ${partial.amount}`;
  return { main, more: more(gaps, old, over) };
}
