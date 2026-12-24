import type { PantryGap, ProposedItem, Quantity } from "@boh/contracts";
import { describe, expect, it } from "vitest";
import type { EngineConversion } from "../cost/engine.ts";
import { type ExistingItem, type NeedToCheck, planRecalculation, type RecalculationOptions } from "./diff.ts";
import { foodsBoughtFor, foodsReallyBought, type FoodsNow } from "./merged.ts";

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

const foods = (into: Record<string, string>, parents: Record<string, string>): FoodsNow => ({ into: new Map(Object.entries(into)), parentOf: new Map(Object.entries(parents)), nameOf: new Map(Object.entries(names)), conversions: [], lineFood: new Map() });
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


  it("covered by the pantry, which calls it by the other name: it did its job", () => {
    const { ops, changes } = plan([bought("i", of(["s"], 200), { topUp: g(50) })], [], { covered: ["Pomodoro"] });
    expect(ops).toEqual([{ op: "settle", itemId: "i" }]);
    expect(changes).toMatchObject([{ kind: "top_up_done" }]);
    expect(plan([bought("i", of(["s"], 200, { requirementIds: [need("s"), need("x")], key: `${need("s")}|${need("x")}`, ingredientId: null, name: "Datterino, Basilico" }))], [], { covered: ["Pomodoro", "Basilico"] }).ops).toEqual([]);
  });

  it("the food that went is no more, with the account of who proposed it: the row says its name", () => {
    const gone: FoodsNow = { ...MERGED, nameOf: new Map([["t", "Pomodoro"]]) };
    expect(plan([bought("i", of(["s"], 200))], [], { covered: ["Pomodoro"] }, gone).ops).toEqual([]);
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

describe("the food that went was measured another way", () => {
  /** An amount of one food: `unit` says the dimension its need is in. */
  const DIMENSION = { g: "mass", ml: "volume", piece: "count" } as const;
  type Base = keyof typeof DIMENSION;
  const q = (value: number, unit: Base): Quantity => ({ value: String(value), unit });
  const idOf = (food: string, unit: Base) => `ing:${food}:${DIMENSION[unit]}`;
  const amountOf = (food: string, value: number | null, unit: Base, over: Partial<ProposedItem> = {}): ProposedItem =>
    of([food], null, { key: idOf(food, unit), requirementIds: [idOf(food, unit)], required: value === null ? null : q(value, unit), missing: value === null ? null : q(value, unit), hasUnknownPart: value === null, ...over });
  const conversion = (ingredientId: string, fromUnit: Base, factor: string): EngineConversion => ({ ingredientId, fromUnit, fromUnitText: null, toUnit: "g", factor, provenance: "prova" });
  /** 1 ml = 1.5 g, a piece = 50 g: the conversions went to `t` with the merge. */
  const CONVERTED: FoodsNow = { ...MERGED, conversions: [conversion("t", "ml", "1.5"), conversion("t", "piece", "50")] };

  it.each([["ml", 200, 300], ["piece", 2, 100]] as const)("bought in %s: it is the row of the need in grams, and only what is new is to buy", (unit, had, grams) => {
    const row = bought("i", amountOf("s", had, unit));
    expect(plan([row], [of(["t"], grams)], {}, CONVERTED).ops).toEqual([{ op: "keep_checked", itemId: "i", item: of(["t"], grams), topUp: null, check: null }]);
    expect(plan([row], [of(["t"], grams + 70)], {}, CONVERTED).ops).toMatchObject([{ op: "keep_checked", itemId: "i", topUp: g(70) }]);
    // With a row of the food that stayed, bought too or not.
    const other = of(["t"], 40);
    expect(plan([row, bought("i-t", other)], [of(["t"], grams + 40)], {}, CONVERTED).ops).toMatchObject([{ op: "keep_checked", itemId: "i", topUp: null }]);
    expect(plan([row, { ...bought("i-t", other), checked: false }], [of(["t"], grams + 40)], {}, CONVERTED).ops).toMatchObject([{ op: "remove", itemId: "i-t" }, { op: "keep_checked", itemId: "i", topUp: g(40) }]);
  });

  it("what went in another pantry is converted too, and the meals gone by count", () => {
    const row = bought("i", amountOf("s", 200, "ml", { countedFrom: "2027-01-01" }), { entered: [{ here: false, quantity: q(100, "ml") }, { here: false, quantity: g(150) }] });
    expect(plan([row], [of(["t"], 360)], {}, CONVERTED).ops).toMatchObject([{ op: "keep_checked", topUp: g(60) }]);
    const withPast = new Map([["2027-01-01", { items: [of(["t"], 300)], covered: [] }]]);
    expect(plan([bought("i", amountOf("s", 200, "ml", { countedFrom: "2027-01-01" }))], [], { withPast }, CONVERTED).ops).toEqual([]);
  });

  it("with no conversion it says to check: never that it is not needed, never that it is all to buy", () => {
    expect(plan([bought("i", amountOf("s", 200, "ml"))], [of(["t"], 300)]).ops).toMatchObject([{ op: "to_check", itemId: "i", check: { open: true, required: g(300) } }]);
    // Bought for an amount nobody wrote.
    expect(plan([bought("i", amountOf("s", null, "piece"))], [of(["t"], 300)]).ops).toMatchObject([{ op: "to_check", itemId: "i" }]);
    // One product for two foods: how much was for each is not known.
    const shared = bought("i", amountOf("s", 200, "ml", { key: "ing:s:volume|ing:x:volume", requirementIds: ["ing:s:volume", "ing:x:volume"], ingredientId: null }));
    expect(plan([shared], [of(["t"], 300, { key: "ing:t:mass|ing:x:volume", requirementIds: ["ing:t:mass", "ing:x:volume"], ingredientId: null })], {}, CONVERTED).ops).toMatchObject([{ op: "to_check", itemId: "i" }]);
    // Each its own need now: both are asked again, and the row says it is not needed any more.
    expect(plan([shared], [of(["t"], 300), amountOf("x", 100, "ml")], {}, CONVERTED).ops.map((o) => o.op)).toEqual(["add", "add", "not_needed"]);
  });

  it("the food that stayed got a conversion with the merge: its own rows are converted too; with none they are another need, as always", () => {
    const row = bought("i", amountOf("t", 200, "ml"));
    expect(plan([row], [of(["t"], 300)], {}, CONVERTED).ops).toMatchObject([{ op: "keep_checked", itemId: "i", topUp: null }]);
    expect(plan([row], [of(["t"], 300)]).ops.map((o) => o.op)).toEqual(["add", "not_needed"]);
  });

  it("a need in the same dimension comes first", () => {
    const needs = [of(["t"], 300), amountOf("t", 200, "ml")];
    expect(plan([bought("i", amountOf("s", 200, "ml"))], needs, {}, CONVERTED).ops.map((o) => [o.op, "itemId" in o ? o.itemId : null])).toEqual([["add", null], ["keep_checked", "i"]]);
  });

  it("the rounding of a conversion is not something to buy", () => {
    const third: FoodsNow = { ...MERGED, conversions: [conversion("t", "ml", "3")] };
    expect(plan([bought("i", { ...amountOf("s", 1, "ml"), missing: { value: "33.333333", unit: "ml" } })], [of(["t"], 100)], {}, third).ops).toMatchObject([{ op: "keep_checked", topUp: null }]);
  });

  it.each([[3000, 1000], [6000, 2000]])("nor when a piece weighs %i g, which makes the rounding bigger; what is really missing is, however little", (weight, grams) => {
    const foods: FoodsNow = { ...MERGED, conversions: [conversion("t", "piece", String(weight))] };
    const third: Quantity = { value: "0.333333", unit: "piece" };
    const content = { ...amountOf("s", 1, "piece"), required: third, missing: third };
    const looked = { entered: [{ here: false, quantity: null }], checkedFor: { required: third, gaps: [], hasUnknownPart: false } };
    const topUp = (row: ExistingItem, now: number) => plan([row], [of(["t"], now)], {}, foods).ops;
    expect(topUp(bought("i", content), grams)).toMatchObject([{ op: "keep_checked", topUp: null }]);
    expect(topUp(bought("i", content), grams + 0.5)).toMatchObject([{ op: "keep_checked", topUp: { unit: "g", value: expect.stringMatching(/^0\.50/) } }]);
    // Said to be enough: not asked again for the rounding, asked again for half a gram.
    expect(topUp(bought("i", content, looked), grams)).toMatchObject([{ op: "to_check", check: { open: false } }]);
    expect(topUp(bought("i", content, looked), grams + 0.5)).toMatchObject([{ op: "to_check", check: { open: true } }]);
  });

  it("a small need is still to buy: half a gram of saffron, and what is missing of it", () => {
    expect(plan([bought("i", of(["t"], 0.5))], [of(["t"], 0.6)]).ops).toMatchObject([{ op: "keep_checked", topUp: g(0.1) }]);
    expect(plan([bought("i", of(["t"], 0.1))], [of(["t"], 0.102)]).ops).toMatchObject([{ op: "keep_checked", topUp: g(0.002) }]);
  });

  it("«Basta così» stays said, for the converted amount and no more", () => {
    const row = bought("i", amountOf("s", 200, "ml"), {
      entered: [{ here: false, quantity: null }],
      checkedFor: { required: q(200, "ml"), gaps: [{ requirementId: "ing:s:volume", uncovered: q(100, "ml"), holds: "known" }], hasUnknownPart: false },
    });
    const now = (grams: number, uncovered: number) => of(["t"], grams, { gaps: [gap(need("t"), uncovered, "known")] });
    // In its own words, for who undoes the merge.
    expect(plan([row], [now(300, 150)], {}, CONVERTED).ops).toEqual([{ op: "to_check", itemId: "i", check: { ...row.checkedFor, open: false } }]);
    expect(plan([row], [now(310, 150)], {}, CONVERTED).ops).toMatchObject([{ check: { open: true } }]);
    expect(plan([row], [now(300, 160)], {}, CONVERTED).ops).toMatchObject([{ check: { open: true } }]);
  });

  it("parted again: the row finds its own need, as it was", () => {
    const parted: FoodsNow = { ...PARTED, conversions: [conversion("s", "ml", "1.5")] };
    const row = bought("i", amountOf("s", 200, "ml"), { topUp: g(50) });
    expect(plan([row], [amountOf("s", 200, "ml")], {}, parted).ops).toMatchObject([{ op: "keep_checked", itemId: "i", topUp: null }]);
  });
});

describe("the food that went was private to somebody else: for who reads it is a line", () => {
  const LINE = "line:riga";
  const lineRow = (grams: number | null, over: Partial<ProposedItem> = {}) => of(["s"], grams, { key: LINE, requirementIds: [LINE], ingredientId: null, name: "datterino della nonna", ...over });
  const KNOWN: FoodsNow = { ...MERGED, lineFood: new Map([["riga", "t"]]) };

  it("bought: it is the row of the food it is now, and only what is new is to buy", () => {
    expect(plan([bought("i", lineRow(200))], [of(["t"], 200)], {}, KNOWN).ops).toEqual([{ op: "keep_checked", itemId: "i", item: of(["t"], 200), topUp: null, check: null }]);
    expect(plan([bought("i", lineRow(200))], [of(["t", "ct"], 250)], {}, KNOWN).ops).toMatchObject([{ op: "keep_checked", itemId: "i", topUp: g(50) }]);
    // With the row of the food that stayed, and with a second line of the same.
    expect(plan([bought("i", lineRow(200)), row("i-t", of(["t"], 300))], [of(["t"], 500)], {}, KNOWN).ops).toMatchObject([{ op: "remove", itemId: "i-t" }, { op: "keep_checked", itemId: "i", topUp: g(300) }]);
    const second = bought("i-2", lineRow(100, { key: "line:altra", requirementIds: ["line:altra"] }));
    expect(plan([bought("i", lineRow(200)), second], [of(["t"], 300)], {}, { ...KNOWN, lineFood: new Map([["riga", "t"], ["altra", "t"]]) }).ops).toMatchObject([{ op: "keep_checked", itemId: "i", topUp: null }]);
  });

  it("not bought: it changes food", () => {
    expect(plan([row("i", lineRow(200))], [of(["t"], 200)], {}, KNOWN).ops).toEqual([{ op: "update", itemId: "i", item: of(["t"], 200) }]);
  });

  it("in another dimension it is converted; with no conversion, or no amount, it says to check", () => {
    const ml = lineRow(null, { required: { value: "200", unit: "ml" }, missing: { value: "200", unit: "ml" }, hasUnknownPart: false });
    const converted: FoodsNow = { ...KNOWN, conversions: [{ ingredientId: "t", fromUnit: "ml", fromUnitText: null, toUnit: "g", factor: "1.5", provenance: "prova" }] };
    expect(plan([bought("i", ml)], [of(["t"], 300)], {}, converted).ops).toMatchObject([{ op: "keep_checked", itemId: "i", topUp: null }]);
    for (const content of [ml, lineRow(null)]) expect(plan([bought("i", content)], [of(["t"], 300)], {}, KNOWN).ops).toMatchObject([{ op: "to_check", itemId: "i" }]);
  });

  it("covered by the pantry, which calls it by its name: it did its job", () => {
    expect(plan([bought("i", lineRow(200))], [], { covered: ["Pomodoro"] }, KNOWN).ops).toEqual([]);
    expect(plan([bought("i", lineRow(200))], [], {}, KNOWN).ops).toEqual([{ op: "not_needed", itemId: "i" }]);
  });

  it("«Basta così» stays said, and one about both is not an answer about the line alone", () => {
    const open = { entered: [{ here: false, quantity: null }] };
    const answer = { required: g(200), gaps: [gap(LINE, 200, "nothing")], hasUnknownPart: false };
    const now = of(["t"], 200, { gaps: [gap(need("t"), 200, "nothing")] });
    expect(plan([bought("i", lineRow(200), { ...open, checkedFor: answer })], [now], {}, KNOWN).ops).toEqual([{ op: "to_check", itemId: "i", check: { ...answer, open: false } }]);
    expect(plan([bought("i", lineRow(200), { ...open, checkedFor: { ...answer, of: [need("t")] } })], [lineRow(200)], {}, PARTED).ops).toMatchObject([{ op: "to_check", check: { open: true } }]);
  });

  it("while who computes the needs still doesn't recognise it, and after the undo, it stays a line", () => {
    for (const now of [KNOWN, MERGED, PARTED]) expect(plan([bought("i", lineRow(200))], [lineRow(200)], {}, now).ops).toEqual([{ op: "keep_checked", itemId: "i", item: lineRow(200), topUp: null, check: null }]);
  });
});

describe("the foods a row was bought for", () => {
  it("one for each need, the food it is about and never a child it would accept; the merged one is the one it went into", () => {
    expect(foodsBoughtFor([need("s", "cs"), need("x")], PARTED)).toEqual(["s", "x"]);
    expect(foodsBoughtFor([need("s"), need("x")], MERGED)).toEqual(["t", "x"]);
    // The same food in two measures, or two foods that are one now.
    expect(foodsBoughtFor([need("x"), "ing:x:count"], PARTED)).toEqual(["x"]);
    expect(foodsBoughtFor([need("s"), need("t")], MERGED)).toEqual(["t"]);
  });

  it("a need that doesn't tell gives none", () => {
    expect(foodsBoughtFor(["line:abc", need("s", "x")], PARTED)).toEqual([]);
    expect(foodsBoughtFor(["line:abc", need("x")], PARTED)).toEqual(["x"]);
  });
});

describe("the foods a product really is (spesa.md §5.6)", () => {
  const item = (ids: string[], product: object) => ({ requirementIds: ids, product: product as ProposedItem["product"] });

  it("what stood in for a food, or the whole it comes out of, and the need's own food for the others", () => {
    expect(foodsReallyBought(item([need("x")], { substitutes: [{ ingredientId: "p", name: "Ortaggi" }] }), PARTED)).toEqual(["p"]);
    expect(foodsReallyBought(item([need("x"), need("s")], { boughtAs: [{ requirementId: need("x"), ingredientId: "p" }] }), PARTED)).toEqual(["p", "s"]);
    expect(foodsReallyBought(item([need("x"), need("p")], { boughtAs: [{ requirementId: need("x"), ingredientId: "p" }] }), PARTED)).toEqual(["p"]);
    // Merged since: the one it went into.
    expect(foodsReallyBought(item([need("x")], { substitutes: [{ ingredientId: "s", name: "Datterino" }] }), MERGED)).toEqual(["t"]);
  });

  it("nothing to say of a row bought for just its food", () => {
    expect(foodsReallyBought(item([need("x")], {}), PARTED)).toBeNull();
    expect(foodsReallyBought({ requirementIds: [need("x")], product: null }, PARTED)).toBeNull();
    expect(foodsReallyBought(item([need("s"), need("x")], {}), PARTED)).toEqual(["s", "x"]);
  });
});
