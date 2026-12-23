import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useWakeLock } from "./device.ts";

class Lock extends EventTarget {
  released = false;
  release = vi.fn(() => {
    if (!this.released) {
      this.released = true;
      this.dispatchEvent(new Event("release"));
    }
    return Promise.resolve();
  });
}

let locks: Lock[];
let visible: DocumentVisibilityState;
const request = vi.fn<() => Promise<Lock>>();
const show = (state: DocumentVisibilityState) =>
  act(async () => {
    visible = state;
    // The browser drops the lock of a hidden page by itself.
    if (state === "hidden") for (const l of locks) void l.release();
    document.dispatchEvent(new Event("visibilitychange"));
  });

beforeEach(() => {
  locks = [];
  localStorage.clear();
  visible = "visible";
  request.mockReset().mockImplementation(() => {
    const lock = new Lock();
    locks.push(lock);
    return Promise.resolve(lock);
  });
  Object.defineProperty(navigator, "wakeLock", { configurable: true, value: { request } });
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visible);
});
afterEach(() => {
  vi.restoreAllMocks();
  Reflect.deleteProperty(navigator, "wakeLock");
});

describe("useWakeLock", () => {
  it("holds the screen only while it is on", async () => {
    const { result } = renderHook(() => useWakeLock());
    expect(request).not.toHaveBeenCalled();
    await act(async () => result.current.setWanted(true));
    expect(request).toHaveBeenCalledWith("screen");
    expect(locks[0]!.released).toBe(false);
    await act(async () => result.current.setWanted(false));
    expect(locks[0]!.released).toBe(true);
    expect(result.current.error).toBeNull();
  });

  it("asks again on the way back to the page", async () => {
    const { result } = renderHook(() => useWakeLock());
    await act(async () => result.current.setWanted(true));
    await show("hidden");
    expect(result.current.error).toBeNull();
    await show("visible");
    expect(locks).toHaveLength(2);
    expect(locks[1]!.released).toBe(false);
  });

  it("is remembered for the next recipe, and so is turning it off", async () => {
    const first = renderHook(() => useWakeLock());
    await act(async () => first.result.current.setWanted(true));
    first.unmount();
    expect(locks[0]!.released).toBe(true);
    const second = renderHook(() => useWakeLock());
    await act(async () => {});
    expect(second.result.current.wanted).toBe(true);
    expect(locks[1]!.released).toBe(false);
    await act(async () => second.result.current.setWanted(false));
    second.unmount();
    expect(renderHook(() => useWakeLock()).result.current.wanted).toBe(false);
    expect(locks).toHaveLength(2);
  });

  it("remembered, where the browser wants a tap first: says so, and asks again at the tap", async () => {
    localStorage.setItem("bohfame.cookAwake", "1");
    const no = () => Promise.reject(new DOMException("no", "NotAllowedError"));
    request.mockImplementationOnce(no).mockImplementationOnce(no);
    const { result } = renderHook(() => useWakeLock());
    await act(async () => {});
    expect(result.current.error).toMatch(/Tocca/);
    await act(async () => document.body.click());
    expect(result.current.error).toMatch(/risparmio energetico/);
    await act(async () => document.body.click());
    expect(result.current.error).toBeNull();
    await act(async () => document.body.click());
    expect(request).toHaveBeenCalledTimes(3);
  });

  it("does not keep a lock that arrives after leaving", async () => {
    let answer = (_: Lock) => {};
    request.mockImplementation(() => new Promise((r) => (answer = r)));
    const { result, unmount } = renderHook(() => useWakeLock());
    await act(async () => result.current.setWanted(true));
    unmount();
    const late = new Lock();
    await act(async () => answer(late));
    expect(late.released).toBe(true);
  });

  it("asks again when the page went and came back before the answer", async () => {
    let refuse = () => {};
    request.mockImplementationOnce(() => new Promise((_, no) => (refuse = () => no(new DOMException("hidden", "NotAllowedError")))));
    const { result } = renderHook(() => useWakeLock());
    await act(async () => result.current.setWanted(true));
    await show("hidden");
    await show("visible");
    await act(async () => refuse());
    expect(locks).toHaveLength(1);
    expect(locks[0]!.released).toBe(false);
    expect(result.current.error).toBeNull();
  });

  it("says so when the browser refuses, or takes it back in sight", async () => {
    request.mockRejectedValueOnce(new DOMException("no", "NotAllowedError"));
    const { result } = renderHook(() => useWakeLock());
    await act(async () => result.current.setWanted(true));
    expect(result.current.error).toMatch(/risparmio energetico/);
    await show("visible");
    expect(result.current.error).toBeNull();
    await act(async () => void locks[0]!.release());
    expect(result.current.error).toMatch(/risparmio energetico/);
  });
});
