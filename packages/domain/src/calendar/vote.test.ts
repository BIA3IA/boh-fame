import { CALENDAR_LIMITS, type MealOptionStatus } from "@boh/contracts";
import { describe, expect, it } from "vitest";
import { pickWheelIndex } from "../wheel.ts";
import { alternativeRefusal, closeOutcome, closeRound, closeRuleFits, closingTime, deadlineFor, defaultDeadline, defaultWheelScope, movedDeadline, normalizeOptionText, rankOptions, type BallotOption, optionsPerPerson, proposalsOpenOn, proposeOption, recipeOptionKey, reopenRound, textOptionKey, undoRefusal, wheelSlices } from "./vote.ts";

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
    // What was cooked is no longer to choose, also past its day (calendario.md §9.1).
    expect(alternativeRefusal({ kind: "recipe", date: DAY, round: 0, cooked: true }, DAY)).toBe("cooked");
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

const ballot = (id: string, voters: string[], over: Partial<BallotOption> = {}): BallotOption => ({ id, position: Number(id.replace(/\D/g, "")) || 0, wasMeal: false, selectable: true, voters, ...over });
const table = (...ids: string[]) => new Set(ids);

describe("who counts and who is ahead (§5.4)", () => {
  it("counts only who is at the table: an absence takes the vote away, coming back gives it back", () => {
    const options = [ballot("o1", ["bianca", "giulia"]), ballot("o2", ["anna"])];
    expect(rankOptions(options, table("bianca", "giulia", "anna")).map((r) => [r.id, r.votes, r.standing])).toEqual([["o1", 2, "leading"], ["o2", 1, "none"]]);
    expect(rankOptions(options, table("bianca", "anna")).map((r) => [r.id, r.votes, r.standing])).toEqual([["o1", 1, "tied"], ["o2", 1, "tied"]]);
    expect(rankOptions(options, table("anna")).map((r) => [r.id, r.votes, r.standing])).toEqual([["o2", 1, "leading"], ["o1", 0, "none"]]);
    // Two votes of the same person are one.
    expect(rankOptions([ballot("o1", ["anna", "anna"])], table("anna"))[0]!.votes).toBe(1);
  });

  it("on a tie what was there is ahead; otherwise the order of proposal only lines the rows up", () => {
    const first = ballot("o1", ["a"]);
    const second = ballot("o2", ["b"]);
    expect(rankOptions([second, first], table("a", "b")).map((r) => [r.id, r.standing])).toEqual([["o1", "tied"], ["o2", "tied"]]);
    expect(rankOptions([first, { ...second, wasMeal: true }], table("a", "b")).map((r) => [r.id, r.standing])).toEqual([["o2", "leading"], ["o1", "none"]]);
    // More votes beat what was there.
    expect(rankOptions([ballot("o1", ["a", "b"]), ballot("o2", ["a"], { wasMeal: true })], table("a", "b"))[0]).toMatchObject({ id: "o1", standing: "leading" });
  });

  it("without votes nobody is ahead, not even what was there; what can't be chosen never is", () => {
    expect(rankOptions([ballot("o1", []), ballot("o2", [], { wasMeal: true })], table("a")).map((r) => r.standing)).toEqual(["none", "none"]);
    expect(rankOptions([ballot("o1", ["a", "b"], { selectable: false }), ballot("o2", ["a"])], table("a", "b")).map((r) => [r.id, r.standing])).toEqual([["o1", "none"], ["o2", "leading"]]);
  });

  it("the deadline: one ahead wins, a tie goes to the wheel, no vote that counts decides nothing (§5.5)", () => {
    const close = (options: BallotOption[], seated = table("a", "b"), draws = 0) => closeOutcome(rankOptions(options, seated), draws);
    expect(close([ballot("o1", ["a", "b"]), ballot("o2", ["a"])])).toEqual({ kind: "winner", id: "o1", votes: 2 });
    expect(close([ballot("o1", ["a"], { wasMeal: true }), ballot("o2", ["b"])])).toEqual({ kind: "winner", id: "o1", votes: 1 });
    expect(close([ballot("o1", ["a"]), ballot("o2", ["b"])])).toEqual({ kind: "wheel" });
    // The last spin left is the 20th; after it a tie is decided by hand.
    expect(close([ballot("o1", ["a"]), ballot("o2", ["b"])], undefined, 19)).toEqual({ kind: "wheel" });
    expect(close([ballot("o1", ["a"]), ballot("o2", ["b"])], undefined, 20)).toEqual({ kind: "unresolved", reason: "tie" });
    expect(close([ballot("o1", ["a", "b"]), ballot("o2", ["a"])], undefined, 20)).toMatchObject({ kind: "winner" });
    expect(close([ballot("o1", ["marco"])])).toEqual({ kind: "unresolved", reason: "no_votes" });
    expect(close([])).toEqual({ kind: "unresolved", reason: "no_votes" });
    expect(close([ballot("o1", [], { selectable: false })])).toEqual({ kind: "unresolved", reason: "unavailable" });
    expect(close([ballot("o1", ["a"], { selectable: false }), ballot("o2", [])])).toEqual({ kind: "unresolved", reason: "unavailable" });
  });
});

