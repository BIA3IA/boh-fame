import { CALENDAR_LIMITS, type MealOptionStatus } from "@boh/contracts";
import { describe, expect, it } from "vitest";
import { alternativeRefusal, closeRound, normalizeOptionText, optionsPerPerson, proposalsOpenOn, proposeOption, recipeOptionKey, reopenRound, textOptionKey, undoRefusal } from "./vote.ts";

const DAY = "2026-12-24";
const open = (key: string, proposer: string | null = "anna") => ({ id: `id-${key}`, key, proposer });
const inHouse = { mealDate: DAY, today: DAY, inHouse: true };

describe("the same option twice (§4.4)", () => {
  it("texts match without case, accents, spaces and punctuation around", () => {
    for (const t of ["Pizza fuori", "pizza  fuori", " pizza fuori! ", "«PIZZA FUORI»", "pìzza fuori"]) expect(textOptionKey(t)).toBe("t:pizza fuori");
    expect(textOptionKey("pizza, fuori")).not.toBe(textOptionKey("pizza fuori"));
    // Only punctuation still has a key of its own.
    expect(normalizeOptionText("?!")).toBe("?!");
  });

  it("a recipe and a text are never the same, and a deleted recipe has its own key", () => {
    expect(recipeOptionKey("abc")).toBe("r:abc");
    expect(recipeOptionKey(null)).toBe("r:gone");
    expect(textOptionKey("abc")).not.toBe(recipeOptionKey("abc"));
  });
});

describe("proposing (§4.1, §5.6)", () => {
  it("adds, answers a duplicate with the one there, and refuses past the limits", () => {
    expect(proposeOption([], { key: "r:1", proposer: "anna" }, inHouse)).toEqual({ kind: "add" });
    expect(proposeOption([open("r:1")], { key: "r:1", proposer: "bianca" }, inHouse)).toEqual({ kind: "duplicate", id: "id-r:1" });
    const four = ["1", "2", "3", "4"].map((k) => open(k));
    expect(proposeOption(four, { key: "5", proposer: "anna" }, inHouse)).toEqual({ kind: "refused", why: "person_full" });
    expect(proposeOption(four, { key: "5", proposer: "bianca" }, inHouse)).toEqual({ kind: "add" });
    expect(proposeOption(four, { key: "5", proposer: "anna" }, { ...inHouse, inHouse: false })).toEqual({ kind: "add" });
    const six = [...four, open("5", "bianca"), open("6", null)];
    expect(proposeOption(six, { key: "7", proposer: "giulia" }, inHouse)).toEqual({ kind: "refused", why: "meal_full" });
    // What is there already is not one more.
    expect(proposeOption(six, { key: "3", proposer: "giulia" }, inHouse)).toEqual({ kind: "duplicate", id: "id-3" });
    expect([optionsPerPerson(true), optionsPerPerson(false)]).toEqual([4, 6]);
  });

  it("closes at the end of the meal's day", () => {
    expect(proposalsOpenOn(DAY, DAY)).toBe(true);
    expect(proposalsOpenOn(DAY, "2026-12-25")).toBe(false);
    expect(proposeOption([open("1")], { key: "1", proposer: "anna" }, { ...inHouse, today: "2026-12-25" })).toEqual({ kind: "refused", why: "past" });
  });

  it("an alternative goes on recipes and free texts, not past, not more than ten rounds", () => {
    const at = (kind: "recipe" | "free" | "leftovers" | "undecided", round = 0, date = DAY) => alternativeRefusal({ kind, date, round }, DAY);
    expect([at("recipe"), at("free"), at("free", 9)]).toEqual([null, null, null]);
    expect([at("undecided"), at("leftovers"), at("recipe", 0, "2026-12-23"), at("recipe", 10)]).toEqual(["undecided", "leftovers", "past", "round_limit"]);
  });
});

describe("«Annulla» of a decision (§3.3, A.9)", () => {
  const at = new Date("2026-12-24T10:00:00Z");
  const minutes = (n: number) => new Date(at.getTime() + n * 60_000);
  const meal = { round: 1, version: 5, decidedVersion: 5, decidedAt: at };
  it("only that decision, for ten minutes, and while the meal is the same", () => {
    const seen = { round: 1, decidedVersion: 5 };
    expect(undoRefusal(meal, seen, minutes(10))).toBeNull();
    expect(undoRefusal(meal, seen, minutes(10.1))).toBe("expired");
    expect(undoRefusal({ ...meal, version: 6 }, seen, minutes(1))).toBe("changed");
    expect(undoRefusal({ ...meal, version: 7, decidedVersion: 7 }, seen, minutes(1))).toBe("other_decision");
    expect(undoRefusal({ ...meal, round: 2 }, seen, minutes(1))).toBe("other_decision");
    expect(undoRefusal({ ...meal, decidedAt: null, decidedVersion: null }, seen, minutes(1))).toBe("other_decision");
  });
});

