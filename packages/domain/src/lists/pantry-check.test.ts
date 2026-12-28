import type { ItemRecipeRef, ProposedItem } from "@boh/contracts";
import { describe, expect, it } from "vitest";
import { computeQuote, type EngineInput } from "../cost/engine.ts";
import { input, line, lot, observation, product, recipe } from "../cost/fixtures.ts";
import { buildListItems, listTotals } from "./build.ts";
import { type ExistingItem, planRecalculation } from "./diff.ts";
import { answerPantry, asIfBought, boughtAnyway, doubtOldFood, isAtHome, isPantryQuestion, isRemoved, pantryDoubts, settlePackages, stateOfItem, withPantryChecks, withRemoved } from "./pantry-check.ts";

const refs = new Map<string, ItemRecipeRef>();
function rows(over: Partial<EngineInput>, { past = [], hasStore = true }: { past?: string[]; hasStore?: boolean } = {}) {
  const engine = input(over);
  const run = (i: EngineInput) => {
    const res = computeQuote(i);
    const built = buildListItems({ requirements: res.requirements, purchaseLines: res.purchaseLines, missingUnresolved: res.costs.missingPurchase.unresolved }, { lineRecipe: refs, departmentOfIngredient: () => "altro", hasStore });
    return { items: built.items, requirements: res.requirements };
  };
  const now = run(engine);
  const doubts = pantryDoubts(now.requirements);
  return withPantryChecks(now.items, doubts, run({ ...engine, confirmations: asIfBought(doubts) }), { pastLotIds: new Set(past), hasStore });
}
const spinach = product("spinaci", { value: "500", unit: "g" });
const priced = { products: [spinach], observations: [observation(spinach, 199)] };
const need = (g: string) => ({ ...priced, recipes: [recipe([line("spinaci", "spinaci", g, "g", { lineId: "s" })])] });
const row = (g: string) => rows({ ...need(g), lots: [lot("spinaci", null)] })[0]!;

