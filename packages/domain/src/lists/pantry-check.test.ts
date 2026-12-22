import type { ItemRecipeRef, ProposedItem } from "@boh/contracts";
import { describe, expect, it } from "vitest";
import { computeQuote, type EngineInput } from "../cost/engine.ts";
import { input, line, lot, observation, product, recipe } from "../cost/fixtures.ts";
import { buildListItems } from "./build.ts";
import { type ExistingItem, planRecalculation } from "./diff.ts";
import { answerPantry, asIfBought, isAtHome, isPantryQuestion, pantryDoubts, stateOfItem, withPantryChecks } from "./pantry-check.ts";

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

  it("the answers go back and forth, and lose nothing", () => {
    const item = row("300");
    const buy = answerPantry(item, "buy");
    expect(buy).toMatchObject({ missing: { value: "300", unit: "g" }, uncertainty: null, product: { costCents: 199 }, pantryCheck: { answer: "buy" } });
    expect(stateOfItem(buy)).toBe("needed");
    const have = answerPantry(buy, "have");
    expect(have).toMatchObject({ missing: null, product: null, pantryCheck: { answer: "have", answeredFor: { value: "300", unit: "g" } } });
    expect(isAtHome({ content: have, state: stateOfItem(have) })).toBe(true);
    expect(answerPantry(have, "buy")).toEqual(buy);
    const plain = { ...item, pantryCheck: undefined };
    expect(answerPantry(plain, "have")).toBe(plain);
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
});
