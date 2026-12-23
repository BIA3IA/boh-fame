import type { CardEstimate, RecipeEvaluation } from "@boh/contracts";
import { euro } from "../pricing/format.ts";

/**
 * Compact cost of a card (spec §5.1): always the missing purchase, labelled.
 * An unknown price never becomes 0 €.
 */
export function estimateLabel(e: CardEstimate | null): { value: string; note: string | null; tone: "good" | "neutral" | "warning" } | null {
  if (!e) return null;
  const missing = e.totalGroups - e.coveredGroups;
  const prices = (n: number) => (n === 1 ? "manca 1 prezzo" : `mancano ${n} prezzi`);
  if (e.totalCents !== null) {
    if (e.totalGroups === 0) return { value: "Hai già tutto", note: "niente da comprare", tone: "good" };
    return { value: euro(e.totalCents), note: null, tone: "neutral" };
  }
  if (e.estimatedTotalCents !== null) return { value: `circa ${euro(e.estimatedTotalCents)}`, note: "prezzi indicativi", tone: "neutral" };
  if (e.coveredGroups > 0) return { value: `${euro(e.knownSubtotalCents)} + ?`, note: prices(missing), tone: "warning" };
  return { value: "Non calcolabile", note: prices(e.totalGroups), tone: "warning" };
}

/** "1 ingrediente da comprare" and "2 quantità da confermare" are shown apart (spec §5.1). */
export function extrasLabel(ev: RecipeEvaluation): string | null {
  const certain = ev.extras.extraMin;
  if (ev.groups === 0) return null;
  if (certain === 0) return ev.toConfirm === 0 && ev.availableGroups > 0 ? "Hai tutto in dispensa" : null;
  return certain === 1 ? "1 ingrediente da comprare" : `${certain} ingredienti da comprare`;
}

export function toConfirmLabel(ev: RecipeEvaluation): string | null {
  if (ev.toConfirm === 0) return null;
  return ev.toConfirm === 1 ? "1 quantità da confermare" : `${ev.toConfirm} quantità da confermare`;
}
