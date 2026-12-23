import type { ShelfLife } from "@boh/contracts";
import { describe, expect, it } from "vitest";
import { addDays, daysBetween } from "../calendar/calendar.ts";
import { zonedDate } from "../cost/time.ts";
import { classifyExpiry, defaultStorageFor, isLotExpired, isPastUsualLife, suggestExpiry, useSoonSignal } from "./expiry.ts";

const panna: ShelfLife = {
  defaultStorage: "pantry",
  pantry: { closed: { min: 90, max: 180 } },
  fridge: { closed: { min: 90, max: 180 }, open: { min: 2, max: 3 } },
};

const pollo: ShelfLife = {
  defaultStorage: "fridge",
  fridge: { closed: { min: 2, max: 3 }, open: { min: 1, max: 2 } },
  freezer: { closed: { min: 90, max: 180 } },
};

describe("addDays & daysBetween", () => {
  it("handles month/year boundaries and leap years without DST drift", () => {
    expect(addDays("2026-12-30", 5)).toBe("2027-01-04");
    expect(addDays("2028-02-28", 2)).toBe("2028-03-01");
    expect(daysBetween("2026-12-21", "2026-12-21")).toBe(0);
    expect(daysBetween("2026-12-21", "2026-12-24")).toBe(3);
    expect(daysBetween("2026-12-21", "2026-12-20")).toBe(-1);
  });
});

describe("defaultStorageFor", () => {
  it("prefers explicit shelfLife.defaultStorage over department", () => {
    expect(defaultStorageFor(panna, "latticini_uova")).toBe("pantry");
    expect(defaultStorageFor(pollo, "carne_pesce")).toBe("fridge");
  });

  it("falls back to department when shelfLife has no defaultStorage", () => {
    expect(defaultStorageFor(null, "surgelati")).toBe("freezer");
    expect(defaultStorageFor(null, "latticini_uova")).toBe("fridge");
    expect(defaultStorageFor(null, "dispensa")).toBe("pantry");
    expect(defaultStorageFor(null, "altro")).toBeNull();
    expect(defaultStorageFor(null, null)).toBeNull();
  });

  it("falls back to first closed place in shelfLife when department is altro", () => {
    expect(defaultStorageFor({ freezer: { closed: { min: 60 } } }, "altro")).toBe("freezer");
  });
});

describe("suggestExpiry", () => {
  const today = "2026-12-21";

  it("add: uses the conservative minimum from purchasedOn (or today)", () => {
    expect(suggestExpiry({ shelfLife: panna, action: "add", storage: "pantry", today })).toBe("2027-03-21");
    expect(suggestExpiry({ shelfLife: panna, action: "add", storage: "pantry", today, purchasedOn: "2026-12-10" })).toBe("2027-03-10");
  });

  it("add: never overwrites a user-written date (or legacy date with null source)", () => {
    expect(
      suggestExpiry({
        shelfLife: panna,
        action: "add",
        storage: "pantry",
        today,
        currentExpiresOn: "2027-05-01",
        currentSource: "user",
      }),
    ).toBe("2027-05-01");
    expect(
      suggestExpiry({
        shelfLife: panna,
        action: "add",
        storage: "pantry",
        today,
        currentExpiresOn: "2027-05-01",
        currentSource: null,
      }),
    ).toBe("2027-05-01");
  });

  it("add: recalculates when currentExpiresOn was suggested", () => {
    expect(
      suggestExpiry({
        shelfLife: pollo,
        action: "add",
        storage: "fridge",
        today,
        currentExpiresOn: "2027-03-01",
        currentSource: "suggested",
      }),
    ).toBe("2026-12-23");
  });

  it("open: proposes the closer of today + open.min and currentExpiresOn", () => {
    // Panna expiring in March opened today in fridge -> today + 2 days
    expect(
      suggestExpiry({
        shelfLife: panna,
        action: "open",
        storage: "fridge",
        today,
        currentExpiresOn: "2027-03-21",
        currentSource: "user",
      }),
    ).toBe("2026-12-23");

    // Current date is already tomorrow, closer than open.min (2 days) -> keeps tomorrow
    expect(
      suggestExpiry({
        shelfLife: panna,
        action: "open",
        storage: "fridge",
        today,
        currentExpiresOn: "2026-12-22",
        currentSource: "user",
      }),
    ).toBe("2026-12-22");

    // Without current date -> today + open.min
    expect(suggestExpiry({ shelfLife: panna, action: "open", storage: "fridge", today })).toBe("2026-12-23");
  });

  it("to_freezer: replaces current date with today + freezer.closed.min", () => {
    expect(
      suggestExpiry({
        shelfLife: pollo,
        action: "to_freezer",
        storage: "freezer",
        today,
        currentExpiresOn: "2026-12-23",
        currentSource: "user",
      }),
    ).toBe("2027-03-21");
  });

  it("from_freezer: replaces current date with today + fridge.open.min", () => {
    expect(
      suggestExpiry({
        shelfLife: pollo,
        action: "from_freezer",
        storage: "fridge",
        today,
        currentExpiresOn: "2027-03-21",
        currentSource: "suggested",
      }),
    ).toBe("2026-12-22");
  });

  it("returns null when catalogue has no shelfLife or lacks duration for place/state", () => {
    expect(suggestExpiry({ shelfLife: null, action: "add", storage: "fridge", today })).toBeNull();
    expect(suggestExpiry({ shelfLife: panna, action: "open", storage: "pantry", today })).toBeNull();
    expect(suggestExpiry({ shelfLife: panna, action: "to_freezer", storage: "freezer", today })).toBeNull();
    expect(suggestExpiry({ shelfLife: { pantry: { closed: { min: 30 } } }, action: "from_freezer", storage: "fridge", today })).toBeNull();
    expect(suggestExpiry({ shelfLife: panna, action: "add", storage: null, today })).toBeNull();
  });
});

