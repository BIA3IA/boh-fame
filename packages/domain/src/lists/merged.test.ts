import type { PantryGap, ProposedItem, Quantity } from "@boh/contracts";
import { describe, expect, it } from "vitest";
import { type ExistingItem, type NeedToCheck, planRecalculation, type RecalculationOptions } from "./diff.ts";
import type { FoodsNow } from "./merged.ts";

/**
 * A list with the rows of two foods, `s` and `t`, once `s` is merged into `t` and once they are
 * parted again (docs/algoritmi/alimenti.md §3.6; docs/decisions.md, «Catalogo, passo 9b»): nothing
 * bought disappears, nothing is asked twice, an answer already given stays given.
 */

const g = (value: number): Quantity => ({ value: String(value), unit: "g" });
const names: Record<string, string> = { s: "Datterino", t: "Pomodoro", x: "Basilico", p: "Ortaggi" };
const need = (...foods: string[]) => `ing:${[...foods].sort().join("+")}:mass`;
const gap = (id: string, uncovered: number | null, holds: PantryGap["holds"] = "unknown"): PantryGap => ({ requirementId: id, uncovered: uncovered === null ? null : g(uncovered), holds });
/** A row or a need for `grams`, of one food with the children it accepts. */
const of = (foods: string[], grams: number | null, over: Partial<ProposedItem> = {}): ProposedItem => ({
  key: need(...foods), requirementIds: [need(...foods)], ingredientId: foods[0]!, name: names[foods[0]!]!, department: "ortofrutta",
  required: grams === null ? null : g(grams), missing: grams === null ? null : g(grams), hasUnknownPart: grams === null, product: null, uncertainty: null, recipes: [], ...over,
});
const row = (id: string, content: ProposedItem, over: Partial<ExistingItem> = {}): ExistingItem => ({ id, origin: "recipe", content, checked: false, state: "needed", topUp: null, ...over });
const bought = (id: string, content: ProposedItem, over: Partial<ExistingItem> = {}) => row(id, content, { checked: true, ...over });

const foods = (into: Record<string, string>, parents: Record<string, string>): FoodsNow => ({ into: new Map(Object.entries(into)), parentOf: new Map(Object.entries(parents)), nameOf: new Map(Object.entries(names)) });
const MERGED = foods({ s: "t" }, { cs: "t", ct: "t" });
const PARTED = foods({}, { cs: "s", ct: "t" });
const plan = (rows: ExistingItem[], needs: ProposedItem[], options: RecalculationOptions = {}, now = MERGED) => planRecalculation(rows, needs, { ...options, foods: now });

describe("one row", () => {
  it("bought: it is the row of the need, whatever children the foods accept", () => {
    // `s` accepted cs, `t` accepts ct: now `t` accepts them both.
    const now = of(["t", "cs", "ct"], 250);
    for (const before of [of(["s"], 200), of(["s", "cs"], 200), of(["t", "ct"], 200)]) {
      expect(plan([bought("i", before)], [now]).ops, before.key).toEqual([{ op: "keep_checked", itemId: "i", item: now, topUp: g(50), check: null }]);
    }
    expect(plan([row("i", of(["s"], 200))], [now]).ops).toEqual([{ op: "update", itemId: "i", item: now }]);
  });

  it("the same amount: the row changes food, and there is nothing to say", () => {
    const now = of(["t"], 200);
    const { ops, changes } = plan([row("i", of(["s"], 200))], [now]);
    expect(ops).toEqual([{ op: "update", itemId: "i", item: now }]);
    expect(changes).toEqual([]);
  });

  it("another dimension is another need", () => {
    const pieces = of(["t"], 2, { key: "ing:t:count", requirementIds: ["ing:t:count"] });
    expect(plan([bought("i", of(["s"], 200))], [pieces]).ops.map((o) => o.op)).toEqual(["add", "not_needed"]);
  });

  it("covered by the pantry, which calls it by the other name: it did its job", () => {
    const { ops, changes } = plan([bought("i", of(["s"], 200), { topUp: g(50) })], [], { covered: ["Pomodoro"] });
    expect(ops).toEqual([{ op: "settle", itemId: "i" }]);
    expect(changes).toMatchObject([{ kind: "top_up_done" }]);
    expect(plan([bought("i", of(["s"], 200, { requirementIds: [need("s"), need("x")], key: `${need("s")}|${need("x")}`, ingredientId: null, name: "Datterino, Basilico" }))], [], { covered: ["Pomodoro", "Basilico"] }).ops).toEqual([]);
  });

  it("one product for the food and another: still that row", () => {
    const shared = (food: string) => of([food], 300, { key: [need(food), need("x")].sort().join("|"), requirementIds: [need(food), need("x")].sort(), ingredientId: null });
    expect(plan([bought("i", shared("s"))], [shared("t")]).ops).toMatchObject([{ op: "keep_checked", itemId: "i", topUp: null }]);
  });

  it("the meals gone by count for it", () => {
    const from = of(["s"], 200, { countedFrom: "2027-01-01" });
    const past = new Map([["2027-01-01", { items: [of(["t"], 500)], covered: [] }]]);
    expect(plan([bought("i", from)], [of(["t"], 400)], { withPast: past }).ops).toMatchObject([{ op: "keep_checked", topUp: g(300) }]);
    // Only a meal gone by needed it.
    expect(plan([bought("i", from)], [], { withPast: past }).ops).toEqual([]);
  });
});

