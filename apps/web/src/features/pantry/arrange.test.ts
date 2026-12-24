import { describe, expect, it } from "vitest";
import { arrange } from "./arrange.ts";

describe("the groups of the pantry on a wide screen", () => {
  it("one takes the row, a few foods in three places share it", () => {
    expect(arrange([])).toEqual([]);
    expect(arrange([3])).toEqual([6]);
    expect(arrange([1, 1])).toEqual([3, 3]);
    expect(arrange([1, 1, 1])).toEqual([2, 2, 2]);
  });

  it("a long one beside a short one is wider", () => {
    expect(arrange([2, 8])).toEqual([2, 4]);
    expect(arrange([8, 4])).toEqual([4, 2]);
    expect(arrange([4, 12, 4, 8])).toEqual([2, 4, 2, 4]);
  });

  it("no nearly empty card beside a very long one, nor one food alone in a whole row", () => {
    expect(arrange([4, 20])).toEqual([6, 6]);
    expect(arrange([1, 1, 1, 1])).toEqual([3, 3, 3, 3]);
  });

  it("every row is full, however many groups and foods", () => {
    for (const counts of [[4, 12, 5, 20], [4, 12, 5, 20, 1], [1, 30, 2], [40, 1, 1, 1]]) {
      const spans = arrange(counts);
      expect(spans).toHaveLength(counts.length);
      let row = 0;
      for (const span of spans) {
        row += span;
        expect(row).toBeLessThanOrEqual(6);
        if (row === 6) row = 0;
      }
      expect(row).toBe(0);
    }
  });
});
