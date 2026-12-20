import { describe, expect, it } from "vitest";
import { addDays, atTableOn, compareMeals, daysBetween, daysFrom, inWriteWindow, isIsoDate, mondayOf, placeInSlot, readRangeProblem, slotHasRoom, tableSizeOn, weekdayIndex, writeWindow } from "./calendar.ts";

describe("days as plain dates (calendario.md §3.2)", () => {
  it("knows real days", () => {
    expect(isIsoDate("2026-12-20")).toBe(true);
    expect(isIsoDate("2028-02-29")).toBe(true);
    for (const bad of ["2026-02-30", "2027-02-29", "2026-13-01", "2026-1-1", "20-12-2026", ""]) expect(isIsoDate(bad)).toBe(false);
  });

  it("adds days across months, years and the daylight saving changes in Rome", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2027-03-01", -1)).toBe("2027-02-28");
    // Clocks go forward on 28/3/2027 and back on 31/10/2027: a day is still one day.
    expect(addDays("2027-03-27", 1)).toBe("2027-03-28");
    expect(addDays("2027-03-28", 1)).toBe("2027-03-29");
    expect(addDays("2027-10-31", 1)).toBe("2027-11-01");
    expect(daysBetween("2027-03-27", "2027-04-03")).toBe(7);
    expect(daysBetween("2027-10-30", "2027-11-02")).toBe(3);
    expect(() => addDays("2026-02-30", 1)).toThrow(RangeError);
  });

  it("starts weeks on Monday", () => {
    expect(weekdayIndex("2026-12-21")).toBe(0); // lunedì
    expect(weekdayIndex("2026-12-27")).toBe(6); // domenica
    expect(mondayOf("2026-12-20")).toBe("2026-12-14");
    expect(mondayOf("2026-12-21")).toBe("2026-12-21");
    expect(mondayOf("2027-01-03")).toBe("2026-12-28");
    expect(daysFrom("2026-12-21", "2026-12-27")).toEqual(["2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25", "2026-12-26", "2026-12-27"]);
  });
});

describe("the window of the days (§11)", () => {
  it("writes from 14 days ago to 180 ahead, both included", () => {
    expect(writeWindow("2026-12-20")).toEqual({ from: "2026-12-06", to: "2027-06-18" });
    expect(inWriteWindow("2026-12-06", "2026-12-20")).toBe(true);
    expect(inWriteWindow("2026-12-05", "2026-12-20")).toBe(false);
    expect(inWriteWindow("2027-06-18", "2026-12-20")).toBe(true);
    expect(inWriteWindow("2027-06-19", "2026-12-20")).toBe(false);
  });

  it("reads 1 to 42 days in order", () => {
    expect(readRangeProblem("2026-12-21", "2026-12-21")).toBeNull();
    expect(readRangeProblem("2026-12-21", "2027-01-31")).toBeNull(); // 42 days
    expect(readRangeProblem("2026-12-21", "2027-02-01")).toBe("too_long");
    expect(readRangeProblem("2026-12-22", "2026-12-21")).toBe("order");
  });
});

describe("three meals in a place (§3.2, §4.4)", () => {
  it("has room for a third, not a fourth", () => {
    expect(slotHasRoom(0)).toBe(true);
    expect(slotHasRoom(2)).toBe(true);
    expect(slotHasRoom(3)).toBe(false);
  });

  it("appends at the end and closes the holes", () => {
    expect([...placeInSlot(["a", "c"], "d")]).toEqual([["a", 0], ["c", 1], ["d", 2]]);
    expect([...placeInSlot(["a", "b", "c"], null)]).toEqual([["a", 0], ["b", 1], ["c", 2]]);
  });

  it("reorders inside the place, clamping the position", () => {
    expect([...placeInSlot(["a", "b", "c"], "c", 0)]).toEqual([["c", 0], ["a", 1], ["b", 2]]);
    expect([...placeInSlot(["a", "b", "c"], "a", 2)]).toEqual([["b", 0], ["c", 1], ["a", 2]]);
    expect([...placeInSlot(["a", "b"], "x", 9)]).toEqual([["a", 0], ["b", 1], ["x", 2]]);
  });

  it("orders meals by day, place and position", () => {
    const meals = [
      { id: 1, date: "2026-12-22", slot: "lunch" as const, position: 0 },
      { id: 2, date: "2026-12-21", slot: "dessert" as const, position: 0 },
      { id: 3, date: "2026-12-21", slot: "dinner" as const, position: 1 },
      { id: 4, date: "2026-12-21", slot: "dinner" as const, position: 0 },
      { id: 5, date: "2026-12-21", slot: "breakfast" as const, position: 0 },
    ];
    expect(meals.sort(compareMeals).map((m) => m.id)).toEqual([5, 4, 3, 2, 1]);
  });
});

describe("who is at a house table on a day (calendario.md §6, A.1)", () => {
  const bianca = { joinedOn: "2026-12-01", leftOn: null };
  const giulia = { joinedOn: "2026-12-22", leftOn: null };
  const marco = { joinedOn: "2026-11-01", leftOn: "2026-12-23" };

  it("counts who had joined by that day and had not left before it", () => {
    expect(atTableOn(giulia, "2026-12-21")).toBe(false);
    expect(atTableOn(giulia, "2026-12-22")).toBe(true);
    expect(atTableOn(marco, "2026-12-23")).toBe(true);
    expect(atTableOn(marco, "2026-12-24")).toBe(false);
    expect(tableSizeOn([bianca, giulia, marco], "2026-12-21")).toBe(2);
    expect(tableSizeOn([bianca, giulia, marco], "2026-12-23")).toBe(3);
    expect(tableSizeOn([bianca, giulia, marco], "2026-12-24")).toBe(2);
    expect(tableSizeOn([giulia], "2026-12-20")).toBe(0);
  });
});
