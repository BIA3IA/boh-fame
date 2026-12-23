import type { Quote } from "@boh/contracts";
import { euro } from "./format.ts";

/**
 * The cost in a few words, for the closed row: what is still to pay, always as an estimate.
 * A missing price is said with its count and never reads as zero or as a full total.
 */
export function costSummary(q: Pick<Quote, "costs" | "budget">): { main: string; more: string | null } {
  const m = q.costs.missingPurchase;
  if (m.totalGroups === 0) return { main: "Hai già tutto", more: null };
  const over = q.budget?.status === "over" ? "oltre il budget" : null;
  const cents = m.totalCents ?? m.estimatedTotalCents;
  if (cents !== null) return { main: `Circa ${euro(cents)}`, more: over };
  const n = m.totalGroups - m.coveredGroups;
  const missing = `${n === 1 ? "manca 1 prezzo" : `mancano ${n} prezzi`} su ${m.totalGroups}`;
  if (m.coveredGroups === 0) return { main: missing.charAt(0).toUpperCase() + missing.slice(1), more: over };
  return { main: `Almeno ${euro(m.knownSubtotalCents)}`, more: over ? `${missing} · ${over}` : missing };
}
