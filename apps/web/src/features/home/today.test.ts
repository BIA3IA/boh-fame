import { describe, expect, it } from "vitest";
import { picksOfTheDay } from "./today.ts";

const items = Array.from({ length: 18 }, (_, i) => ({ id: `r${String(i).padStart(2, "0")}` }));

describe("picksOfTheDay", () => {
  it("is the same all day and for any input order", () => {
    const a = picksOfTheDay(items, "2026-12-18", 8);
    const b = picksOfTheDay([...items].reverse(), "2026-12-18", 8);
    expect(a).toEqual(b);
    expect(a).toHaveLength(8);
    expect(new Set(a.map((r) => r.id)).size).toBe(8);
  });

  it("changes from one day to the next", () => {
    expect(picksOfTheDay(items, "2026-12-18", 8)).not.toEqual(picksOfTheDay(items, "2026-12-19", 8));
  });

  it("returns what there is when the catalog is small", () => {
    expect(picksOfTheDay(items.slice(0, 3), "2026-12-18", 8)).toHaveLength(3);
    expect(picksOfTheDay([], "2026-12-18", 8)).toEqual([]);
  });
});