/** Seeded random sequences over one meal (§13, A.8), as the API would apply them. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("properties over random sequences", () => {
  it("a closed option never opens by itself, the limits hold, each closed round has one winner", () => {
    type Row = { id: string; key: string; proposer: string; round: number; status: MealOptionStatus };
    const PEOPLE = ["anna", "bianca", "giulia"];
    let decisions = 0;
    let undone = 0;
    for (let seed = 1; seed <= 1500; seed++) {
      const r = rng(seed);
      const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;
      const house = r() < 0.7;
      const rows: Row[] = [];
      let round = 1;
      let undecided = true;
      let nextId = 0;
      const add = (key: string, proposer: string) => {
        const isOpen = rows.filter((o) => o.status === "open");
        const answer = proposeOption(isOpen, { key, proposer }, { mealDate: DAY, today: DAY, inHouse: house });
        if (answer.kind === "add") rows.push({ id: `${++nextId}`, key, proposer, round, status: "open" });
      };
      for (let step = 0; step < 30; step++) {
        const closedBefore = new Map(rows.filter((o) => o.status !== "open").map((o) => [o.id, o.status]));
        const what = r();
        let undo = false;
        if (undecided && what < 0.6) add(`k${Math.floor(r() * 9)}`, pick(PEOPLE));
        else if (undecided && what < 0.75) {
          const o = rows.filter((x) => x.status === "open");
          if (o.length) pick(o).status = "withdrawn";
        } else if (undecided) {
          const o = rows.filter((x) => x.status === "open");
          if (o.length) {
            const changes = closeRound(rows, round, pick(o).id)!;
            for (const c of changes) rows.find((x) => x.id === c.id)!.status = c.status;
            undecided = false;
            decisions++;
          }
        } else if (what < 0.4) {
          undo = true;
          for (const c of reopenRound(rows, round)) rows.find((x) => x.id === c.id)!.status = c.status;
          undecided = true;
          undone++;
        } else if (alternativeRefusal({ kind: "free", date: DAY, round }, DAY) === null) {
          round++;
          undecided = true;
          add("was", pick(PEOPLE));
          add(`k${Math.floor(r() * 9)}`, pick(PEOPLE));
        }
        // Plain checks, one expect at the end: thousands of sequences, dozens of facts each.
        const isOpen = rows.filter((o) => o.status === "open");
        const wrong: string[] = [];
        if (isOpen.length > CALENDAR_LIMITS.openOptionsPerMeal) wrong.push("more than six open");
        if (new Set(isOpen.map((o) => o.key)).size !== isOpen.length) wrong.push("two open with one key");
        if (PEOPLE.some((p) => isOpen.filter((o) => o.proposer === p).length > optionsPerPerson(house))) wrong.push("too many of one person");
        for (const [id, status] of closedBefore) {
          const now = rows.find((o) => o.id === id)!;
          // Only «Annulla» opens again, and only what that decision had closed.
          if (now.status !== status && !(undo && now.status === "open" && now.round === round && status !== "withdrawn")) wrong.push(`${status} became ${now.status}`);
        }
        for (let n = 1; n <= round; n++) {
          const chosen = rows.filter((o) => o.round === n && o.status === "chosen").length;
          if (chosen !== (n < round || !undecided ? 1 : 0)) wrong.push(`round ${n} has ${chosen} chosen`);
        }
        if (wrong.length) expect.fail(`seed ${seed}, step ${step}: ${wrong.join("; ")}`);
      }
    }
    expect(decisions).toBeGreaterThan(1000);
    expect(undone).toBeGreaterThan(300);
  });

  it("choosing something that isn't open in the round changes nothing", () => {
    const rows = [
      { id: "a", round: 1, status: "discarded" as const },
      { id: "b", round: 2, status: "open" as const },
      { id: "c", round: 2, status: "withdrawn" as const },
    ];
    expect(closeRound(rows, 2, "a")).toBeNull();
    expect(closeRound(rows, 2, "c")).toBeNull();
    expect(closeRound(rows, 2, "b")).toEqual([{ id: "b", status: "chosen" }]);
    expect(reopenRound([{ id: "c", round: 2, status: "withdrawn" }], 2)).toEqual([]);
  });
});
