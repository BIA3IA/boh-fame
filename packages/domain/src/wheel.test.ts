import { describe, expect, it } from "vitest";
import { pickWheelIndex, wheelIndexAt, wheelSliceCenter, wheelTargetRotation } from "./wheel.ts";

describe("pickWheelIndex", () => {
  it("maps [0, 1) uniformly onto the slices", () => {
    expect(pickWheelIndex(4, () => 0)).toBe(0);
    expect(pickWheelIndex(4, () => 0.2499)).toBe(0);
    expect(pickWheelIndex(4, () => 0.25)).toBe(1);
    expect(pickWheelIndex(4, () => 0.999999)).toBe(3);
    expect(pickWheelIndex(1, () => 0.7)).toBe(0);
  });

  it("refuses empty wheels and bad random sources", () => {
    expect(() => pickWheelIndex(0, () => 0.5)).toThrow(RangeError);
    expect(() => pickWheelIndex(3, () => 1)).toThrow(RangeError);
    expect(() => pickWheelIndex(3, () => Number.NaN)).toThrow(RangeError);
  });
});

describe("wheel geometry", () => {
  it("lays slices clockwise from 12 o'clock", () => {
    expect(wheelSliceCenter(0, 4)).toBe(45);
    expect(wheelSliceCenter(3, 4)).toBe(315);
    expect(wheelIndexAt(0, 4)).toBe(0);
    // Turning the wheel 90° clockwise brings the last slice under the pointer.
    expect(wheelIndexAt(90, 4)).toBe(3);
    expect(wheelIndexAt(-90, 4)).toBe(1);
  });

  it("lands every slice under the pointer, from any start, with any jitter", () => {
    for (const count of [1, 2, 3, 5, 8, 13, 24]) {
      for (let index = 0; index < count; index++) {
        for (const from of [0, 17, 359.5, 7200 + 123]) {
          for (const jitter of [-1, -0.5, 0, 0.5, 1]) {
            const to = wheelTargetRotation(index, count, { from, turns: 4, jitter });
            expect(wheelIndexAt(to, count)).toBe(index);
            expect(to - from).toBeGreaterThanOrEqual(4 * 360);
            expect(to - from).toBeLessThan(5 * 360);
          }
        }
      }
    }
  });

  it("validates its input", () => {
    expect(() => wheelTargetRotation(3, 3)).toThrow(RangeError);
    expect(() => wheelTargetRotation(0, 0)).toThrow(RangeError);
  });
});