describe("what the pantry may have (spesa.md §4.3)", () => {
  it("an unknown amount is a question: not counted, not bought, and it knows what buying it means", () => {
    const item = row("300");
    expect(item).toMatchObject({ product: null, uncertainty: "pantry_quantity_unknown" });
    expect(item.pantryCheck).toMatchObject({ reason: "unknown_quantity", ifBought: { missing: { value: "300", unit: "g" }, uncertainty: null, product: { packages: 1, costCents: 199 } } });
    expect(item.pantryCheck!.answer).toBeUndefined();
    expect(isPantryQuestion({ content: item, state: "needed" })).toBe(true);
  });

  it("a known amount that is not enough covers its part: only the rest is asked", () => {
    const [item] = rows({ ...need("300"), lots: [lot("spinaci", { value: "100", unit: "g" }), lot("spinaci", null)] });
    expect(item!.pantryCheck!.ifBought.missing).toEqual({ value: "200", unit: "g" });
  });

  it("«2 rotoli» with some at home: a question, and «Da comprare» means both", () => {
    const [item] = rows({ ...priced, recipes: [recipe([line("spinaci", "spinaci", "2", null, { unitText: "confezione", baseDimension: "mass" })])], lots: [lot("spinaci", { value: "100", unit: "g" })] });
    expect(item!.uncertainty).toBe("pantry_quantity_unknown");
    expect(item!.pantryCheck!.ifBought).toMatchObject({ missing: null, uncertainty: "package_assumed", product: { packages: 2, estimatedCostCents: 398 } });
  });

  it("says «from longer than usual» only when that is all there is", () => {
    const [old, vague] = [lot("spinaci", null), lot("spinaci", null)];
    expect(rows({ ...need("300"), lots: [old] }, { past: [old.lotId] })[0]!.pantryCheck!.reason).toBe("past_usual_life");
    expect(rows({ ...need("300"), lots: [old, vague] }, { past: [old.lotId] })[0]!.pantryCheck!.reason).toBe("unknown_quantity");
  });

  it("nothing at home, or enough of it: no question", () => {
    expect(rows({ ...need("300"), lots: [] })[0]!.pantryCheck).toBeUndefined();
    expect(rows({ ...need("300"), lots: [lot("spinaci", { value: "300", unit: "g" })] })).toEqual([]);
  });

  it("without a store «Da comprare» has the amount and no price", () => {
    const [item] = rows({ recipes: need("300").recipes, lots: [lot("spinaci", null)] }, { hasStore: false });
    expect(item!.pantryCheck!.ifBought).toEqual({ missing: { value: "300", unit: "g" }, product: null, uncertainty: "no_store" });
  });

  it("a remembered product under an open question is written too", () => {
    const item = row("300");
    const { ifBought } = item.pantryCheck!;
    const remembered: ProposedItem = { ...item, pantryCheck: { ...item.pantryCheck!, ifBought: { ...ifBought, product: { ...ifBought.product!, choice: { outcome: "product", extraCents: 0 } } } } };
    const ops = (now: ProposedItem) => planRecalculation([{ id: "i", origin: "recipe", content: item, checked: false, state: "needed", topUp: null }], [now]).ops;
    expect(ops(item)).toEqual([]);
    expect(ops(remembered)).toMatchObject([{ op: "update" }]);
  });

  it("another price is said with the change; another end of the offer is only written", () => {
    const item: ProposedItem = { ...answerPantry(row("300"), "buy"), pantryCheck: undefined };
    const on = (more: object): ProposedItem => ({ ...item, product: { ...item.product!, ...more } });
    const plan = (now: ProposedItem) => planRecalculation([{ id: "i", origin: "recipe", content: item, checked: false, state: "needed", topUp: null }], [now]);
    expect(plan(on({ costCents: 249, estimatedCostCents: 249 })).changes).toMatchObject([{ kind: "update", cost: { beforeCents: 199, afterCents: 249 } }]);
    expect(plan(on({ costCents: null, estimatedCostCents: 249 })).changes[0]!.cost).toEqual({ beforeCents: 199, afterCents: 249, indicative: true });
    expect(plan({ ...item, product: null, uncertainty: "missing_price" }).changes[0]!.cost).toEqual({ beforeCents: 199, afterCents: null });
    expect(plan({ ...item, product: null, uncertainty: "in_other_package" }).changes[0]!.cost).toBeUndefined();
    const ending = plan(on({ offerDay: { kind: "until", date: "2026-12-24" } }));
    expect(ending.ops).toMatchObject([{ op: "update", item: { product: { offerDay: { date: "2026-12-24" } } } }]);
    expect(ending.changes).toEqual([]);
  });

  it("the answers go back and forth, and lose nothing", () => {
    const item = row("300");
    const buy = answerPantry(item, "buy");
    expect(buy).toMatchObject({ missing: { value: "300", unit: "g" }, uncertainty: null, product: { costCents: 199 }, pantryCheck: { answer: "buy" } });
    expect(stateOfItem(buy)).toBe("needed");
    const have = answerPantry(buy, "have");
    expect(have).toMatchObject({ missing: null, product: null, pantryCheck: { answer: "have", answeredFor: { value: "300", unit: "g" } } });
    expect(isAtHome({ content: have, state: stateOfItem(have), checked: false })).toBe(true);
    // Ticked by somebody who hadn't seen the answer: bought.
    expect(isAtHome({ content: have, state: stateOfItem(have), checked: true })).toBe(false);
    expect(answerPantry(have, "buy")).toEqual(buy);
    const plain = { ...item, pantryCheck: undefined };
    expect(answerPantry(plain, "have")).toBe(plain);
  });
});

