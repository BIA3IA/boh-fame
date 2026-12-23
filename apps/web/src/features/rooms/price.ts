import type { CandidateEstimate } from "@boh/contracts";
import { euro } from "../pricing/format.ts";
import { gapsText, partialCost } from "../pricing/partial.ts";

/** What a candidate costs, in a few words. Rounds started before `gaps` existed don't say what is missing. */
export function priceLabel(e: CandidateEstimate | null): string | null {
  if (!e) return null;
  if (e.totalCents !== null) return `${euro(e.totalCents)} di spesa`;
  if (e.estimatedTotalCents !== null) return `circa ${euro(e.estimatedTotalCents)} di spesa`;
  const gaps = e.gaps ? gapsText(e.gaps) : "";
  const partial = partialCost(e);
  if (!partial) return gaps || "prezzi non noti";
  // An indicative price can be too high: «almeno» is only for the certain ones.
  return `${partial.approx ? `${partial.amount} + ?` : `almeno ${partial.amount}`} (${gaps || "il conto non è completo"})`;
}
