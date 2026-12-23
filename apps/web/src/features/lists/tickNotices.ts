import type { ItemSeen, ItemSeenConflict, ShoppingItem, ShoppingList } from "@boh/contracts";
import { ApiError } from "../../lib/api.ts";

/**
 * A tick the server did not apply: what the page says in the row it is about, where the finger is
 * (at the top of a long list nobody sees it). From the offline queue: somebody else changed the
 * tick meanwhile. With `amount`: the row asks for another amount than the one it was put on. With
 * `gone`: the row was not found; the list read again says why. With `failed`: any other refusal, in
 * the words of the server.
 */
export type TickNotice = {
  itemId: string;
  wanted: boolean;
  /** The code it was put with, for «Rimetti la mia». */
  gtin?: string;
  /** The row as it was on this screen. Null when it never was: a tick still queued from before a reload of the tab. */
  was: Place | null;
  amount?: { seen: ItemSeen; now: ItemSeen };
  gone?: boolean;
  failed?: string;
  /** The list was read again after the refusal: who changed the row, or whether it is still there, is known. */
  read?: boolean;
};

export type Refusal = Pick<TickNotice, "amount" | "gone" | "failed">;

/** Said in a row that is still in the list: at once when the refusal says it all, else once the list was read again. */
export const isSayable = (n: TickNotice) => Boolean(n.amount || n.failed || n.read);

/** A row, and the ids of the rows before it: enough to say something where it was once it is gone. */
export type Place = { item: ShoppingItem; before: string[] };

export function placeOf(list: ShoppingList | undefined, itemId: string): Place | null {
  const at = list?.items.findIndex((i) => i.id === itemId) ?? -1;
  return at < 0 ? null : { item: list!.items[at]!, before: list!.items.slice(0, at).map((i) => i.id) };
}

/** One notice per row: the last one. */
export const withNotice = (all: TickNotice[], next: TickNotice) => [...withoutNotice(all, next.itemId), next];
export const withoutNotice = (all: TickNotice[], itemId: string) => all.filter((n) => n.itemId !== itemId);

/** The list was read again: only for this notice, not for one that took its place meanwhile. */
export const withRead = (all: TickNotice[], one: TickNotice) => all.map((n) => (n === one ? { ...n, read: true } : n));

export const failedText = (err: unknown) => (err instanceof Error ? err.message : "Riprova tra poco.");

/** The 409 of a tick put on another amount: before and now. Null: another error. */
export function amountConflict(err: unknown, seen: ItemSeen | undefined): TickNotice["amount"] | null {
  if (!seen || !(err instanceof ApiError) || err.code !== "VERSION_CONFLICT") return null;
  const { now } = err.details as Partial<ItemSeenConflict>;
  return now ? { seen, now } : null;
}

/** The rows of the list, plus those a notice is about and that are gone, each where it was. */
export function withGoneRows(items: ShoppingItem[], notices: TickNotice[]): ShoppingItem[] {
  const out = [...items];
  for (const { itemId, was } of notices) {
    if (!was || out.some((i) => i.id === itemId)) continue;
    const before = new Set(was.before);
    out.splice(out.findLastIndex((i) => before.has(i.id)) + 1, 0, was.item);
  }
  return out;
}