describe("food past its usual life, with its amount written", () => {
  const milk = (ml: string, id: string) => line("latte", "latte", ml, "ml", { lineId: id });
  const ask = (lines: ReturnType<typeof line>[], lots: NonNullable<EngineInput["lots"]>, past: string[]) =>
    rows(doubtOldFood(input({ recipes: [recipe(lines)], lots }), new Set(past)), { past, hasStore: false });
  const old = (value: string) => lot("latte", { value, unit: "ml" });

  it("enough of it is a question; too little counts for what it is, and only the rest is to buy", () => {
    const enough = old("1000");
    expect(ask([milk("500", "a")], [enough], [enough.lotId])[0]!.pantryCheck).toMatchObject({ reason: "past_usual_life", ifBought: { missing: { value: "500", unit: "ml" } } });
    const little = old("100");
    const [row] = ask([milk("500", "a")], [little], [little.lotId]);
    expect(row!.missing).toEqual({ value: "400", unit: "ml" });
    expect(row!.pantryCheck).toBeUndefined();
  });

  it("with fresh food too: a question only if the two together are enough", () => {
    const [fresh, aged] = [old("300"), old("200")];
    expect(ask([milk("500", "a")], [fresh, aged], [aged.lotId])[0]!.pantryCheck).toMatchObject({ reason: "past_usual_life", ifBought: { missing: { value: "200", unit: "ml" } } });
    const [row] = ask([milk("600", "a")], [fresh, aged], [aged.lotId]);
    expect(row!.missing).toEqual({ value: "100", unit: "ml" });
    expect(row!.pantryCheck).toBeUndefined();
  });

  it("each food by itself, and nothing changes without old food", () => {
    const [aged, spinachLot] = [old("100"), lot("spinaci", { value: "500", unit: "g" })];
    const both = ask([milk("500", "a"), line("spinaci", "spinaci", "300", "g", { lineId: "b" })], [aged, spinachLot], [aged.lotId, spinachLot.lotId]);
    expect(both.find((i) => i.name === "latte")!.pantryCheck).toBeUndefined();
    expect(both.find((i) => i.name === "spinaci")!.pantryCheck!.reason).toBe("past_usual_life");
    const engine = input({ recipes: [recipe([milk("500", "a")])], lots: [aged] });
    expect(doubtOldFood(engine, new Set())).toBe(engine);
  });

  it("«500 ml and some more» with 100 ml at home: what is surely missing is not put to a question", () => {
    const lines = [milk("500", "a"), line("latte", "latte", null, null, { lineId: "b", baseDimension: "volume" })];
    const [short] = ask(lines, [old("100")], []);
    expect(short!.pantryCheck).toBeUndefined();
    expect(ask(lines, [old("600")], [])[0]!.pantryCheck).toBeDefined();
  });
});

