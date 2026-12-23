import { afterEach, describe, expect, it } from "vitest";
import { checkBody, clearAllQueues, dropCheck, EMPTY_QUEUE, loadQueue, markOffline, queueCheck, queueKey, saveQueue, settleCheck } from "./checkQueue.ts";

const ROW = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

afterEach(() => window.sessionStorage.clear());

describe("offline tick queue (docs/algoritmi/condivisione.md §10.3, A.6)", () => {
  it("keeps one entry per row: the latest wanted state, counted from before the first change", () => {
    let q = queueCheck(EMPTY_QUEUE, ROW, true, 4, true);
    q = queueCheck(q, ROW, false, 4, true);
    q = queueCheck(q, ROW, true, 9, true);
    expect(q).toEqual({ [ROW]: { checked: true, base: 4, offline: true } });
  });

  it("sends no counter online, so the last tick wins; the counter once a send failed offline", () => {
    let q = queueCheck(EMPTY_QUEUE, ROW, true, 2, false);
    expect(checkBody(q[ROW]!)).toEqual({ checked: true });
    q = markOffline(q, ROW);
    expect(checkBody(q[ROW]!)).toEqual({ checked: true, expectedCheckVersion: 2 });
    // An entry made offline stays offline when changed again online.
    q = queueCheck(q, ROW, false, 7, false);
    expect(q[ROW]).toEqual({ checked: false, base: 2, offline: true });
  });

  it("a tick carries the amount it was put on, the last one seen; an untick needs none (issue #130)", () => {
    const seen = (value: string) => ({ required: { value, unit: "g" as const }, missing: null, hasUnknownPart: false, quantityText: null });
    let q = queueCheck(EMPTY_QUEUE, ROW, true, 4, true, seen("200"));
    expect(checkBody(q[ROW]!)).toEqual({ checked: true, expectedCheckVersion: 4, seen: seen("200") });
    q = queueCheck(q, ROW, false, 4, true, seen("200"));
    expect(q[ROW]).toEqual({ checked: false, base: 4, offline: true });
    q = queueCheck(q, ROW, true, 4, true, seen("800"));
    expect(checkBody(markOffline(q, ROW)[ROW]!)).toEqual({ checked: true, expectedCheckVersion: 4, seen: seen("800") });
    saveQueue(queueKey("p1", "l1"), q);
    expect(loadQueue(queueKey("p1", "l1"))).toEqual(q);
  });

  it("markOffline and dropCheck change nothing when there is nothing to change", () => {
    const q = queueCheck(EMPTY_QUEUE, ROW, true, 0, true);
    expect(markOffline(q, ROW)).toBe(q);
    expect(markOffline(q, OTHER)).toBe(q);
    expect(dropCheck(q, OTHER)).toBe(q);
    expect(dropCheck(q, ROW)).toEqual({});
  });

  it("a saved tick leaves the queue, unless the person changed their mind meanwhile", () => {
    const q = queueCheck(queueCheck(EMPTY_QUEUE, ROW, true, 3, false), OTHER, true, 1, false);
    expect(settleCheck(q, ROW, true, 4)).toEqual({ [OTHER]: q[OTHER] });
    // Unticked while the tick travelled: the entry stays, counted from the server's new counter,
    // so going offline now does not conflict with this person's own tick.
    const changed = queueCheck(q, ROW, false, 3, false);
    expect(settleCheck(changed, ROW, true, 4)[ROW]).toEqual({ checked: false, base: 4, offline: false });
    expect(settleCheck(q, "33333333-3333-4333-8333-333333333333", true, 1)).toBe(q);
  });

  it("ticked again with another code while the first tick travelled: the new code is still to send", () => {
    const q = queueCheck(EMPTY_QUEUE, ROW, true, 3, false, undefined, "A");
    expect(settleCheck(q, ROW, true, 4, "A")).toEqual({});
    const again = queueCheck(queueCheck(q, ROW, false, 3, false), ROW, true, 3, false, undefined, "B");
    expect(settleCheck(again, ROW, true, 4, "A")[ROW]).toEqual({ checked: true, base: 4, offline: false, gtin: "B" });
    expect(settleCheck(again, ROW, true, 4, "B")).toEqual({});
  });

  it("survives a reload of the tab, per person and list, and ignores anything malformed", () => {
    const key = queueKey("p1", "l1");
    const q = queueCheck(EMPTY_QUEUE, ROW, true, 5, true);
    saveQueue(key, q);
    expect(loadQueue(key)).toEqual(q);
    expect(loadQueue(queueKey("p2", "l1"))).toEqual({});
    window.sessionStorage.setItem(key, JSON.stringify({ [ROW]: { checked: "yes", base: 1, offline: true }, [OTHER]: { checked: true, base: 2, offline: false } }));
    expect(loadQueue(key)).toEqual({ [OTHER]: { checked: true, base: 2, offline: false } });
    window.sessionStorage.setItem(key, "{not json");
    expect(loadQueue(key)).toEqual({});
    // An empty queue leaves nothing behind.
    saveQueue(key, {});
    expect(window.sessionStorage.getItem(key)).toBeNull();
  });

  it("signing out empties every queue and nothing else", () => {
    saveQueue(queueKey("p1", "l1"), queueCheck(EMPTY_QUEUE, ROW, true, 0, true));
    saveQueue(queueKey("p1", "l2"), queueCheck(EMPTY_QUEUE, OTHER, false, 1, true));
    window.sessionStorage.setItem("bohfame.pendingInvite", "keep");
    clearAllQueues();
    expect(window.sessionStorage.length).toBe(1);
    expect(window.sessionStorage.getItem("bohfame.pendingInvite")).toBe("keep");
  });
});
