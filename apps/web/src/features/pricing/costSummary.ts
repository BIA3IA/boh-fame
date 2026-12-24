import type { Quote } from "@boh/contracts";
import { costGaps } from "@boh/domain";
import { headline } from "./costView.ts";
import { gapsText } from "./partial.ts";

/**
 * The cost in a few words, for the closed row: the same amount as inside, always «circa», and what it
 * leaves out by name («senza pepe»). What is missing never reads as zero or as a full total. The
 * engine counts what the pantry covers as «covered» with nothing to pay, so a zero is never a price.
 */
export function costSummary(q: Pick<Quote, "costs" | "budget" | "requirements">): { main: string; more: string | null } {
  const m = q.costs.missingPurchase;
  const h = headline(q, null);
  const over = q.budget?.status === "over" ? "oltre il budget" : null;
  const old = m.freshness === "stale" || m.freshness === "mixed" ? "prezzi non recenti" : null;
  const more = (...parts: Array<string | null>) => parts.filter(Boolean).join(" · ") || null;
  if (!h.isAmount) {
    if (h.main === "Hai già tutto") return { main: h.main, more: null };
    const gaps = gapsText(costGaps(m), m.totalGroups);
    return { main: gaps.charAt(0).toUpperCase() + gaps.slice(1), more: over };
  }
  return { main: h.main, more: more(h.without, old, over) };
}