describe("both foods in the list", () => {
  const now = (grams: number) => of(["t"], grams);
  it("both bought: both stay, both count, and what is missing is asked once", () => {
    const rows = [bought("i-t", of(["t"], 200)), bought("i-s", of(["s"], 100))];
    // The row of `t` has other ids now too, for the children of `s`: it is not the one that went.
    const wide = plan(rows, [of(["t", "cs"], 450)]);
    expect(wide.ops).toMatchObject([{ op: "keep_checked", itemId: "i-s", topUp: g(150) }]);
    for (const order of [rows, [...rows].reverse()]) {
      expect(plan(order, [now(300)]).ops).toEqual([{ op: "keep_checked", itemId: "i-s", item: now(300), topUp: null, check: null }]);
      const more = plan(order, [now(450)]);
      expect(more.ops).toMatchObject([{ op: "keep_checked", itemId: "i-s", topUp: g(150) }]);
      expect(more.changes.map((c) => [c.kind, c.itemId])).toEqual([["unchanged_checked", "i-t"], ["top_up", "i-s"]]);
    }
  });

  it("one bought: the other goes, and only its amount is still to buy", () => {
    const cases: Array<[ExistingItem[], string, string, number]> = [
      [[bought("i-s", of(["s"], 100)), row("i-t", of(["t"], 200))], "i-s", "i-t", 200],
      [[row("i-s", of(["s"], 100)), bought("i-t", of(["t"], 200))], "i-t", "i-s", 100],
    ];
    for (const [rows, kept, gone, left] of cases) {
      expect(plan(rows, [now(300)]).ops).toMatchObject([{ op: "remove", itemId: gone }, { op: "keep_checked", itemId: kept, topUp: g(left) }]);
    }
  });

  it("neither: one row for all of it, and the other goes before it takes its key", () => {
    expect(plan([row("i-s", of(["s"], 100)), row("i-t", of(["t"], 200))], [now(300)]).ops).toEqual([{ op: "remove", itemId: "i-s" }, { op: "update", itemId: "i-t", item: now(300) }]);
    // The children changed the key of both.
    const wide = of(["t", "cs"], 300);
    expect(plan([row("i-s", of(["s", "cs"], 100)), row("i-t", of(["t"], 200))], [wide]).ops).toMatchObject([{ op: "remove", itemId: "i-s" }, { op: "update", itemId: "i-t", item: wide }]);
  });

  it("in the pantry, elsewhere or on the table: each counts as it would alone", () => {
    const inPantry = bought("i-s", of(["s"], 100), { entered: [{ here: true, quantity: g(100) }] });
    const elsewhere = bought("i-t", of(["t"], 200), { entered: [{ here: false, quantity: g(200) }] });
    // 400 g needed, 100 of them in this pantry, 200 in the other.
    expect(plan([inPantry, elsewhere], [of(["t"], 300, { required: g(400) })]).ops).toMatchObject([{ topUp: g(100) }]);
    expect(plan([inPantry, bought("i-t", of(["t"], 200))], [of(["t"], 300, { required: g(400) })]).ops).toMatchObject([{ topUp: g(100) }]);
    // Both here: all that the pantry lacks.
    expect(plan([inPantry, { ...elsewhere, entered: [{ here: true, quantity: g(200) }] }], [of(["t"], 100, { required: g(400) })]).ops).toMatchObject([{ topUp: g(100) }]);
    // How much is elsewhere is not known: nor is what is missing.
    expect(plan([inPantry, { ...elsewhere, entered: [{ here: false, quantity: null }] }], [of(["t"], 300)]).ops).toMatchObject([{ op: "to_check" }]);
  });

  it("an amount to top up moves to the one row that says it", () => {
    const rows = [bought("i-s", of(["s"], 100)), bought("i-t", of(["t"], 200), { topUp: g(50) })];
    expect(plan(rows, [now(350)]).ops).toMatchObject([{ op: "settle", itemId: "i-t" }, { op: "keep_checked", itemId: "i-s", topUp: g(50) }]);
  });

  it("neither is needed any more: both are kept apart", () => {
    expect(plan([bought("i-s", of(["s"], 100)), bought("i-t", of(["t"], 200))], []).ops).toEqual([{ op: "not_needed", itemId: "i-s" }, { op: "not_needed", itemId: "i-t" }]);
  });

  it("counted from different days: when it decides, nobody knows", () => {
    const rows = [bought("i-s", of(["s"], 100, { countedFrom: "2027-01-01" })), bought("i-t", of(["t"], 200, { countedFrom: "2027-01-03" }))];
    const withPast = new Map([["2027-01-01", { items: [of(["t"], 500)], covered: [] }]]);
    expect(plan(rows, [now(300)], { withPast }).ops).toMatchObject([{ op: "to_check" }]);
    expect(plan(rows, [now(400)], { withPast }).ops).toMatchObject([{ op: "keep_checked", topUp: g(200) }]);
  });

  it("the row of a recipe that is gone stays on its own", () => {
    const rows = [bought("i-s", of(["s"], 100)), row("i-t", of(["t"], 200))];
    expect(plan(rows, [now(150)], { frozen: new Set(["i-t"]) }).ops).toMatchObject([{ op: "keep_checked", itemId: "i-s", topUp: g(50) }]);
  });

  it("never asks for less than what is missing, nor twice, whatever was bought of each", () => {
    for (const a of [0, 100, 300]) for (const b of [0, 150, 400]) for (const total of [100, 250, 700]) for (const [sTicked, tTicked] of [[true, true], [true, false], [false, true], [false, false]] as const) {
      const rows = [...(a ? [row("i-s", of(["s"], a), { checked: sTicked })] : []), ...(b ? [row("i-t", of(["t"], b), { checked: tTicked })] : [])];
      const home = (a && sTicked ? a : 0) + (b && tTicked ? b : 0);
      const { ops } = plan(rows, [now(total)]);
      const asked = ops.reduce((sum, o) => sum + (o.op === "add" || o.op === "update" ? Number(o.item.missing!.value) : o.op === "keep_checked" ? Number(o.topUp?.value ?? 0) : 0), 0);
      // An unticked row of `t` that already says it is left as it is.
      const same = home === 0 && ops.every((o) => o.op === "remove") ? total : 0;
      expect(asked + same, JSON.stringify([a, sTicked, b, tTicked, total])).toBe(Math.max(0, total - home));
      expect(ops.some((o) => o.op === "remove" && rows.find((r) => r.id === o.itemId)!.checked)).toBe(false);
    }
  });
});

