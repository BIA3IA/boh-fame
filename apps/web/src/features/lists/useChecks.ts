import type { ItemSeen, ItemSeenConflict, ShoppingItem, ShoppingList } from "@boh/contracts";
import { seenOf } from "@boh/domain";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "../../lib/api.ts";
import { type CheckQueue, checkBody, dropCheck, loadQueue, markOffline, queueCheck, queueKey, saveQueue, settleCheck } from "../../lib/checkQueue.ts";
import { useOnline } from "../../lib/online.ts";
import { queryKeys } from "../../lib/queries.ts";

/**
 * A tick the server did not apply. From the offline queue: somebody else changed it meanwhile. With
 * `amount`: the row asks for another amount than the one it was put on.
 */
export type CheckConflict = { itemId: string; name: string; wanted: boolean; amount?: { seen: ItemSeen; now: ItemSeen } };

/** The 409 of a tick put on another amount: before and now. Null: another error. */
export function amountConflict(err: unknown, seen: ItemSeen | undefined): CheckConflict["amount"] | null {
  if (!seen || !(err instanceof ApiError) || err.code !== "VERSION_CONFLICT") return null;
  const { now } = err.details as Partial<ItemSeenConflict>;
  return now ? { seen, now } : null;
}

/** While something waits, retry every few seconds: `online` can be true with no real network. */
const RETRY_MS = 5_000;

/**
 * Ticks of a list (spec §15.5, docs/algoritmi/condivisione.md §10.3). Shown at
 * once but never claimed as saved: a tick that cannot be sent waits in a queue
 * kept in this tab's storage, and goes when the connection returns. A queued
 * tick somebody else changed meanwhile is not applied: the conflict is kept so
 * the page can say so, and offer to put the person's tick back. The same for a tick on an amount
 * that changed meanwhile (issue #130).
 */
export function useChecks(list: ShoppingList | undefined, principalId: string | null, listId: string) {
  const qc = useQueryClient();
  const online = useOnline();
  const key = principalId ? queueKey(principalId, listId) : null;
  const [queue, setQueue] = useState<CheckQueue>(() => (key ? loadQueue(key) : {}));
  const [conflicts, setConflicts] = useState<CheckConflict[]>([]);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(new Set<string>());
  // The queue as of now, ahead of React's next render: every change goes through `update`, so a
  // tick, a save and a failure arriving in the same moment never overwrite each other.
  const queueRef = useRef(queue);
  const update = useCallback((fn: (q: CheckQueue) => CheckQueue) => {
    const next = fn(queueRef.current);
    if (next === queueRef.current) return;
    queueRef.current = next;
    setQueue(next);
  }, []);

  useEffect(() => {
    if (key) saveQueue(key, queue);
  }, [key, queue]);

  const putItem = useCallback(
    (item: ShoppingItem) => {
      qc.setQueryData<ShoppingList>(queryKeys.list(listId), (old) => (old ? { ...old, items: old.items.map((i) => (i.id === item.id ? item : i)) } : old));
      void qc.invalidateQueries({ queryKey: queryKeys.lists, exact: true });
    },
    [qc, listId],
  );

  const send = useCallback(
    async (itemId: string) => {
      const entry = queueRef.current[itemId];
      if (!entry || inFlight.current.has(itemId)) return;
      inFlight.current.add(itemId);
      try {
        const item = await api<ShoppingItem>(`/shopping-lists/${listId}/items/${itemId}/check`, { method: "PUT", body: checkBody(entry) });
        putItem(item);
        update((q) => settleCheck(q, itemId, entry.checked, item.checkVersion));
      } catch (err) {
        const amount = amountConflict(err, entry.seen);
        if (amount) {
          void qc.invalidateQueries({ queryKey: queryKeys.list(listId) });
          // Changed again while it travelled: what the person wants now is still to send.
          if (queueRef.current[itemId] !== entry) return;
          update((q) => dropCheck(q, itemId));
          const name = queryNameOf(qc.getQueryData<ShoppingList>(queryKeys.list(listId)), itemId);
          setConflicts((c) => [...c.filter((x) => x.itemId !== itemId), { itemId, name, wanted: entry.checked, amount }]);
        } else if (err instanceof ApiError && (err.code === "NETWORK" || err.retryable || err.status >= 500)) {
          // No answer, or the API restarting (every deploy): the tick waits, as if offline. If it
          // did get saved, the retry finds the row already in that state and the server says «fatto».
          update((q) => markOffline(q, itemId));
        } else if (err instanceof ApiError && err.code === "CHECK_CONFLICT") {
          update((q) => dropCheck(q, itemId));
          const name = queryNameOf(qc.getQueryData<ShoppingList>(queryKeys.list(listId)), itemId);
          setConflicts((c) => [...c.filter((x) => x.itemId !== itemId), { itemId, name, wanted: entry.checked }]);
          void qc.invalidateQueries({ queryKey: queryKeys.list(listId) });
        } else if (err instanceof ApiError && err.status === 404) {
          // The list or the row is gone (left the house, row deleted): nothing left to send.
          update((q) => dropCheck(q, itemId));
          void qc.invalidateQueries({ queryKey: queryKeys.list(listId) });
        } else {
          update((q) => dropCheck(q, itemId));
          setError(err instanceof Error ? err.message : "Non siamo riusciti a salvare la spunta.");
        }
      } finally {
        inFlight.current.delete(itemId);
      }
    },
    [listId, putItem, qc, update],
  );

  const check = (item: ShoppingItem, checked: boolean) => {
    setError(null);
    setConflicts((c) => c.filter((x) => x.itemId !== item.id));
    update((q) => queueCheck(q, item.id, checked, item.checkVersion, !online, seenOf(item)));
    if (online) void send(item.id);
  };

  /** «Rimetti la mia»: the person saw the other tick and still wants theirs. Online, the last tick wins. */
  const reapply = (conflict: CheckConflict) => {
    setConflicts((c) => c.filter((x) => x.itemId !== conflict.itemId));
    const item = list?.items.find((i) => i.id === conflict.itemId);
    if (item) check(item, conflict.wanted);
  };
  const dismiss = (itemId: string) => setConflicts((c) => c.filter((x) => x.itemId !== itemId));

  // Back online, after a retry delay, or after a change: send what is still waiting.
  const loaded = list !== undefined;
  useEffect(() => {
    if (!online || !loaded) return;
    const flush = () => {
      for (const id of Object.keys(queueRef.current)) if (!inFlight.current.has(id)) void send(id);
    };
    flush();
    if (Object.keys(queue).length === 0) return;
    const t = window.setInterval(flush, RETRY_MS);
    return () => window.clearInterval(t);
  }, [online, queue, send, loaded]);

  // A tick not yet saved is lost with the tab: ask before closing it (§10.3).
  const waiting = Object.keys(queue).length > 0;
  useEffect(() => {
    if (!waiting) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [waiting]);

  /** The list answered 404: the queue belongs to a list this person cannot reach any more. */
  const forget = useCallback(() => {
    update(() => ({}));
    if (key) saveQueue(key, {});
  }, [key, update]);

  return { queue, check, error, conflicts, reapply, dismiss, forget };
}

function queryNameOf(list: ShoppingList | undefined, itemId: string): string {
  return list?.items.find((i) => i.id === itemId)?.name ?? "una riga";
}
