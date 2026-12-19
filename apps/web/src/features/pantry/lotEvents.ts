import type { DiscardReason, LotLastEvent } from "@boh/contracts";
import { authorLabel } from "../houses/data.ts";
import { qtyLabel } from "../pricing/format.ts";

export const REASON_LABEL: Record<DiscardReason, string> = {
  expired: "Scaduto",
  spoiled: "Andato a male",
  other: "Altro",
};

/** «oggi», «ieri» or «il 17 dic», in the viewer's day. */
export function dayLabel(at: string, now = new Date()): string {
  const d = new Date(at);
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(now) - day(d)) / 86_400_000);
  if (diff === 0) return "oggi";
  if (diff === 1) return "ieri";
  return `il ${d.toLocaleDateString("it-IT", { day: "numeric", month: "short" })}`;
}

/**
 * The latest «Finito» or «Buttato» of a lot in one calm line (frigo.md §4.3, §8.3):
 * «Finito oggi», «Buttati 200 g ieri · andato a male», «Finito il 17 dic · Marco».
 */
export function lastEventLabel(e: LotLastEvent, now = new Date()): string {
  const when = dayLabel(e.at, now);
  const one = e.quantity !== null && Number(e.quantity.value) === 1;
  const what = e.type === "finished" ? `Finito ${when}` : e.quantity ? `${one ? "Buttato" : "Buttati"} ${qtyLabel(e.quantity)} ${when}` : `Buttato ${when}`;
  const why = e.reason ? REASON_LABEL[e.reason].toLowerCase() : null;
  const who = e.by ? authorLabel(e.by) : null;
  return [what, why, who].filter(Boolean).join(" · ");
}
