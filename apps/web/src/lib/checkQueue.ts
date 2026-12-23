import type { ItemSeen, ListItemCheck } from "@boh/contracts";

/**
 * The ticks of a shopping list not yet saved (docs/algoritmi/condivisione.md
 * §10.3, A.6). One entry per row: the latest wanted state, plus the tick
 * counter the page saw before the first change of this entry. Ticking and
 * unticking three times in a basement sends one request.
 *
 * An entry sent while online carries no counter: online the last tick wins.
 * Once a send has failed for lack of network the entry is `offline`, and it
 * carries `expectedCheckVersion`: if somebody else touched that tick in the
 * meantime the server keeps theirs and answers 409 CHECK_CONFLICT, which the
 * page shows instead of retrying.
 *
 * A tick, and not one taken away, always carries the amount on screen when it was put (`seen`): it
 * may leave much later, and must not count for another amount. Missing in a queue of a page before.
 * `gtin`: the code it was put with, if it was scanned.
 */
export type QueuedCheck = { checked: boolean; base: number; offline: boolean; seen?: ItemSeen; gtin?: string };
export type CheckQueue = Readonly<Record<string, QueuedCheck>>;

export const EMPTY_QUEUE: CheckQueue = {};

/** A new wanted state for a row. `counter` is the row's tick counter on screen now, `seen` how much it asks for. */
export function queueCheck(q: CheckQueue, itemId: string, checked: boolean, counter: number, offline: boolean, seen?: ItemSeen, gtin?: string): CheckQueue {
  const prev = q[itemId];
  return { ...q, [itemId]: { checked, base: prev ? prev.base : counter, offline: (prev?.offline ?? false) || offline, ...(checked && seen ? { seen } : {}), ...(checked && gtin ? { gtin } : {}) } };
}

/** What the PUT …/check carries for this entry. */
export function checkBody(entry: QueuedCheck): ListItemCheck {
  return { checked: entry.checked, ...(entry.offline ? { expectedCheckVersion: entry.base } : {}), ...(entry.seen ? { seen: entry.seen } : {}), ...(entry.gtin ? { gtin: entry.gtin } : {}) };
}

/**
 * The server saved `sent`. The entry goes, unless the person changed their mind
 * while the request travelled: then it stays, counted from the server's new
 * counter, so the next send does not conflict with this very tick. The same when they ticked it
 * again with another code: `sentGtin` is the one the server has.
 */
export function settleCheck(q: CheckQueue, itemId: string, sent: boolean, serverCheckVersion: number, sentGtin?: string): CheckQueue {
  const entry = q[itemId];
  if (!entry) return q;
  if (entry.checked === sent && (!entry.gtin || entry.gtin === sentGtin)) return dropCheck(q, itemId);
  return { ...q, [itemId]: { ...entry, base: serverCheckVersion } };
}

/** A send failed for lack of network: from now on the entry is an offline one. */
export function markOffline(q: CheckQueue, itemId: string): CheckQueue {
  const entry = q[itemId];
  if (!entry || entry.offline) return q;
  return { ...q, [itemId]: { ...entry, offline: true } };
}

export function dropCheck(q: CheckQueue, itemId: string): CheckQueue {
  if (!(itemId in q)) return q;
  const { [itemId]: _, ...rest } = q;
  return rest;
}

// ---------------------------------------------------------------------------
// sessionStorage: the queue survives an accidental reload of the tab, never
// the tab itself (spec §15.5: no offline list after closing). One key per
// person and list; signing out or a 404 of the list empties it (A.6).
// ---------------------------------------------------------------------------

const PREFIX = "bohfame.checks.";

export const queueKey = (principalId: string, listId: string) => `${PREFIX}${principalId}.${listId}`;

const isEntry = (v: unknown): v is QueuedCheck =>
  typeof v === "object" &&
  v !== null &&
  typeof (v as QueuedCheck).checked === "boolean" &&
  Number.isInteger((v as QueuedCheck).base) &&
  (v as QueuedCheck).base >= 0 &&
  typeof (v as QueuedCheck).offline === "boolean";

export function loadQueue(key: string): CheckQueue {
  try {
    const raw = window.sessionStorage.getItem(key);
    if (!raw) return EMPTY_QUEUE;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return EMPTY_QUEUE;
    return Object.fromEntries(Object.entries(parsed).filter(([, v]) => isEntry(v))) as CheckQueue;
  } catch {
    return EMPTY_QUEUE;
  }
}

export function saveQueue(key: string, q: CheckQueue): void {
  try {
    if (Object.keys(q).length === 0) window.sessionStorage.removeItem(key);
    else window.sessionStorage.setItem(key, JSON.stringify(q));
  } catch {
    /* storage blocked: the queue still lives on this page */
  }
}

/** On sign-out: the queues belong to the person who made them. */
export function clearAllQueues(): void {
  try {
    const keys: string[] = [];
    for (let i = 0; i < window.sessionStorage.length; i++) {
      const k = window.sessionStorage.key(i);
      if (k?.startsWith(PREFIX)) keys.push(k);
    }
    for (const k of keys) window.sessionStorage.removeItem(k);
  } catch {
    /* nothing stored */
  }
}
