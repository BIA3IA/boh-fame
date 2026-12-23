import type { ShoppingItem, ShoppingList } from "@boh/contracts";
import { seenOf } from "@boh/domain";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "../../lib/api.ts";
import { type CheckQueue, checkBody, dropCheck, loadQueue, markOffline, queueCheck, queueKey, saveQueue, settleCheck } from "../../lib/checkQueue.ts";
import { useOnline } from "../../lib/online.ts";
import { queryKeys } from "../../lib/queries.ts";
import { amountConflict, failedText, type Place, placeOf, type Refusal, type TickNotice, withNotice, withoutNotice, withRead } from "./tickNotices.ts";

/** While something waits, retry every few seconds: `online` can be true with no real network. */
const RETRY_MS = 5_000;

/**
 * Ticks of a list (spec §15.5, docs/algoritmi/condivisione.md §10.3). Shown at
 * once but never claimed as saved: a tick that cannot be sent waits in a queue
 * kept in this tab's storage, and goes when the connection returns. A queued
 * tick somebody else changed meanwhile is not applied: a notice is kept so
 * the row can say so, and offer to put the person's tick back. The same for a tick on an amount
 * that changed meanwhile (issue #130), or on a row that is gone.
 */
export function useChecks(list: ShoppingList | undefined, principalId: string | null, listId: string) {
  const qc = useQueryClient();
  const online = useOnline();
  const key = principalId ? queueKey(principalId, listId) : null;
  const [queue, setQueue] = useState<CheckQueue>(() => (key ? loadQueue(key) : {}));
  const [notices, setNotices] = useState<TickNotice[]>([]);
  const inFlight = useRef(new Set<string>());
  // Where each row was when it was touched: a poll may take it away before the answer comes.
  const touched = useRef(new Map<string, Place | null>());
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
      let again = false;
      const refused = (why: Refusal) => {
        const was = placeOf(qc.getQueryData<ShoppingList>(queryKeys.list(listId)), itemId) ?? touched.current.get(itemId) ?? null;
        const notice: TickNotice = { itemId, wanted: entry.checked, ...(entry.gtin ? { gtin: entry.gtin } : {}), was, ...why };
        update((q) => dropCheck(q, itemId));
        setNotices((all) => withNotice(all, notice));
        void qc.invalidateQueries({ queryKey: queryKeys.list(listId) }).then(() => setNotices((all) => withRead(all, notice)));
      };
      try {
        const item = await api<ShoppingItem>(`/shopping-lists/${listId}/items/${itemId}/check`, { method: "PUT", body: checkBody(entry) });
        putItem(item);
        update((q) => settleCheck(q, itemId, entry.checked, item.checkVersion, entry.gtin));
      } catch (err) {
        const amount = amountConflict(err, entry.seen);
        if (amount && queueRef.current[itemId] !== entry) {
          // Changed again while it travelled: what the person wants now is still to send, at once.
          again = true;
        } else if (amount) {
          refused({ amount });
        } else if (err instanceof ApiError && (err.code === "NETWORK" || err.retryable || err.status >= 500)) {
          // No answer, or the API restarting (every deploy): the tick waits, as if offline. If it
          // did get saved, the retry finds the row already in that state and the server says «fatto».
          update((q) => markOffline(q, itemId));
        } else if (err instanceof ApiError && err.code === "CHECK_CONFLICT") {
          refused({});
        } else if (err instanceof ApiError && err.status === 404) {
          // The list or the row is gone (left the house, row deleted): nothing left to send.
          refused({ gone: true });
        } else {
          refused({ failed: failedText(err) });
        }
      } finally {
        inFlight.current.delete(itemId);
        if (again) void send(itemId);
      }
    },
    [listId, putItem, qc, update],
  );

  const check = (item: ShoppingItem, checked: boolean, gtin?: string) => {
    setNotices((all) => withoutNotice(all, item.id));
    touched.current.set(item.id, placeOf(list, item.id));
    update((q) => queueCheck(q, item.id, checked, item.checkVersion, !online, seenOf(item), gtin));
    if (online) void send(item.id);
  };

  /** «Rimetti la mia»: the person saw the other tick and still wants theirs. Online, the last tick wins. */
  const reapply = (item: ShoppingItem, notice: TickNotice) => check(item, notice.wanted, notice.gtin);
  const dismiss = (itemId: string) => setNotices((all) => withoutNotice(all, itemId));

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

  return { queue, check, notices, reapply, dismiss, forget };
}