describe("the slices of the wheel (§6.1)", () => {
  const ids = (options: BallotOption[], scope: "tied" | "all") => wheelSlices(rankOptions(options, table("a", "b")), scope).map((o) => o.id);
  const scopeOf = (options: BallotOption[]) => defaultWheelScope(rankOptions(options, table("a", "b")));

  it("only the tied ones, or all; the tied ones first when there are", () => {
    const tie = [ballot("o1", ["a"]), ballot("o2", ["b"]), ballot("o3", [])];
    expect(ids(tie, "tied")).toEqual(["o1", "o2"]);
    expect(ids(tie, "all")).toEqual(["o1", "o2", "o3"]);
    expect(scopeOf(tie)).toBe("tied");
    // One ahead, or no vote at all: nothing is tied, and the wheel offers them all.
    for (const options of [[ballot("o1", ["a", "b"]), ballot("o2", ["b"])], [ballot("o1", []), ballot("o2", [])]]) {
      expect(ids(options, "tied")).toEqual([]);
      expect(scopeOf(options)).toBe("all");
      expect(ids(options, "all")).toHaveLength(2);
    }
  });

  it("never what can't be chosen, and never fewer than two", () => {
    expect(ids([ballot("o1", ["a"]), ballot("o2", ["b"], { selectable: false }), ballot("o3", [])], "all")).toEqual(["o1", "o3"]);
    expect(ids([ballot("o1", ["a"]), ballot("o2", ["b"], { selectable: false })], "all")).toEqual([]);
    expect(ids([ballot("o1", ["a"])], "all")).toEqual([]);
    expect(ids([], "all")).toEqual([]);
  });
});

