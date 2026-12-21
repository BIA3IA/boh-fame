import type { Department, ItemRecipeRef, ProposedItem, Requirement } from "@boh/contracts";
import { describe, expect, it } from "vitest";
import { computeQuote } from "../cost/engine.ts";
import { input, line, lot, observation, product, recipe } from "../cost/fixtures.ts";
import { buildListItems, listTotals } from "./build.ts";
import { departmentOf, mapDepartmentOf } from "./departments.ts";
import { type ExistingItem, planRecalculation } from "./diff.ts";

const refs = (pairs: Array<[string, ItemRecipeRef]>) => new Map(pairs);
const dept = (id: string | null) => (id === "pasta" ? ("dispensa" as const) : id === "uova" ? ("latticini_uova" as const) : ("altro" as const));

function build(res: ReturnType<typeof computeQuote>, lineRecipe = new Map<string, ItemRecipeRef>(), hasStore = true) {
  return buildListItems(
    { requirements: res.requirements, purchaseLines: res.purchaseLines, missingUnresolved: res.costs.missingPurchase.unresolved },
    { lineRecipe, departmentOfIngredient: dept, hasStore },
  );
}

describe("list aggregation (spec §15.1, fixture C, AC-17)", () => {
  it("two recipes × 200 g of pasta, 50 g in the pantry: one row, one 500 g package, both recipes credited", () => {
    const pasta = product("pasta", { value: "500", unit: "g" });
    const a = line("pasta", "pasta", "200", "g", { lineId: "la" });
    const b = line("pasta", "pasta", "200", "g", { lineId: "lb" });
    const res = computeQuote(
      input({
        products: [pasta],
        observations: [observation(pasta, 120)],
        recipes: [recipe([a]), recipe([b])],
        lots: [lot("pasta", { value: "50", unit: "g" })],
      }),
    );
    const { items } = build(
      res,
      refs([
        ["la", { recipeId: "r1", title: "Carbonara" }],
        ["lb", { recipeId: "r2", title: "Cacio e pepe" }],
      ]),
    );
    expect(items).toHaveLength(1);
    const [row] = items;
    expect(row!.required).toEqual({ value: "400", unit: "g" });
    expect(row!.missing).toEqual({ value: "350", unit: "g" });
    expect(row!.product).toMatchObject({ packages: 1, costCents: 120, leftover: { value: "150", unit: "g" } });
    expect(row!.recipes.map((r) => r.title)).toEqual(["Carbonara", "Cacio e pepe"]);
    expect(row!.department).toBe("dispensa");
    expect(listTotals([{ content: row!, checked: false, state: "needed" }], true)).toEqual({ knownCents: 120, undeterminedRows: 0, complete: true });
  });

  it("one product for two requirements (yolks and whites from whole eggs) is one row, bought once", () => {
    const eggs = product("uova", { value: "6", unit: "piece" }, { ingredientIds: ["albume", "tuorlo"] });
    const res = computeQuote(
      input({
        products: [eggs],
        observations: [observation(eggs, 260)],
        recipes: [recipe([line("tuorlo", "tuorlo", "3", "piece"), line("albume", "albume", "2", "piece")])],
      }),
    );
    const { items } = build(res);
    expect(items).toHaveLength(1);
    expect(items[0]!.requirementIds).toHaveLength(2);
    expect(items[0]!.name).toBe("tuorlo, albume");
    expect(items[0]!.product?.packages).toBe(1);
  });

  it("covered requirements are not listed; q.b. and missing prices stay rows to complete, never 0 €", () => {
    const pasta = product("pasta", { value: "500", unit: "g" });
    const res = computeQuote(
      input({
        products: [pasta],
        observations: [observation(pasta, 120)],
        recipes: [recipe([line("pasta", "pasta", "200", "g"), line("sale", "sale", null, null), line("guanciale", "guanciale", "100", "g")])],
        lots: [lot("pasta", { value: "1000", unit: "g" }), lot("sale", null)],
      }),
    );
    const built = build(res);
    expect(built.coveredByPantry).toEqual(["pasta"]);
    const byName = new Map(built.items.map((i) => [i.name, i]));
    expect([...byName.keys()].sort()).toEqual(["guanciale", "sale"]);
    expect(byName.get("sale")!.uncertainty).toBe("quantity_unknown");
    expect(byName.get("guanciale")!.uncertainty).toBe("no_product");
    expect(byName.get("guanciale")!.missing).toEqual({ value: "100", unit: "g" });
    const totals = listTotals(built.items.map((content) => ({ content, checked: false, state: "needed" as const })), true);
    expect(totals).toEqual({ knownCents: 0, undeterminedRows: 2, complete: false });
  });

  it("without a store the rows say so instead of 'missing price'", () => {
    const res = computeQuote(input({ recipes: [recipe([line("pasta", "pasta", "200", "g")])] }));
    const { items } = build(res, new Map(), false);
    expect(items[0]!.uncertainty).toBe("no_store");
    expect(listTotals([{ content: items[0]!, checked: false, state: "needed" }], false).knownCents).toBeNull();
  });

  it("the department comes from the database; the frozen map only when the column is empty", () => {
    // The column wins, also over the map (olio-evo was «dispensa» in the map).
    expect(departmentOf({ key: "olio-evo", department: "spezie_condimenti" })).toBe("spezie_condimenti");
    expect(departmentOf({ key: "pane-casereccio", department: "pane_forno" })).toBe("pane_forno");
    expect(departmentOf({ key: "vino-bianco", department: "bevande" })).toBe("bevande");
    expect(departmentOf({ key: "sconosciuto", department: "surgelati" })).toBe("surgelati");
    // Empty column: the map as it was before step 3 (alimenti.md §10).
    expect(departmentOf({ key: "spaghetti", department: null })).toBe("dispensa");
    expect(departmentOf({ key: "olio-evo", department: null })).toBe("dispensa");
    expect(departmentOf({ key: "zucchina", department: null })).toBe("ortofrutta");
    expect(departmentOf({ key: "guanciale", department: null })).toBe("carne_pesce");
    expect(departmentOf({ key: "uovo", department: null })).toBe("latticini_uova");
    expect(departmentOf({ key: "sconosciuto", department: null })).toBe("altro");
    // No ingredient (an unrecognised line): «altro».
    expect(departmentOf(null)).toBe("altro");
    expect(departmentOf(undefined)).toBe("altro");
  });

  it("the frozen map knows none of the three new departments", () => {
    for (const key of ["pane-casereccio", "vino-bianco", "pepe-nero", "olio-evo", "sale-fino"]) expect(mapDepartmentOf(key)).toBe("dispensa");
    expect(mapDepartmentOf(null)).toBe("altro");
  });

  it("sorts rows in shop order, the new departments in their place", () => {
    const req = (id: string, name: string) => ({ requirementId: id, name, ingredient: { id, name }, status: "to_buy" as const, required: null, missing: null, baseUnit: "g" as const, hasUnknownPart: true, lineIds: [], presenceUnknownLotIds: [] });
    const departments: Record<string, Department> = { a: "altro", b: "bevande", c: "spezie_condimenti", d: "dispensa", e: "pane_forno", f: "ortofrutta", g: "surgelati" };
    const { items } = buildListItems(
      { requirements: Object.keys(departments).map((k) => req(k, k)) as unknown as Requirement[], purchaseLines: [], missingUnresolved: [] },
      { lineRecipe: new Map(), departmentOfIngredient: (id) => departments[id!]!, hasStore: true },
    );
    expect(items.map((i) => i.department)).toEqual(["ortofrutta", "pane_forno", "dispensa", "spezie_condimenti", "bevande", "surgelati", "altro"]);
  });
});