describe("«Basta così», already said", () => {
  const unknown = [{ here: false, quantity: null }];
  const said = (food: string, grams: number, uncovered = grams): NeedToCheck => ({ required: g(grams), gaps: [gap(need(food), uncovered)], hasUnknownPart: false });
  const now = (grams: number, uncovered = grams) => of(["t"], grams, { gaps: [gap(need("t"), uncovered)] });

  it("stays said after the merge, in its own words, and comes back when the pantry has less", () => {
    const answered = bought("i", of(["s"], 200), { entered: unknown, checkedFor: said("s", 200, 50) });
    const quiet = plan([answered], [now(200, 50)]);
    expect(quiet.ops).toEqual([{ op: "to_check", itemId: "i", check: { ...said("s", 200, 50), open: false } }]);
    expect(quiet.changes).toMatchObject([{ kind: "unchanged_checked" }]);
    // The pantry covers 100 g less, or there is more to cook: about both foods, from now on.
    expect(plan([answered], [now(200, 150)]).ops).toEqual([{ op: "to_check", itemId: "i", check: { ...said("t", 200, 150), of: [need("t")], open: true } }]);
    expect(plan([answered], [now(300, 50)]).ops).toMatchObject([{ check: { open: true } }]);
  });

  it("parted again: the answer of before is there; one about both is not an answer about one", () => {
    const answered = bought("i", of(["s"], 200), { entered: unknown, checkedFor: said("s", 200) });
    const alone = of(["s"], 200, { gaps: [gap(need("s"), 200)] });
    expect(plan([answered], [alone], {}, PARTED).ops).toMatchObject([{ check: { open: false } }]);
    const aboutBoth = { ...answered, checkedFor: { ...said("t", 500), of: [need("t")] } };
    expect(plan([aboutBoth], [now(500)]).ops).toMatchObject([{ check: { open: false } }]);
    expect(plan([aboutBoth], [alone], {}, PARTED).ops).toMatchObject([{ check: { ...said("s", 200), open: true } }]);
  });

  it("said on both rows, or on one with the other surely enough: it is said of the sum, and no more", () => {
    const s = bought("i-s", of(["s"], 100), { entered: unknown, checkedFor: said("s", 100) });
    const others = [bought("i-t", of(["t"], 200), { entered: unknown, checkedFor: said("t", 200) }), bought("i-t", of(["t"], 200, { gaps: [gap(need("t"), 200)] }))];
    for (const t of others) {
      expect(plan([s, t], [now(300)]).ops).toEqual([{ op: "to_check", itemId: "i-s", check: { ...said("s", 100), open: false } }]);
      expect(plan([s, t], [now(350)]).ops).toMatchObject([{ op: "to_check", itemId: "i-s", check: { required: g(350), open: true } }]);
    }
    // Something was still to buy on the other: nobody said it was enough.
    expect(plan([s, { ...others[1]!, topUp: g(50) }], [now(300)]).ops).toMatchObject([{ op: "to_check", check: { open: true } }]);
  });

  it("an open question is asked on one row only", () => {
    const rows = [bought("i-s", of(["s"], 100), { entered: unknown }), bought("i-t", of(["t"], 200), { entered: unknown, checkedFor: said("t", 200), toCheck: true })];
    expect(plan(rows, [now(300)]).ops).toMatchObject([{ op: "settle", itemId: "i-t" }, { op: "to_check", itemId: "i-s", check: { open: true } }]);
  });
});

describe("parted again", () => {
  it("each row finds its own need, and what was bought of each counts for it", () => {
    const rows = [bought("i-s", of(["s", "cs"], 100), { topUp: g(50) }), bought("i-t", of(["t", "ct"], 200))];
    expect(plan(rows, [of(["s", "cs"], 100), of(["t", "ct"], 250)], {}, PARTED).ops).toMatchObject([
      { op: "keep_checked", itemId: "i-s", topUp: null },
      { op: "keep_checked", itemId: "i-t", topUp: g(50) },
    ]);
  });

  it("a row bought during the merge is of the food that stayed, with its own children", () => {
    expect(plan([bought("i", of(["t", "cs", "ct"], 300))], [of(["s", "cs"], 100), of(["t", "ct"], 200)], {}, PARTED).ops).toMatchObject([
      { op: "add", item: { ingredientId: "s" } },
      { op: "keep_checked", itemId: "i", topUp: null },
    ]);
  });
});