describe("classifyExpiry & useSoonSignal (Europe/Rome)", () => {
  it("classifies none, expired, expiring (0–3 days), and ok (>3 days)", () => {
    // 2026-12-20T23:30:00Z is already 2026-12-21 in Europe/Rome (UTC+1)
    const today = zonedDate(new Date("2026-12-20T23:30:00Z"));
    expect(today).toBe("2026-12-21");

    expect(classifyExpiry(null, today)).toEqual({ status: "none", daysLeft: null });
    expect(classifyExpiry("2026-12-20", today)).toEqual({ status: "expired", daysLeft: -1 });
    expect(classifyExpiry("2026-12-21", today)).toEqual({ status: "expiring", daysLeft: 0 });
    expect(classifyExpiry("2026-12-22", today)).toEqual({ status: "expiring", daysLeft: 1 });
    expect(classifyExpiry("2026-12-23", today)).toEqual({ status: "expiring", daysLeft: 2 });
    expect(classifyExpiry("2026-12-24", today)).toEqual({ status: "expiring", daysLeft: 3 });
    expect(classifyExpiry("2026-12-25", today)).toEqual({ status: "ok", daysLeft: 4 });
  });

  it("computes useSoonSignal: 1 for 0-1d, 0.6 for 2-3d, 0 for expired/undated/absent/>3d, max per ingredient", () => {
    const today = "2026-12-21";
    const signal = useSoonSignal(
      [
        { ingredientId: "today", quantityState: "known", expiresOn: "2026-12-21" },
        { ingredientId: "tomorrow", quantityState: "present_unknown", expiresOn: "2026-12-22" },
        { ingredientId: "two-days", quantityState: "known", expiresOn: "2026-12-23" },
        { ingredientId: "three-days", quantityState: "known", expiresOn: "2026-12-24" },
        { ingredientId: "four-days", quantityState: "known", expiresOn: "2026-12-25" },
        { ingredientId: "expired", quantityState: "known", expiresOn: "2026-12-20" },
        { ingredientId: "undated", quantityState: "known", expiresOn: null },
        { ingredientId: "absent", quantityState: "absent", expiresOn: "2026-12-21" },
        // Multi-lot: takes the highest non-absent score
        { ingredientId: "multi", quantityState: "known", expiresOn: "2026-12-24" },
        { ingredientId: "multi", quantityState: "known", expiresOn: "2026-12-22" },
      ],
      today,
    );

    expect(signal.get("today")).toBe(1);
    expect(signal.get("tomorrow")).toBe(1);
    expect(signal.get("two-days")).toBe(0.6);
    expect(signal.get("three-days")).toBe(0.6);
    expect(signal.get("four-days")).toBe(0);
    expect(signal.get("expired")).toBe(0);
    expect(signal.get("undated")).toBe(0);
    expect(signal.get("absent")).toBe(0);
    expect(signal.get("multi")).toBe(1);
  });
});


describe("confirmed expiry availability", () => {
  it("uses the supplied Rome day, including midnight and daylight saving", () => {
    for (const instant of ["2026-12-20T23:30:00Z", "2026-06-20T22:30:00Z"]) {
      const today = zonedDate(new Date(instant));
      expect(isLotExpired({ expiresOn: today }, today)).toBe(false);
      expect(isLotExpired({ expiresOn: addDays(today, -1) }, today)).toBe(true);
      expect(isLotExpired({ expiresOn: null }, today)).toBe(false);
    }
  });
});

describe("isPastUsualLife", () => {
  const food = { shelfLife: { defaultStorage: "fridge", fridge: { closed: { min: 5, max: 7 }, open: { min: 2 } } }, department: "latticini_uova" } as const;
  const lot = { expiresOn: null, storage: null, openedOn: null, touchedOn: "2026-12-10" };

  it("counts from the last day it was touched, on the longest time of its place", () => {
    expect(isPastUsualLife(lot, food, "2026-12-17")).toBe(false);
    expect(isPastUsualLife(lot, food, "2026-12-18")).toBe(true);
  });

  it("once opened, counts from there on the opened time", () => {
    expect(isPastUsualLife({ ...lot, openedOn: "2026-12-08" }, food, "2026-12-10")).toBe(false);
    expect(isPastUsualLife({ ...lot, openedOn: "2026-12-08" }, food, "2026-12-11")).toBe(true);
  });

  it("a confirmed date wins, and a food or a place without a time says nothing", () => {
    expect(isPastUsualLife({ ...lot, expiresOn: "2026-12-30" }, food, "2027-06-01")).toBe(false);
    expect(isPastUsualLife({ ...lot, storage: "freezer" }, food, "2027-06-01")).toBe(false);
    expect(isPastUsualLife(lot, { shelfLife: null, department: "altro" }, "2027-06-01")).toBe(false);
  });
});
