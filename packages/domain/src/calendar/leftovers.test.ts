import { describe, expect, it } from "vitest";
import { countedLeftovers, defaultLeftoversPlace, leftoversPlaceProblem, leftoversProblem, leftoversTitle, peopleToCookFor } from "./leftovers.ts";

/** «Avanzi» (docs/algoritmi/calendario.md §5). */

const MON_DINNER = { date: "2026-12-21", slot: "dinner" } as const;
const origin = { ...MON_DINNER, kind: "recipe", skipped: false };
const at = (date: string, slot: "breakfast" | "lunch" | "dinner" | "dessert" = "lunch", servings = 2, position = 0) => ({ date, slot, position, servings });

describe("where leftovers go", () => {
  it("after their meal, also on the same day, and at most seven days later", () => {
    expect(leftoversPlaceProblem(at("2026-12-22"), MON_DINNER)).toBeNull();
    expect(leftoversPlaceProblem(at("2026-12-21", "dessert"), MON_DINNER)).toBeNull();
    expect(leftoversPlaceProblem(at("2026-12-28"), MON_DINNER)).toBeNull();
    expect(leftoversPlaceProblem(at("2026-12-29", "breakfast"), MON_DINNER)).toBe("too_far");
    expect(leftoversPlaceProblem(at("2026-12-21", "lunch"), MON_DINNER)).toBe("after");
    expect(leftoversPlaceProblem(at("2026-12-20"), MON_DINNER)).toBe("after");
    // The order inside one place says nothing about time.
    expect(leftoversPlaceProblem(at("2026-12-21", "dinner", 2, 5), MON_DINNER)).toBe("after");
  });

  it("goes over the end of the month and of the year", () => {
    const eve = { date: "2026-12-31", slot: "dinner" } as const;
    expect(defaultLeftoversPlace(eve)).toEqual({ date: "2027-01-01", slot: "lunch" });
    expect(leftoversPlaceProblem(at("2027-01-07"), eve)).toBeNull();
    expect(leftoversPlaceProblem(at("2027-01-08"), eve)).toBe("too_far");
  });
});

describe("which leftovers count", () => {
  it("says why they don't", () => {
    const left = at("2026-12-22");
    expect(leftoversProblem(left, origin)).toBeNull();
    expect(leftoversProblem(left, null)).toBe("gone");
    expect(leftoversProblem(left, { ...origin, kind: "free" })).toBe("gone");
    expect(leftoversProblem(left, { ...origin, kind: "undecided" })).toBe("undecided");
    expect(leftoversProblem(left, { ...origin, skipped: true })).toBe("skipped");
    expect(leftoversProblem(left, { ...origin, date: "2026-12-23" })).toBe("after");
    expect(leftoversProblem(left, { ...origin, date: "2026-12-14" })).toBe("too_far");
  });

  it("2 + 2 is 4, in the calendar's order", () => {
    const counted = countedLeftovers(origin, [at("2026-12-23", "lunch", 1), at("2026-12-20", "lunch", 9), at("2026-12-22")]);
    expect(counted.map((l) => l.date)).toEqual(["2026-12-22", "2026-12-23"]);
    expect(peopleToCookFor({ servings: 2, cookedServings: null }, [counted[0]!])).toBe(4);
    expect(peopleToCookFor({ servings: 2, cookedServings: null }, counted)).toBe(5);
    expect(peopleToCookFor({ servings: 2, cookedServings: null }, [])).toBe(2);
  });

  it("once cooked, it is for whom it was cooked; unknown people stay unknown", () => {
    expect(peopleToCookFor({ servings: 2, cookedServings: 4 }, [])).toBe(4);
    expect(peopleToCookFor({ servings: null, cookedServings: null }, [at("2026-12-22")])).toBeNull();
  });
});

it("the title stays within what a title may be", () => {
  expect(leftoversTitle("Carbonara")).toBe("Avanzi di Carbonara");
  expect(leftoversTitle("x".repeat(200))).toHaveLength(200);
});
