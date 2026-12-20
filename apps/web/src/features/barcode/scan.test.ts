import { gs1CheckDigit } from "@boh/domain";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DetectedCode, Detector } from "./detector.ts";
import { syntheticCode } from "./fakes.ts";
import { createConfirmer, MIN_INTERVAL_MS, startScanLoop } from "./scan.ts";

const A = syntheticCode(1);
const B = syntheticCode(2);
const ean = (rawValue: string, format = "ean_13"): DetectedCode => ({ rawValue, format });

describe("a code counts when read twice in a row", () => {
  it("accepts the second equal reading, in its single form", () => {
    const confirm = createConfirmer();
    expect(confirm([ean(A)])).toBeNull();
    expect(confirm([ean(A)])).toEqual({ gtin: A, kind: "gtin", format: "ean_13", via: "camera" });
  });

  it("starts over on a different code, not on a frame with nothing in it", () => {
    const confirm = createConfirmer();
    expect(confirm([ean(A)])).toBeNull();
    expect(confirm([ean(B)])).toBeNull();
    expect(confirm([])).toBeNull();
    expect(confirm([ean(B)])?.gtin).toBe(B);
  });

  it("ignores readings parseBarcode refuses and formats that are not on food", () => {
    const confirm = createConfirmer();
    const wrongCheck = `${A.slice(0, 12)}${(Number(A.at(-1)) + 1) % 10}`;
    for (let i = 0; i < 3; i++) expect(confirm([ean(wrongCheck), { rawValue: "https://example.org", format: "qr_code" }])).toBeNull();
    // A UPC-A is the same product as its EAN-13 with a 0 in front.
    const upc = `95212345678${gs1CheckDigit("95212345678")}`;
    expect(confirm([ean(upc, "upc_a")])).toBeNull();
    expect(confirm([ean(upc, "upc_a")])?.gtin).toBe(`0${upc}`);
  });
});

describe("the reading loop", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const video = () => {
    const v = document.createElement("video");
    Object.defineProperty(v, "readyState", { value: 4 });
    return v;
  };

  it("reads at most 5 times a second, never two at once, and stops on a code", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    let calls = 0;
    const detector: Detector = {
      detect: vi.fn(async () => {
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        calls++;
        // A slow phone: each reading takes longer than the interval.
        await new Promise((r) => setTimeout(r, 300));
        inFlight--;
        return calls >= 3 ? [ean(A)] : [];
      }),
    };
    const onCode = vi.fn();
    startScanLoop({ video: video(), detector, onCode, now: () => Date.now() });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(maxInFlight).toBe(1);
    expect(onCode).toHaveBeenCalledTimes(1);
    expect(onCode).toHaveBeenCalledWith(expect.objectContaining({ gtin: A }));
    // Third and fourth readings found it; nothing after that.
    expect(calls).toBe(4);
  });

  it("keeps 200 ms between readings when the reader is fast", async () => {
    const times: number[] = [];
    const detector: Detector = {
      detect: vi.fn(() => {
        times.push(Date.now());
        return Promise.resolve([]);
      }),
    };
    const stop = startScanLoop({ video: video(), detector, onCode: vi.fn(), now: () => Date.now() });
    await vi.advanceTimersByTimeAsync(1_000);
    stop();
    expect(times.length).toBeGreaterThanOrEqual(4);
    expect(times.length).toBeLessThanOrEqual(6);
    for (let i = 1; i < times.length; i++) expect(times[i]! - times[i - 1]!).toBeGreaterThanOrEqual(MIN_INTERVAL_MS);
  });

  it("stops reading when stopped", async () => {
    const detector: Detector = { detect: vi.fn(() => Promise.resolve([])) };
    const stop = startScanLoop({ video: video(), detector, onCode: vi.fn(), now: () => Date.now() });
    await vi.advanceTimersByTimeAsync(450);
    stop();
    const n = vi.mocked(detector.detect).mock.calls.length;
    await vi.advanceTimersByTimeAsync(2_000);
    expect(vi.mocked(detector.detect).mock.calls.length).toBe(n);
  });

  it("waits for a frame before asking the reader", async () => {
    const v = document.createElement("video");
    let ready = 0;
    Object.defineProperty(v, "readyState", { get: () => ready });
    const detector: Detector = { detect: vi.fn(() => Promise.resolve([])) };
    const stop = startScanLoop({ video: v, detector, onCode: vi.fn(), now: () => Date.now() });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(detector.detect).not.toHaveBeenCalled();
    ready = 4;
    await vi.advanceTimersByTimeAsync(400);
    expect(detector.detect).toHaveBeenCalled();
    stop();
  });
});