describe("the deadline, in Rome (§5.5)", () => {
  const iso = (d: Date | null) => d?.toISOString();
  it("is what the clock on the wall says, also when the clocks change", () => {
    expect(iso(closingTime("evening_before", "2026-12-24"))).toBe("2026-12-23T19:00:00.000Z");
    expect(iso(closingTime("morning_of", "2026-07-10"))).toBe("2026-07-10T08:00:00.000Z");
    // Forward on 29/03/2026 at 2, back on 25/10/2026 at 3.
    expect(iso(closingTime("evening_before", "2026-03-29"))).toBe("2026-03-28T19:00:00.000Z");
    expect(iso(closingTime("morning_of", "2026-03-29"))).toBe("2026-03-29T08:00:00.000Z");
    expect(iso(closingTime("evening_before", "2026-03-30"))).toBe("2026-03-29T18:00:00.000Z");
    expect(iso(closingTime("evening_before", "2026-10-25"))).toBe("2026-10-24T18:00:00.000Z");
    expect(iso(closingTime("morning_of", "2026-10-25"))).toBe("2026-10-25T09:00:00.000Z");
    expect(closingTime("manual", "2026-10-25")).toBeNull();
  });

  const dinner = { date: "2026-12-24", slot: "dinner" } as const;
  const at = (iso: string) => new Date(iso);
  it("nobody chose: the evening before, then the morning of the day, then by hand; never the morning for breakfast", () => {
    expect(defaultDeadline(dinner, at("2026-12-23T18:59:59Z")).closeRule).toBe("evening_before");
    expect(defaultDeadline(dinner, at("2026-12-23T19:00:00Z")).closeRule).toBe("morning_of");
    expect(defaultDeadline(dinner, at("2026-12-24T09:00:00Z"))).toEqual({ closeRule: "manual", closesAt: null });
    expect(defaultDeadline({ ...dinner, slot: "breakfast" }, at("2026-12-23T19:00:00Z")).closeRule).toBe("manual");
    expect([closeRuleFits("morning_of", "breakfast"), closeRuleFits("evening_before", "breakfast"), closeRuleFits("morning_of", "snack")]).toEqual([false, true, true]);
  });

  it("a rule whose time is past, or that breakfast doesn't have, can't be chosen", () => {
    const now = at("2026-12-23T20:00:00Z");
    expect(deadlineFor("evening_before", dinner, now)).toBeNull();
    expect(deadlineFor("morning_of", dinner, now)).toEqual({ closeRule: "morning_of", closesAt: at("2026-12-24T09:00:00Z") });
    expect(deadlineFor("morning_of", { ...dinner, slot: "breakfast" }, now)).toBeNull();
    expect(deadlineFor("manual", dinner, now)).toEqual({ closeRule: "manual", closesAt: null });
  });

  it("moved: the same rule on the new day, by hand when past, a breakfast's own for «la mattina stessa»", () => {
    const now = at("2026-12-22T09:00:00Z");
    expect(movedDeadline("evening_before", { ...dinner, date: "2026-12-26" }, now)).toEqual({ closeRule: "evening_before", closesAt: at("2026-12-25T19:00:00Z") });
    expect(movedDeadline("evening_before", { ...dinner, date: "2026-12-22" }, now)).toEqual({ closeRule: "manual", closesAt: null });
    expect(movedDeadline("morning_of", { date: "2026-12-24", slot: "breakfast" }, now)).toEqual({ closeRule: "evening_before", closesAt: at("2026-12-23T19:00:00Z") });
    expect(movedDeadline("manual", dinner, now)).toEqual({ closeRule: "manual", closesAt: null });
  });
});

/**
 * The properties of §13 and A.8, on a small model of a house meal driven by the functions above:
 * thousands of random sequences with a fixed seed of proposals, votes, withdrawals, absences,
 * people leaving, choices, deadlines, «Annulla» and new rounds.
 */