describe("one package for two rows", () => {
  const eggs = (usable: string) => product("uovo", { value: usable, unit: "piece" }, { ingredientIds: ["uovo", "tuorlo"] });
  const list = (each: string, inDoubt: string[], usable = "6") => {
    const p = eggs(usable);
    return rows({
      products: [p],
      observations: [observation(p, 259)],
      recipes: [recipe(["uovo", "tuorlo"].map((x) => line(x, x, each, "piece", { lineId: x })))],
      lots: inDoubt.map((x) => lot(x, null)),
    });
  };
  const shown = (items: ProposedItem[], checked = false) => settlePackages(items.map((content) => ({ content, checked, state: stateOfItem(content) })));
  const named = (items: ProposedItem[], name: string) => items.find((i) => i.name === name)!;
  const buyAll = (items: ProposedItem[]) => items.map((i) => answerPantry(i, "buy"));

  it("both in doubt: the package and its price are on one, the other says so, and the total is complete", () => {
    const items = list("2", ["uovo", "tuorlo"]);
    const holders = items.filter((i) => i.pantryCheck!.ifBought.product);
    expect(holders).toHaveLength(1);
    expect(holders[0]!.pantryCheck!.ifBought).toMatchObject({ missing: { value: "2" }, uncertainty: null, product: { packages: 1, costCents: 259 } });
    const other = items.find((i) => i !== holders[0])!;
    expect(other.pantryCheck!.ifBought).toEqual({ missing: { value: "2", unit: "piece" }, product: null, uncertainty: "in_other_package", inPackageOf: holders[0]!.key });
    const bought = buyAll(items);
    expect(bought.every((i) => !("inPackageOf" in i))).toBe(true);
    expect(listTotals(shown(bought), true)).toEqual({ knownCents: 259, undeterminedRows: 0, estimatedCents: 259, unpricedRows: 0, complete: true });
  });

  it("only one in doubt: it is in the package the list buys anyway", () => {
    const items = list("2", ["uovo"]);
    expect(named(items, "tuorlo").product).toMatchObject({ packages: 1, costCents: 259 });
    expect(named(items, "uovo").pantryCheck!.ifBought).toMatchObject({ product: null, uncertainty: "in_other_package", inPackageOf: named(items, "tuorlo").key });
    expect(listTotals(shown(buyAll(items)), true)).toEqual({ knownCents: 259, undeterminedRows: 0, estimatedCents: 259, unpricedRows: 0, complete: true });
  });

  it("when one package is no longer enough, the row in doubt has only the ones more", () => {
    const items = list("4", ["uovo"]);
    expect(named(items, "uovo").pantryCheck!.ifBought).toMatchObject({ uncertainty: null, product: { packages: 1, costCents: 259 } });
    expect(listTotals(shown(buyAll(items)), true).knownCents).toBe(518);
  });

  it("«c'è» on the row with the package: the other one buys it, and gives it back", () => {
    const items = list("2", ["uovo", "tuorlo"]);
    const split = items.map((i) => answerPantry(i, i.pantryCheck!.ifBought.product ? "have" : "buy"));
    const rowsNow = shown(split);
    expect(rowsNow.find((r) => r.state === "needed")!.content).toMatchObject({ uncertainty: null, product: { packages: 1, costCents: 259 } });
    expect(listTotals(rowsNow, true)).toEqual({ knownCents: 259, undeterminedRows: 0, estimatedCents: 259, unpricedRows: 0, complete: true });
    expect(listTotals(shown(split.map((i) => answerPantry(i, "buy"))), true).knownCents).toBe(259);
  });
  it("the row with the package taken off the list: the other one buys it, and gives it back", () => {
    const items = buyAll(list("2", ["uovo"])).map((i) => (i.name === "tuorlo" ? withRemoved(i, true) : i));
    expect(named(items, "tuorlo").pantryCheck).toBeUndefined();
    expect(shown(items).find((r) => r.state === "needed")!.content).toMatchObject({ name: "uovo", uncertainty: null, product: { packages: 1, costCents: 259 } });
    expect(listTotals(shown(items), true)).toEqual({ knownCents: 259, undeterminedRows: 0, estimatedCents: 259, unpricedRows: 0, complete: true });
    expect(listTotals(shown(items.map((i) => withRemoved(i, false))), true).knownCents).toBe(259);
  });
  it("without the other row the price is not known", () => {
    const uovo = answerPantry(named(list("2", ["uovo"]), "uovo"), "buy");
    expect(shown([uovo])[0]!.content.uncertainty).toBe("missing_price");
  });
});