function item(key: string, value: string | null, extra: Partial<ProposedItem> = {}): ProposedItem {
  return {
    key,
    requirementIds: [key],
    ingredientId: null,
    name: key,
    department: "altro",
    required: value === null ? null : { value, unit: "g" },
    missing: value === null ? null : { value, unit: "g" },
    hasUnknownPart: value === null,
    product: null,
    uncertainty: null,
    recipes: [{ recipeId: "r1", title: "Ricetta" }],
    ...extra,
  };
}

const existing = (id: string, content: ProposedItem | null, checked = false, extra: Partial<ExistingItem> = {}): ExistingItem => ({
  id,
  origin: content ? "recipe" : "manual",
  content,
  checked,
  state: "needed",
  topUp: null,
  ...extra,
});

describe("recalculation plan (spec §15.3, AC-33)", () => {
  it("keeps manual rows and ticks; a grown need on a bought row shows the top-up", () => {
    const plan = planRecalculation(
      [existing("m1", null), existing("i-pasta", item("pasta", "200"), true), existing("i-uova", item("uova", "2"))],
      [item("pasta", "350"), item("uova", "4")],
    );
    expect(plan.manualKept).toBe(1);
    expect(plan.ops).toEqual([
      { op: "keep_checked", itemId: "i-pasta", item: item("pasta", "350"), topUp: { value: "150", unit: "g" } },
      { op: "update", itemId: "i-uova", item: item("uova", "4") },
    ]);
    expect(plan.changes.map((c) => c.kind)).toEqual(["top_up", "update"]);
  });

  it("a bought row no longer needed is kept apart; an unbought one is removed; new needs are added", () => {
    const plan = planRecalculation(
      [existing("i-a", item("a", "100"), true), existing("i-b", item("b", "100")), existing("i-c", item("c", "100"))],
      [item("c", "100"), item("d", "50")],
    );
    expect(plan.ops).toEqual([
      { op: "add", item: item("d", "50") },
      { op: "not_needed", itemId: "i-a" },
      { op: "remove", itemId: "i-b" },
    ]);
  });

  it("is idempotent: planning again over the applied state changes nothing", () => {
    const proposed = [item("a", "100"), item("b", null)];
    const plan = planRecalculation([existing("i-a", item("a", "100")), existing("i-b", item("b", null))], proposed);
    expect(plan.ops).toEqual([]);
    expect(plan.changes).toEqual([]);
  });

  it("a smaller need on a bought row keeps the tick without a top-up", () => {
    const plan = planRecalculation([existing("i-a", item("a", "300"), true)], [item("a", "100")]);
    expect(plan.ops).toEqual([{ op: "keep_checked", itemId: "i-a", item: item("a", "100"), topUp: null }]);
    expect(plan.changes[0]!.kind).toBe("unchanged_checked");
  });

  it("restock rows stay as they are: the recipes never change them, and they are not manual rows (frigo.md §8.2)", () => {
    const restock = item("restock:olio", "1000", { requirementIds: [], recipes: [] });
    const plan = planRecalculation([existing("r-olio", restock, false, { origin: "restock" }), existing("i-a", item("a", "100"))], [item("a", "100")]);
    expect(plan.ops).toEqual([]);
    expect(plan.changes).toEqual([]);
    expect(plan.manualKept).toBe(0);
  });

  it("a row that was 'no longer needed' and is needed again comes back", () => {
    const plan = planRecalculation([existing("i-a", item("a", "100"), false, { state: "not_needed" })], [item("a", "100")]);
    expect(plan.ops).toEqual([{ op: "update", itemId: "i-a", item: item("a", "100") }]);
  });

  it("after two foods are merged, the row of the one that went is the row of the one that stayed (alimenti.md §3.6)", () => {
    const at = (id: string, accepted: string[], value: string) => {
      const key = `ing:${accepted.join("+")}:mass`;
      return item(id, value, { key, requirementIds: [key], ingredientId: id });
    };
    const readsAs = (id: string) => (id === "a" ? "b" : id);
    const merged = at("b", ["b", "child"], "250");
    // Ticked: the tick stays, and only the growth is to buy.
    expect(planRecalculation([existing("i", at("a", ["a"], "200"), true)], [merged], readsAs).ops).toEqual([
      { op: "keep_checked", itemId: "i", item: merged, topUp: { value: "50", unit: "g" } },
    ]);
    expect(planRecalculation([existing("i", at("a", ["a"], "200"))], [merged], readsAs).ops).toEqual([{ op: "update", itemId: "i", item: merged }]);
    // The children the merge brought change the key of the food that stayed too.
    expect(planRecalculation([existing("i", at("b", ["b"], "250"), true)], [merged], readsAs).ops).toEqual([{ op: "keep_checked", itemId: "i", item: merged, topUp: null }]);
    // Both on the list: the row with the same key wins, the other is no longer needed.
    expect(planRecalculation([existing("i-a", at("a", ["a"], "200"), true), existing("i-b", merged)], [merged], readsAs).ops).toEqual([{ op: "not_needed", itemId: "i-a" }]);
    // Another dimension is another need.
    const pieces = item("b", "2", { key: "ing:b:count", requirementIds: ["ing:b:count"], ingredientId: "b" });
    expect(planRecalculation([existing("i", at("a", ["a"], "200"), true)], [pieces], readsAs).ops.map((o) => o.op)).toEqual(["add", "not_needed"]);
  });
});