describe("properties of the vote (§13)", () => {
  function mulberry32(seed: number) {
    return () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  type Row = { id: string; round: number; status: MealOptionStatus; key: string; proposer: string; position: number; wasMeal: boolean; selectable: boolean; voters: Set<string> };
  const PEOPLE = ["anna", "bianca", "giulia", "marco", "sara"];

  // Checked hundreds of thousands of times: a plain throw, much cheaper than expect().
  const must = (holds: boolean, what: string) => {
    if (!holds) throw new Error(what);
  };

  it("hold on 3,000 random sequences", () => {
    const random = mulberry32(20261222);
    const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(random() * xs.length)]!;
    const seen = { winner: 0, wheel: 0, tie: 0, no_votes: 0, unavailable: 0, undone: 0, again: 0 };
    for (let run = 0; run < 3_000; run++) {
      const rows: Row[] = [];
      const seated = new Set(PEOPLE);
      let round = 1;
      let decided: string | null = null;
      let n = 0;
      let draws = pick([0, 0, 0, CALENDAR_LIMITS.wheelDrawsPerMeal]);
      const open = () => rows.filter((r) => r.status === "open");
      const propose = (key: string, proposer: string) => {
        const answer = proposeOption(open(), { key, proposer }, inHouse);
        if (answer.kind === "duplicate") rows.find((r) => r.id === answer.id)!.voters.add(proposer);
        if (answer.kind === "add") rows.push({ id: `o${n++}`, round, status: "open", key, proposer, position: n, wasMeal: false, selectable: random() > 0.15, voters: new Set([proposer]) });
      };
      const close = (id: string) => {
        for (const c of closeRound(rows, round, id)!) rows.find((r) => r.id === c.id)!.status = c.status;
        decided = id;
      };
      for (let step = 0; step < 25; step++) {
        const before = new Map(rows.map((r) => [r.id, r.status]));
        const what = random();
        let undone = false;
        if (decided === null) {
          const ranked = rankOptions(open().map((r) => ({ ...r, voters: [...r.voters] })), seated);
          for (const r of ranked) {
            const row = rows.find((x) => x.id === r.id)!;
            // Never a vote of someone who is not at the table.
            must(r.votes === [...row.voters].filter((v) => seated.has(v)).length, "a vote from outside the table");
          }
          must(ranked.filter((r) => r.standing === "leading").length <= 1, "two ahead");
          must(ranked.filter((r) => r.standing === "tied").length !== 1, "tied alone");
          if (what < 0.35) propose(`r:${Math.floor(random() * 8)}`, pick(PEOPLE));
          else if (what < 0.6 && open().length) pick(open()).voters.add(pick(PEOPLE));
          else if (what < 0.68 && open().length) pick(open()).voters.delete(pick(PEOPLE));
          else if (what < 0.76 && open().length) pick(open()).status = "withdrawn";
          else if (what < 0.84) {
            const who = pick(PEOPLE);
            if (!seated.delete(who)) seated.add(who);
          } else if (what < 0.9 && open().some((r) => r.selectable)) close(pick(open().filter((r) => r.selectable)).id);
          else if (what >= 0.9) {
            const outcome = closeOutcome(ranked, draws);
            if (outcome.kind === "winner") {
              const winner = ranked.find((r) => r.id === outcome.id)!;
              // Never fewer votes than another that could be chosen, never one that can't.
              must(winner.selectable && winner.votes > 0, "a winner that can't win");
              must(ranked.every((r) => !r.selectable || r.votes <= winner.votes), "a winner with fewer votes");
              seen.winner++;
              close(outcome.id);
            } else if (outcome.kind === "wheel") {
              const slices = wheelSlices(ranked, "tied");
              const most = Math.max(...ranked.filter((r) => r.selectable).map((r) => r.votes));
              must(slices.length >= 2 && slices.every((o) => o.selectable && o.votes === most && most > 0), "a slice that is not tied ahead");
              must(slices.every((o) => rows.find((r) => r.id === o.id)!.status === "open"), "a slice that is not open");
              must(draws < CALENDAR_LIMITS.wheelDrawsPerMeal, "too many spins");
              draws++;
              seen.wheel++;
              close(slices[pickWheelIndex(slices.length, random)]!.id);
            } else seen[outcome.reason]++;
          }
        } else if (what < 0.3) {
          for (const c of reopenRound(rows, round)) rows.find((r) => r.id === c.id)!.status = c.status;
          decided = null;
          undone = true;
          seen.undone++;
        } else if (what < 0.6) {
          // «Proponi un'alternativa», sometimes «Riproponi» of a discarded one: always a new row.
          const old = rows.filter((r) => r.status === "discarded");
          round++;
          decided = null;
          propose("t:quello di prima", "anna");
          if (old.length) {
            propose(pick(old).key, "bianca");
            seen.again++;
          }
        }
        for (const [id, was] of before) {
          const is = rows.find((r) => r.id === id)!;
          // What was discarded or withdrawn opens again only with «Annulla», and only in that round.
          if (was === "discarded" && is.status !== "discarded") must(undone && is.round === round, "a discarded option came back");
          if (was === "withdrawn") must(is.status === "withdrawn", "a withdrawn option came back");
        }
        const now = open();
        must(now.length <= CALENDAR_LIMITS.openOptionsPerMeal, "too many options");
        must(PEOPLE.every((p) => now.filter((r) => r.proposer === p).length <= CALENDAR_LIMITS.openOptionsPerPerson), "too many options of one person");
        must(new Set(now.map((r) => r.key)).size === now.length, "the same option twice");
        for (let r = 1; r <= round; r++) must(rows.filter((x) => x.round === r && x.status === "chosen").length === (r < round || decided ? 1 : 0), "a closed round without its choice");
      }
    }
    // The sequences do reach every ending.
    for (const count of Object.values(seen)) expect(count).toBeGreaterThan(50);
    // About 3 s alone, more on a busy machine.
  }, 30_000);
});