describe("the answers after a recalculation", () => {
  const existing = (content: ProposedItem, over: Partial<ExistingItem> = {}): ExistingItem => ({ id: "i1", origin: "recipe", content, checked: false, state: stateOfItem(content), topUp: null, ...over });
  const plan = (e: ExistingItem, proposed: ProposedItem[]) => planRecalculation([e], proposed);
  const updated = (p: ReturnType<typeof plan>) => p.ops.find((o) => o.op === "update")?.item;

  it("the same need keeps «c'è» without a word", () => {
    const have = answerPantry(row("300"), "have");
    const p = plan(existing(have), [row("300")]);
    expect(p.changes.filter((c) => c.kind !== "unchanged_checked")).toEqual([]);
    expect(updated(p)?.pantryCheck?.answer ?? "have").toBe("have");
  });

  it("a smaller need keeps it too, for the amount it was said for; a bigger one asks again", () => {
    const have = answerPantry(row("300"), "have");
    expect(updated(plan(existing(have), [row("200")]))!.pantryCheck).toMatchObject({ answer: "have", answeredFor: { value: "300", unit: "g" } });
    const grown = plan(existing(have), [row("600")]);
    expect(updated(grown)!.pantryCheck!.answer).toBeUndefined();
    expect(stateOfItem(updated(grown)!)).toBe("needed");
    expect(grown.changes).toMatchObject([{ kind: "update" }]);
  });

  it("«da comprare» holds for any amount", () => {
    const next = updated(plan(existing(answerPantry(row("300"), "buy")), [row("600")]))!;
    expect(next).toMatchObject({ missing: { value: "600", unit: "g" }, product: { packages: 2 }, pantryCheck: { answer: "buy" } });
  });

  it("with nothing left to ask, the answer goes", () => {
    const [plain] = rows({ ...need("300"), lots: [] });
    const next = updated(plan(existing(answerPantry(row("300"), "have")), [plain!]))!;
    expect(next.pantryCheck).toBeUndefined();
    expect(stateOfItem(next)).toBe("needed");
  });

  it("a ticked «da comprare» is compared with what was to buy", () => {
    const buy = existing(answerPantry(row("300"), "buy"), { checked: true });
    expect(plan(buy, [row("300")]).ops.filter((o) => o.op === "keep_checked")).toMatchObject([{ topUp: null }]);
    expect(plan(buy, [row("400")]).changes).not.toMatchObject([{ kind: "to_check" }]);
  });

  it("what was taken off the list stays off, for any amount and without a word, and knows the new amount", () => {
    const [plain, more] = [rows(need("300"))[0]!, rows(need("600"))[0]!];
    const off = existing(withRemoved(plain, true));
    expect(off.state).toBe("not_needed");
    expect(plan(off, [plain]).changes).toEqual([]);
    const grown = plan(off, [more]);
    expect(grown.changes).toEqual([]);
    expect(updated(grown)).toMatchObject({ removed: true, missing: { value: "600", unit: "g" } });
    // Put back later, it is what the recipes need now.
    expect(stateOfItem(withRemoved(updated(grown)!, false))).toBe("needed");
  });

  it("stays off when its needs are grouped in another way, and only if it was all of them", () => {
    const [one] = rows(need("300"));
    const part = (name: string, ids = [`need-${name}`]): ProposedItem => ({ ...one!, key: `k-${name}`, name, requirementIds: ids });
    const both = part("tuorlo, uovo", ["need-tuorlo", "need-uovo"]);
    const [yolk, egg] = [part("tuorlo"), part("uovo")];
    const offRow = (i: ProposedItem) => existing(withRemoved(i, true), { id: i.name });

    const split = planRecalculation([offRow(both)], [yolk, egg]);
    expect(split.ops).toMatchObject([{ op: "add", item: { name: "tuorlo", removed: true } }, { op: "add", item: { name: "uovo", removed: true } }, { op: "remove", itemId: "tuorlo, uovo" }]);
    expect(split.changes).toEqual([]);

    const joined = planRecalculation([offRow(yolk), offRow(egg)], [both]);
    expect(joined.ops[0]).toMatchObject({ op: "add", item: { removed: true } });
    expect(joined.changes).toEqual([]);

    const half = planRecalculation([offRow(yolk), existing(egg, { id: "uovo" })], [both]);
    expect(half.ops[0]).toMatchObject({ op: "add" });
    expect(half.ops[0]).not.toHaveProperty("item.removed");
    expect(half.changes).toContainEqual(expect.objectContaining({ kind: "add", name: "tuorlo, uovo" }));
  });

  it("already in a pantry and taken off: a recalculation leaves it alone, for more of it and with its recipe gone", () => {
    const [plain, more] = [rows(need("300"))[0]!, rows(need("600"))[0]!];
    const off = existing(withRemoved(plain, true), { checked: true });
    for (const proposed of [[plain], [more], []]) expect(plan(off, proposed)).toMatchObject({ ops: [], changes: [] });
  });

  it("its recipe gone, it goes too, without a word", () => {
    const p = plan(existing(withRemoved(rows(need("300"))[0]!, true)), []);
    expect(p.ops).toEqual([{ op: "remove", itemId: "i1" }]);
    expect(p.changes).toEqual([]);
  });

  it("bought all the same: a tick puts it back as it was", () => {
    const plain = rows(need("300"))[0]!;
    const off = { content: withRemoved(plain, true), state: "not_needed" as const, checked: false };
    expect(isRemoved(off)).toBe(true);
    expect(isAtHome(off)).toBe(false);
    expect(boughtAnyway(off)).toEqual(plain);
    expect(boughtAnyway({ ...off, checked: true })).toBeNull();
    expect(boughtAnyway({ content: plain, state: "needed", checked: false })).toBeNull();
  });
});
