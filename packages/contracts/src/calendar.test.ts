import { describe, expect, it } from "vitest";
import { CALENDAR_LIMITS, CalendarPatch, IsoDate, MealCopy, MealCreate, MealSwap, MealUpdate } from "./index.ts";

const ID = "00000000-0000-4000-8000-000000000001";

describe("calendar contracts (calendario.md A.5)", () => {
  it("accepts only real days", () => {
    expect(IsoDate.safeParse("2026-12-21").success).toBe(true);
    expect(IsoDate.safeParse("2028-02-29").success).toBe(true);
    for (const bad of ["2026-02-30", "2027-02-29", "21/12/2026", "2026-12-21T00:00:00Z", ""]) expect(IsoDate.safeParse(bad).success).toBe(false);
  });

  it("creates a recipe meal with people or the default, and a free one with a short text", () => {
    expect(MealCreate.parse({ kind: "recipe", date: "2026-12-21", slot: "dinner", recipeId: ID })).toEqual({ kind: "recipe", date: "2026-12-21", slot: "dinner", recipeId: ID, servings: null, note: null });
    expect(MealCreate.safeParse({ kind: "recipe", date: "2026-12-21", slot: "dinner", recipeId: ID, servings: 0 }).success).toBe(false);
    expect(MealCreate.safeParse({ kind: "recipe", date: "2026-12-21", slot: "dinner", recipeId: ID, servings: 51 }).success).toBe(false);
    expect(MealCreate.safeParse({ kind: "recipe", date: "2026-12-21", slot: "dinner", recipeId: ID, servings: 2.5 }).success).toBe(false);
    expect(MealCreate.parse({ kind: "free", date: "2026-12-26", slot: "dinner", text: "  pizza fuori  ", note: "  " })).toMatchObject({ text: "pizza fuori", note: null });
    expect(MealCreate.safeParse({ kind: "free", date: "2026-12-26", slot: "dinner", text: "x".repeat(CALENDAR_LIMITS.freeText + 1) }).success).toBe(false);
    expect(MealCreate.safeParse({ kind: "free", date: "2026-12-26", slot: "dinner", text: "ok", note: "n".repeat(CALENDAR_LIMITS.note + 1) }).success).toBe(false);
    expect(MealCreate.safeParse({ kind: "free", date: "2026-12-26", slot: "brunch", text: "ok" }).success).toBe(false);
    // Leftovers arrive with step 9.
    expect(MealCreate.safeParse({ kind: "leftovers", date: "2026-12-26", slot: "lunch", leftoversOfMealId: ID, servings: 2 }).success).toBe(false);
  });

  it("changes something, with a version, a position in 0–2", () => {
    expect(MealUpdate.safeParse({ expectedVersion: 0 }).success).toBe(false);
    expect(MealUpdate.safeParse({ expectedVersion: 0, position: 3 }).success).toBe(false);
    expect(MealUpdate.parse({ expectedVersion: 2, note: "" })).toEqual({ expectedVersion: 2, note: null });
    expect(MealUpdate.parse({ expectedVersion: 2, date: "2026-12-24", slot: "lunch" })).toEqual({ expectedVersion: 2, date: "2026-12-24", slot: "lunch" });
  });

  it("swaps two different meals and copies into a day and place", () => {
    expect(MealSwap.safeParse({ first: { id: ID, expectedVersion: 0 }, second: { id: ID, expectedVersion: 0 } }).success).toBe(false);
    expect(MealCopy.safeParse({ date: "2026-12-24", slot: "dessert" }).success).toBe(true);
  });

  it("pins only the optional places, once each", () => {
    expect(CalendarPatch.parse({ expectedVersion: 0, pinnedSlots: ["dessert", "breakfast", "dessert"] }).pinnedSlots).toEqual(["dessert", "breakfast"]);
    expect(CalendarPatch.safeParse({ expectedVersion: 0, pinnedSlots: ["dinner"] }).success).toBe(false);
  });
});
