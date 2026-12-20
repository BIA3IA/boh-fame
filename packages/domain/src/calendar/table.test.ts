import { describe, expect, it } from "vitest";
import { followedServings, mealIsOpen, splitTable, tableWarning } from "./table.ts";

const anna = { id: "anna", joinedOn: "2026-12-01", leftOn: null };
const marco = { id: "marco", joinedOn: "2026-12-01", leftOn: null };
const ugo = { id: "ugo", joinedOn: "2026-12-01", leftOn: "2026-12-22" };
const rita = { id: "rita", joinedOn: "2026-12-24", leftOn: null };

describe("who is at the table (calendario.md §6)", () => {
  it("is the members in the house that day, minus «Non ci sono»", () => {
    const t = splitTable([anna, marco, ugo, rita], new Set(["marco"]), "2026-12-23");
    expect(t.present.map((m) => m.id)).toEqual(["anna"]);
    expect(t.absent.map((m) => m.id)).toEqual(["marco"]);
  });

  it("keeps who left up to their last day, and takes who joins from their first", () => {
    expect(splitTable([ugo, rita], new Set(), "2026-12-22").present.map((m) => m.id)).toEqual(["ugo"]);
    expect(splitTable([ugo, rita], new Set(), "2026-12-24").present.map((m) => m.id)).toEqual(["rita"]);
  });

  it("ignores the absence of someone not in the house that day", () => {
    const t = splitTable([anna, rita], new Set(["rita"]), "2026-12-23");
    expect(t.present.map((m) => m.id)).toEqual(["anna"]);
    expect(t.absent).toEqual([]);
  });
});

describe("people that follow the table (§3.3)", () => {
  it("are members present plus guests", () => {
    expect(followedServings(2, 0, 4)).toBe(2);
    expect(followedServings(2, 2, 2)).toBe(4);
  });
  it("never go past 50", () => {
    expect(followedServings(6, 60, 2)).toBe(50);
  });
  it("keep their number when nobody is at the table: a recipe meal always has people", () => {
    expect(followedServings(0, 0, 3)).toBe(3);
  });
  it("change only while the meal is open, from today on", () => {
    expect(mealIsOpen("2026-12-20", "2026-12-20")).toBe(true);
    expect(mealIsOpen("2026-12-19", "2026-12-20")).toBe(false);
  });
});

describe("«Qualcuno a tavola non può mangiarla» (§6, condivisione.md §7.1)", () => {
  const ok = { kind: "hidden", cannotEat: false } as const;
  const cannot = { kind: "hidden", cannotEat: true } as const;

  it("says nothing when everyone can eat it", () => {
    expect(tableWarning([{ kind: "me", cannotEat: [] }, ok, ok])).toBeNull();
  });

  it("says «someone» with at least two others the reader can't see", () => {
    expect(tableWarning([{ kind: "me", cannotEat: [] }, cannot, ok])).toEqual({ you: null, yourGuests: [], someone: true });
    // The reader need not be at the table: two others are still two.
    expect(tableWarning([cannot, ok])?.someone).toBe(true);
  });

  it("stays silent with only one other: it would point at that person", () => {
    expect(tableWarning([{ kind: "me", cannotEat: [] }, cannot])).toBeNull();
    expect(tableWarning([cannot])).toBeNull();
  });

  it("does not count the reader's own guests among the two", () => {
    // A house of two with my guest: the warning would point at the other member.
    expect(tableWarning([{ kind: "me", cannotEat: [] }, cannot, { kind: "my_guest", id: "luca", cannotEat: false }])).toBeNull();
  });

  it("gives the reader their own detail and their own guests, always", () => {
    expect(tableWarning([{ kind: "me", cannotEat: ["arachidi"] }])).toEqual({ you: ["arachidi"], yourGuests: [], someone: false });
    expect(tableWarning([{ kind: "me", cannotEat: [] }, { kind: "my_guest", id: "luca", cannotEat: true }, cannot])).toEqual({ you: null, yourGuests: ["luca"], someone: false });
  });
});
