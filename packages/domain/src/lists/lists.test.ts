import type { Department, ItemRecipeRef, ItemSeen, PantryHolds, ProposedItem, Requirement } from "@boh/contracts";
import { describe, expect, it } from "vitest";
import { computeQuote } from "../cost/engine.ts";
import { input, line, lot, observation, product, recipe } from "../cost/fixtures.ts";
import { buildListItems, listTotals } from "./build.ts";
import { departmentOf, mapDepartmentOf } from "./departments.ts";
import { type ExistingItem, type NeedToCheck, planRecalculation, sameToBuy, seenOf } from "./diff.ts";

const refs = (pairs: Array<[string, ItemRecipeRef]>) => new Map(pairs);
const dept = (id: string | null) => (id === "pasta" ? ("dispensa" as const) : id === "uova" ? ("latticini_uova" as const) : ("altro" as const));

function build(res: ReturnType<typeof computeQuote>, lineRecipe = new Map<string, ItemRecipeRef>(), hasStore = true) {
  return buildListItems(
    { requirements: res.requirements, purchaseLines: res.purchaseLines, possibleLines: res.possibleLines, missingUnresolved: res.costs.missingPurchase.unresolved },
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
    expect(listTotals([{ content: row!, checked: false, state: "needed" }], true)).toEqual({ knownCents: 120, undeterminedRows: 0, estimatedCents: 120, unpricedRows: 0, complete: true });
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
    expect(totals).toEqual({ knownCents: 0, undeterminedRows: 2, estimatedCents: 0, unpricedRows: 2, complete: false });
  });

  it("q.b. with a product in the store: one package as an estimate, as in the cost detail of the recipe, never in the certain total", () => {
    const basilico = product("basilico", { value: "20", unit: "g" });
    const pasta = product("pasta", { value: "500", unit: "g" });
    const res = computeQuote(
      input({
        products: [basilico, pasta],
        observations: [observation(basilico, 99), observation(pasta, 120)],
        recipes: [recipe([line("basilico", "basilico", null, null), line("pasta", "pasta", "200", "g")])],
      }),
    );
    const { items } = build(res);
    const row = items.find((i) => i.name === "basilico")!;
    expect(row).toMatchObject({ uncertainty: "quantity_unknown", missing: null, product: { productId: basilico.productId, packages: 1, costCents: null, estimatedCostCents: 99, leftover: null } });
    const totals = listTotals(items.map((content) => ({ content, checked: false, state: "needed" as const })), true);
    expect(totals).toEqual({ knownCents: 120, undeterminedRows: 1, estimatedCents: 219, unpricedRows: 0, complete: false });
  });

  it("q.b. of a food that may be at home asks first, without a package price", () => {
    const sale = product("sale", { value: "1", unit: "kg" });
    const res = computeQuote(input({ products: [sale], observations: [observation(sale, 40)], recipes: [recipe([line("sale", "sale", null, null)])], lots: [lot("sale", null)] }));
    expect(build(res).items).toMatchObject([{ name: "sale", product: null }]);
  });

  it("two q.b. foods sold as the same product: each row shows one package", () => {
    const erbe = product("erbe", { value: "10", unit: "g" }, { ingredientIds: ["salvia", "rosmarino"] });
    const res = computeQuote(
      input({
        products: [erbe],
        observations: [observation(erbe, 150)],
        recipes: [recipe([line("salvia", "salvia", null, null), line("rosmarino", "rosmarino", null, null)])],
      }),
    );
    const { items } = build(res);
    expect(items.every((i) => i.product)).toBe(true);
    for (const row of items) expect(row.product).toMatchObject({ packages: 1, estimatedCostCents: 150, costCents: null });
  });

  it("«2 rotoli» is a row to buy: two packages, an estimate, and the words of the recipe", () => {
    const roll = product("sfoglia", { value: "230", unit: "g" });
    const res = computeQuote(input({ products: [roll], observations: [observation(roll, 129)], recipes: [recipe([line("sfoglia", "sfoglia", "2", null, { unitText: "rotolo", baseDimension: "mass" })])] }));
    const { items } = build(res);
    expect(items).toMatchObject([{ required: null, missing: null, hasUnknownPart: true, unmeasured: { amounts: [{ unit: "rotolo", value: "2" }], toTaste: false }, uncertainty: "package_assumed", product: { packages: 2, costCents: null, estimatedCostCents: 258 } }]);
    expect(listTotals([{ content: items[0]!, checked: false, state: "needed" }], true)).toEqual({ knownCents: 0, undeterminedRows: 1, estimatedCents: 258, unpricedRows: 0, complete: false });
  });

  it("a price from an indicative source is marked on its row and never enters the known total", () => {
    const pasta = product("pasta", { value: "500", unit: "g" });
    const res = computeQuote(
      input({ products: [pasta], observations: [observation(pasta, 120, { sourceType: "provider", indicative: true })], recipes: [recipe([line("pasta", "pasta", "200", "g")])] }),
    );
    const { items } = build(res);
    expect(items[0]!.uncertainty).toBe("indicative_source");
    const totals = listTotals([{ content: items[0]!, checked: false, state: "needed" }], true);
    expect(totals).toEqual({ knownCents: 0, undeterminedRows: 1, estimatedCents: 120, unpricedRows: 0, complete: false });
  });

  it("certain, indicative, variable weight and no price: only the last one counts as without a price", () => {
    const pasta = product("pasta", { value: "500", unit: "g" });
    const riso = product("riso", { value: "1", unit: "kg" });
    const zucca = product("zucca", { value: "1", unit: "kg" }, { variableWeight: true });
    const res = computeQuote(
      input({
        products: [pasta, riso, zucca],
        observations: [observation(pasta, 120), observation(riso, 250, { sourceType: "provider", indicative: true }), observation(zucca, 300)],
        recipes: [recipe(["pasta", "riso", "zucca", "guanciale"].map((n) => line(n, n, "400", "g")))],
      }),
    );
    const totals = listTotals(build(res).items.map((content) => ({ content, checked: false, state: "needed" as const })), true);
    expect(totals).toEqual({ knownCents: 120, undeterminedRows: 3, estimatedCents: 670, unpricedRows: 1, complete: false });
  });

  it("without a store the rows say so instead of 'missing price'", () => {
    const res = computeQuote(input({ recipes: [recipe([line("pasta", "pasta", "200", "g")])] }));
    const { items } = build(res, new Map(), false);
    expect(items[0]!.uncertainty).toBe("no_store");
    expect(listTotals([{ content: items[0]!, checked: false, state: "needed" }], false)).toEqual({ knownCents: null, undeterminedRows: 1, estimatedCents: null, unpricedRows: 1, complete: false });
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
      { op: "keep_checked", itemId: "i-pasta", item: item("pasta", "350"), topUp: { value: "150", unit: "g" }, check: null },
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
    expect(plan.ops).toEqual([{ op: "keep_checked", itemId: "i-a", item: item("a", "100"), topUp: null, check: null }]);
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

  describe("a bought row that went into a pantry", () => {
    const bought = (entered: ExistingItem["entered"]) => existing("i-pasta", item("pasta", "200"), true, { entered });
    /** Now 400 g are needed; `missing` is what the pantry of the sums does not have. */
    const now = (missing: string | null, required: string | null = "400") => item("pasta", missing, { required: required === null ? null : { value: required, unit: "g" } });
    const topUp = (e: ExistingItem, p: ProposedItem) => planRecalculation([e], [p]).ops[0];
    const g = (value: string) => ({ value, unit: "g" as const });

    it("in this pantry: it is already in the count, so all that is missing is to buy", () => {
      expect(topUp(bought([{ here: true, quantity: g("200") }]), now("200"))).toMatchObject({ op: "keep_checked", topUp: g("200") });
      expect(topUp(bought([{ here: true, quantity: g("200") }]), now("300", "500"))).toMatchObject({ topUp: g("300") });
      // Less was bought, or how much is not known: the pantry says what is missing.
      expect(topUp(bought([{ here: true, quantity: g("150") }]), now("250"))).toMatchObject({ topUp: g("250") });
      expect(topUp(bought([{ here: true, quantity: null }]), now("250"))).toMatchObject({ topUp: g("250") });
    });

    it("in another pantry: it comes off for what it was, in whatever unit", () => {
      expect(topUp(bought([{ here: false, quantity: { value: "0.15", unit: "kg" } }]), now("400"))).toMatchObject({ topUp: g("250") });
      expect(topUp(bought([{ here: false, quantity: g("200") }, { here: false, quantity: g("200") }]), now("400"))).toMatchObject({ topUp: null });
      expect(topUp(bought([{ here: true, quantity: g("200") }, { here: false, quantity: g("50") }]), now("200"))).toMatchObject({ topUp: g("150") });
    });

    it("an unknown amount in the way is neither zero nor a number: to check", () => {
      const cases: Array<[ExistingItem["entered"], ProposedItem]> = [
        [[{ here: false, quantity: null }], now("400")],
        [[{ here: false, quantity: { value: "2", unit: "piece" } }], now("400")],
        [[{ here: true, quantity: null }], now(null)],
      ];
      for (const [entered, p] of cases) {
        const plan = planRecalculation([bought(entered)], [p]);
        expect(plan.ops).toMatchObject([{ op: "to_check", itemId: "i-pasta", check: { open: true } }]);
        expect(plan.changes).toMatchObject([{ kind: "to_check", after: null }]);
      }
      // «q.b.» on a row bought for «q.b.» asks for nothing more; on one bought by weight, who knows.
      const salt = existing("i-sale", item("sale", null), true, { entered: [{ here: false, quantity: null }] });
      expect(topUp(salt, item("sale", null))).toMatchObject({ op: "keep_checked", topUp: null, check: null });
      expect(topUp(bought([{ here: false, quantity: null }]), now(null, null))).toMatchObject({ op: "keep_checked", topUp: null, check: { open: true } });
    });
  });

  describe("a bought row and the meals gone by (spesa.md §8.1)", () => {
    const g = (value: string) => ({ value, unit: "g" as const });
    const need = (items: ProposedItem[], covered: string[] = []) => new Map([["", { items, covered }]]);
    const bought = (value: string, extra: Partial<ExistingItem> = {}) => existing("i-pasta", item("pasta", value), true, extra);

    it("covered by the pantry, or needed only by a meal gone by, it stays as it is", () => {
      for (const options of [{ covered: ["pasta"] }, { withPast: need([item("pasta", "200")]) }, { withPast: need([], ["pasta"]) }]) {
        const plan = planRecalculation([bought("200")], [], options);
        expect(plan.ops).toEqual([]);
        expect(plan.changes.map((c) => c.kind)).toEqual(["unchanged_checked"]);
      }
      expect(planRecalculation([bought("200")], []).ops).toEqual([{ op: "not_needed", itemId: "i-pasta" }]);
    });

    it("an old top-up goes when nothing is missing any more, and the preview says so", () => {
      const row = bought("200", { topUp: g("200"), entered: [{ here: true, quantity: g("200") }, { here: true, quantity: g("200") }] });
      const done = [{ kind: "top_up_done", itemId: "i-pasta", name: "pasta", before: g("200"), after: null }];
      for (const options of [{ covered: ["pasta"] }, { withPast: need([item("pasta", "200")]) }]) {
        const plan = planRecalculation([row], [], options);
        expect(plan.ops).toEqual([{ op: "settle", itemId: "i-pasta" }]);
        expect(plan.changes).toEqual(done);
      }
      // Never in a pantry, and the meal it was for is taken away.
      const loose = planRecalculation([bought("200", { topUp: g("200") })], [item("pasta", "200")]);
      expect(loose.ops).toEqual([{ op: "keep_checked", itemId: "i-pasta", item: item("pasta", "200"), topUp: null, check: null }]);
      expect(loose.changes).toEqual(done);
    });

    it("never in a pantry: the meals gone by ate it, so they count", () => {
      // 400 bought for Monday and Wednesday; on Tuesday Thursday asks for 200 more.
      const plan = planRecalculation([bought("400")], [item("pasta", "400")], { withPast: need([item("pasta", "600")]) });
      expect(plan.changes).toMatchObject([{ kind: "top_up", after: g("200") }]);
      // In the pantry they don't: it already went down.
      expect(planRecalculation([bought("400", { entered: [{ here: true, quantity: g("400") }] })], [item("pasta", "200")], { withPast: need([item("pasta", "400")]) }).changes).toMatchObject([{ kind: "top_up", after: g("200") }]);
    });

    it("part in the list's pantry and part elsewhere: when it matters who ate which, to check", () => {
      const both = bought("400", { entered: [{ here: true, quantity: g("200") }, { here: false, quantity: g("200") }] });
      expect(planRecalculation([both], [item("pasta", "200")], { withPast: need([item("pasta", "400")]) }).ops).toMatchObject([{ op: "to_check", itemId: "i-pasta" }]);
      // Something is missing in any case, or nothing is.
      expect(planRecalculation([both], [item("pasta", "300")], { withPast: need([item("pasta", "350")]) }).changes).toMatchObject([{ kind: "top_up", after: g("150") }]);
      expect(planRecalculation([both], [item("pasta", "100")], { withPast: need([item("pasta", "200")]) }).ops).toMatchObject([{ op: "keep_checked", topUp: null }]);
    });

    it("bought without knowing how much, and now a number is needed: to check", () => {
      expect(planRecalculation([existing("i-sale", item("sale", null), true)], [item("sale", "10")]).ops).toMatchObject([{ op: "to_check", itemId: "i-sale" }]);
      expect(planRecalculation([existing("i-sale", item("sale", null), true)], [item("sale", null)]).ops).toMatchObject([{ op: "keep_checked", topUp: null }]);
    });

    it("a new meal with no amount, on a row bought by amounts: to check, in a pantry or not", () => {
      const more = item("pasta", "200", { hasUnknownPart: true });
      for (const row of [bought("200"), bought("200", { entered: [{ here: false, quantity: g("200") }] })]) {
        const plan = planRecalculation([row], [more]);
        expect(plan.ops).toMatchObject([{ op: "keep_checked", topUp: null, check: { open: true } }]);
        expect(plan.changes).toMatchObject([{ kind: "to_check" }]);
      }
      // What is missing for sure is still said, with the doubt next to it.
      const both = planRecalculation([bought("200")], [item("pasta", "800", { hasUnknownPart: true })]);
      expect(both.ops).toMatchObject([{ op: "keep_checked", topUp: g("600"), check: { open: true } }]);
      expect(both.changes).toMatchObject([{ kind: "top_up", after: g("600") }]);
      // Bought for that too: nothing new.
      expect(planRecalculation([existing("i-pasta", more, true)], [more]).ops).toMatchObject([{ op: "keep_checked", topUp: null }]);
      // Once the pantry covers it, there is nothing to check.
      expect(planRecalculation([bought("200", { toCheck: true })], [], { covered: ["pasta"] }).ops).toEqual([{ op: "settle", itemId: "i-pasta" }]);
    });

    it("looked at once, «controlla» comes back only when there is more to cook", () => {
      const row = (extra: Partial<ExistingItem>) => bought("200", { entered: [{ here: false, quantity: null }], ...extra });
      const [first] = planRecalculation([row({})], [item("pasta", "400")]).ops as Array<{ check: NeedToCheck }>;
      const checkedFor = first!.check;
      // Nobody looked yet: it stays. Somebody did: quiet, also for less.
      expect(planRecalculation([row({ checkedFor, toCheck: true })], [item("pasta", "400")])).toMatchObject({ ops: [{ check: { open: true } }], changes: [{ kind: "to_check" }] });
      for (const grams of ["400", "200"]) expect(planRecalculation([row({ checkedFor, toCheck: false })], [item("pasta", grams)])).toMatchObject({ ops: [{ check: { open: false } }], changes: [{ kind: "unchanged_checked" }] });
      expect(planRecalculation([row({ checkedFor, toCheck: false })], [item("pasta", "600")])).toMatchObject({ ops: [{ check: { open: true } }], changes: [{ kind: "to_check" }] });
      // Monday's 200 g went by and Thursday asks for 200: as much as before to cook, but 600 g in all.
      expect(planRecalculation([row({ checkedFor, toCheck: false })], [item("pasta", "400")], { withPast: need([item("pasta", "600")]) })).toMatchObject({ changes: [{ kind: "to_check" }] });
    });

    it("looked at once, «controlla» comes back when the pantry has less, with nothing more to cook", () => {
      const row = (toCheck: boolean, checkedFor: NeedToCheck | null) => bought("200", { entered: [{ here: false, quantity: null }], toCheck, checkedFor });
      const lacking = (grams: string | null, holds: PantryHolds = "known") => item("pasta", "800", { gaps: [{ requirementId: "pasta", uncovered: grams === null ? null : g(grams), holds }] });
      const [first] = planRecalculation([row(false, null)], [lacking("100")]).ops as Array<{ check: NeedToCheck }>;
      expect(first!.check).toMatchObject({ required: g("800"), gaps: [{ uncovered: g("100") }] });
      for (const grams of ["100", "50", "0"]) expect(planRecalculation([row(false, first!.check)], [lacking(grams)])).toMatchObject({ ops: [{ check: { open: false, gaps: [{ uncovered: g("100") }] } }] });
      expect(planRecalculation([row(false, first!.check)], [lacking("800")])).toMatchObject({ ops: [{ check: { open: true, gaps: [{ uncovered: g("800") }] } }], changes: [{ kind: "to_check" }] });
      // Not answered yet: the answer will be about the need of now.
      expect(planRecalculation([row(true, { ...first!.check, gaps: lacking("800").gaps! })], [lacking("100")])).toMatchObject({ ops: [{ check: { open: true, gaps: [{ uncovered: g("100") }] } }] });
      // Only q.b.: there is no amount to compare, but it was there and now it is not.
      for (const [holds, open] of [["known", false], ["nothing", true]] as const) {
        const [op] = planRecalculation([row(false, { ...first!.check, gaps: lacking(null).gaps! })], [lacking(null, holds)]).ops as Array<{ check: NeedToCheck }>;
        expect(op!.check).toMatchObject({ open });
      }
      // It held some without saying how much, and now it is known to hold nothing.
      expect(planRecalculation([row(false, { ...first!.check, gaps: lacking("800", "unknown").gaps! })], [lacking("800")])).toMatchObject({ ops: [{ check: { open: true } }] });
    });

    it("one product for two needs, and only one is left: the same row, not a second one", () => {
      const eggs = item("albume|tuorlo", "6", { requirementIds: ["albume", "tuorlo"], name: "tuorlo, albume" });
      const left = item("tuorlo", "3");
      const plan = planRecalculation([existing("i-uova", eggs, true)], [left], { withPast: need([eggs]) });
      expect(plan.ops).toEqual([{ op: "keep_checked", itemId: "i-uova", item: left, topUp: null, check: null }]);
      // Not bought, it is written again for what is left.
      expect(planRecalculation([existing("i-uova", eggs)], [left], { withPast: need([eggs]) }).ops).toEqual([{ op: "add", item: left }, { op: "remove", itemId: "i-uova" }]);
    });

    it("one product for two needs, in the pantry as one of them: the same row says to check, and no second box", () => {
      const box = item("ing:e:count|ing:y:count", "6", { requirementIds: ["ing:e:count", "ing:y:count"], name: "tuorlo, uovo" });
      const yolks = item("ing:y:count", "4", { name: "tuorlo" });
      const inAs = (as: string, here = true) => existing("i-uova", box, true, { entered: [{ here, quantity: g("6"), as }] });
      // The eggs are in, so only the yolks are left to find: how many the eggs give is not for us to say.
      const plan = planRecalculation([inAs("e")], [yolks], { covered: ["uovo"] });
      expect(plan.ops).toMatchObject([{ op: "to_check", itemId: "i-uova" }]);
      expect(plan.changes.map((c) => c.kind)).toEqual(["to_check"]);
      // In as yolks, and more yolks are needed: the usual sum.
      expect(planRecalculation([inAs("y")], [item("ing:y:count", "2", { name: "tuorlo" })], { covered: ["uovo"] }).ops).toMatchObject([{ op: "keep_checked", itemId: "i-uova", topUp: g("2") }]);
      // Nothing is left to buy: it did its job, and the row stays as it is.
      expect(planRecalculation([inAs("e")], [], { covered: ["tuorlo", "uovo"] }).ops).toEqual([]);
      expect(planRecalculation([inAs("e")], [], { covered: ["uovo"] }).ops).toEqual([]);
    });

    it("one product for three needs that come apart: the bought row answers for all of them, and nothing is asked twice", () => {
      const keys = ["ing:a:count", "ing:e:count", "ing:y:count"];
      const box = item(keys.join("|"), "8", { requirementIds: keys, name: "uovo, tuorlo, albume" });
      const inAs = (as: string, quantity: ReturnType<typeof g> | null, extra: Partial<ExistingItem> = {}) => existing("i-uova", box, true, { entered: [{ here: true, quantity, as }], ...extra });
      const [whites, yolks] = [item("ing:a:count", "2", { name: "albume" }), item("ing:y:count", "4", { name: "tuorlo" })];
      const eggs = (missing: string | null) => item("ing:e:count", "2", { name: "uovo", missing: missing === null ? null : g(missing) });

      // In as eggs; in as yolks with no amount, so the eggs are missing for sure and the yolks nobody knows; in as eggs with no amount.
      for (const [row, left] of [
        [inAs("e", g("6")), [whites, yolks]],
        [inAs("y", null), [eggs("2"), { ...yolks, missing: null }]],
        [inAs("e", null), [eggs(null), yolks]],
      ] as const) for (const order of [left, [...left].reverse()]) {
        const plan = planRecalculation([row], order);
        expect(plan.ops).toMatchObject([{ op: "to_check", itemId: "i-uova", check: { open: true, required: g("6") } }]);
        expect(plan.changes.map((c) => c.kind)).toEqual(["to_check"]);
        // Somebody looked: quiet, until there is more to cook of any of them.
        const checkedFor = (plan.ops[0] as { check: NeedToCheck }).check;
        const looked = { ...row, checkedFor, toCheck: false };
        expect(planRecalculation([looked], order).ops).toMatchObject([{ op: "to_check", check: { open: false } }]);
        for (const n of [0, 1]) {
          const grown = order.map((i, at) => (at === n ? { ...i, required: g("9") } : i));
          expect(planRecalculation([looked], grown).ops).toMatchObject([{ op: "to_check", check: { open: true } }]);
        }
      }

      // One egg in, and nobody has the rest: that is a real shortage, all of it is asked for on the same row.
      const short = planRecalculation([inAs("e", g("1"))], [eggs("1"), yolks]);
      expect(short.ops).toMatchObject([{ op: "keep_checked", itemId: "i-uova", topUp: g("5") }]);
      expect(short.changes).toMatchObject([{ kind: "top_up", name: "uovo, tuorlo", after: g("5") }]);
      // Pieces and grams are not one number, and not nothing.
      const grams = item("ing:y:mass", "40", { name: "tuorlo" });
      const both = { ...box, requirementIds: ["ing:e:count", "ing:y:mass"], key: "ing:e:count|ing:y:mass" };
      const pieces = item("ing:e:count", "2", { required: { value: "2", unit: "piece" }, missing: { value: "1", unit: "piece" } });
      expect(planRecalculation([{ ...inAs("e", null), content: both }], [pieces, grams]).ops).toMatchObject([{ op: "to_check", check: { open: true } }]);
      // A need the box was not bought for is still a row of its own.
      const milk = item("ing:m:volume", "200", { name: "latte" });
      expect(planRecalculation([inAs("e", g("6"))], [whites, yolks, milk]).ops.map((o) => o.op)).toEqual(["to_check", "add"]);
    });

    it("one product for two needs, part here and part elsewhere: what is elsewhere is taken away once, not from each", () => {
      const box = item("ing:e:count|ing:y:count", "12", { requirementIds: ["ing:e:count", "ing:y:count"], name: "uovo, tuorlo" });
      const row = existing("i-uova", box, true, { entered: [{ here: true, quantity: g("2"), as: "e" }, { here: false, quantity: g("4"), as: "e" }] });
      const left = [item("ing:e:count", "6", { missing: g("4") }), item("ing:y:count", "6")];
      expect(planRecalculation([row], left).ops).toMatchObject([{ op: "keep_checked", topUp: g("6") }]);
      // The yolks are also in another need, with the meals gone by: how many in all can't be told.
      const past = need([item("ing:e:count", "6"), item("ing:a:count|ing:y:count", "9", { requirementIds: ["ing:a:count", "ing:y:count"] })]);
      expect(planRecalculation([row], left, { withPast: past }).ops).toMatchObject([{ op: "to_check" }]);
    });

    it("not bought: the amount is right at once; only one nobody will cook waits for the preview when days are added", () => {
      const row = existing("i-pasta", item("pasta", "400"));
      const past = { withPast: need([item("pasta", "600")]) };
      for (const unseen of [true, false]) expect(planRecalculation([row], [item("pasta", "200")], { ...past, unseen }).ops).toEqual([{ op: "update", itemId: "i-pasta", item: item("pasta", "200") }]);
      expect(planRecalculation([row], [], { ...past, unseen: true }).ops).toEqual([]);
      expect(planRecalculation([row], [], past).changes.map((c) => c.kind)).toEqual(["remove"]);
      // The same amount for other meals: it counts from today, and there is nothing to say.
      const same = planRecalculation([row], [item("pasta", "400")], past);
      expect(same.ops).toEqual([{ op: "update", itemId: "i-pasta", item: item("pasta", "400") }]);
      expect(same.changes).toEqual([]);
    });
  });
});

describe("rows counted in packages (docs/decisions.md, «Un rotolo è una confezione»)", () => {
  const rolls = (value: string, unit = "rotolo") =>
    item("sfoglia", null, { unmeasured: { amounts: [{ unit, value }], toTaste: false }, uncertainty: "package_assumed", requirementIds: ["ing:sfoglia:mass"] });

  it("more rolls on a row not bought yet are an update; the same number in other words is written without a word", () => {
    expect(planRecalculation([existing("i", rolls("1"))], [rolls("3")])).toMatchObject({ ops: [{ op: "update" }], changes: [{ kind: "update" }] });
    const reworded = planRecalculation([existing("i", rolls("1"))], [rolls("1", "confezione")]);
    expect(reworded.ops).toMatchObject([{ op: "update", item: { unmeasured: { amounts: [{ unit: "confezione" }] } } }]);
    expect(reworded.changes.map((c) => c.kind)).not.toContain("update");
    expect(planRecalculation([existing("i", rolls("1"))], [rolls("1")]).ops).toEqual([]);
  });

  it("bought one, and now three are needed: to check, once", () => {
    const row = (extra: Partial<ExistingItem> = {}) => existing("i", rolls("1"), true, extra);
    const [op] = planRecalculation([row()], [rolls("3")]).ops as Array<{ check: NeedToCheck }>;
    expect(op!.check).toMatchObject({ open: true, packages: "3" });
    const looked = row({ toCheck: false, checkedFor: op!.check });
    expect(planRecalculation([looked], [rolls("3")])).toMatchObject({ ops: [{ check: { open: false } }], changes: [{ kind: "unchanged_checked" }] });
    expect(planRecalculation([looked], [rolls("4")])).toMatchObject({ ops: [{ check: { open: true, packages: "4" } }], changes: [{ kind: "to_check" }] });
    for (const n of ["1", "0.5"]) expect(planRecalculation([row()], [rolls(n)]).changes.map((c) => c.kind), n).toEqual(["unchanged_checked"]);
  });

  it("half a roll was bought as a whole one: it is enough up to there", () => {
    const now = (had: string, need: string) => planRecalculation([existing("i", rolls(had), true)], [rolls(need)]).changes.map((c) => c.kind);
    expect(now("0.5", "1")).toEqual(["unchanged_checked"]);
    expect(now("1.5", "2")).toEqual(["unchanged_checked"]);
    expect(now("1.5", "2.5")).toEqual(["to_check"]);
  });

  it("bought into this pantry, the meals gone by do not count again", () => {
    const here = existing("i", rolls("1"), true, { entered: [{ here: true, quantity: null }] });
    const plan = planRecalculation([here], [rolls("1")], { withPast: new Map([["", { items: [rolls("2")], covered: [] }]]) });
    expect(plan.changes.map((c) => c.kind)).toEqual(["unchanged_checked"]);
  });

  it("a row of before does not say how many packages: its tick is not refused for that", () => {
    const old = seenOf({ content: item("sfoglia", null), quantityText: null });
    expect(old).not.toHaveProperty("packages");
    expect(sameToBuy(old, seenOf({ content: rolls("1"), quantityText: null }))).toBe(true);
  });

  it("a row of before, without the words, asks nothing by itself", () => {
    expect(planRecalculation([existing("i", item("sfoglia", null), true)], [rolls("1")]).changes.map((c) => c.kind)).toEqual(["unchanged_checked"]);
  });

  it("one product for rolls and for grams of another food: the grams are what is known", () => {
    const roll = product("sfoglia", { value: "230", unit: "g" });
    const res = computeQuote(
      input({
        products: [roll],
        observations: [observation(roll, 129)],
        recipes: [recipe([line("sfoglia", "sfoglia", "1", null, { unitText: "rotolo", baseDimension: "mass" }), line("sfoglia o brisée", "sfoglia", "100", "g", { position: 2, acceptedIngredientIds: ["sfoglia", "brisee"] })])],
      }),
    );
    expect(build(res).items).toMatchObject([{ missing: { value: "100", unit: "g" }, product: { packages: 2, costCents: null } }]);
  });
});

describe("the amount a tick was put on (issue #130)", () => {
  const seen = (missing: string | null, over: Partial<ItemSeen> = {}): ItemSeen => ({ required: null, missing: missing === null ? null : { value: missing, unit: "g" }, hasUnknownPart: false, quantityText: null, ...over });

  it("is the same when there is the same to buy, whatever the unit, what is needed in all or the rounding", () => {
    expect(sameToBuy(seen("1500"), { ...seen(null), missing: { value: "1.5", unit: "kg" } })).toBe(true);
    expect(sameToBuy(seen("200"), seen("200", { required: { value: "900", unit: "g" } }))).toBe(true);
    // Nobody knows what is missing: the row asks for all of it.
    expect(sameToBuy(seen(null, { required: { value: "200", unit: "g" } }), seen("200"))).toBe(true);
    expect(sameToBuy(seen("1000"), seen("999.999"))).toBe(true);
    expect(sameToBuy(seen(null, { hasUnknownPart: true }), seen(null, { hasUnknownPart: true }))).toBe(true);
    expect(sameToBuy(seen(null), seen(null, { quantityText: "" }))).toBe(true);
  });

  it("is another one when there is more, less, in another measure, or a part with no amount", () => {
    for (const now of [seen("800"), seen("100"), seen(null), seen("200", { hasUnknownPart: true }), { ...seen(null), missing: { value: "200", unit: "ml" as const } }]) {
      expect(sameToBuy(seen("200"), now), JSON.stringify(now)).toBe(false);
      expect(sameToBuy(now, seen("200")), JSON.stringify(now)).toBe(false);
    }
    expect(sameToBuy(seen(null, { quantityText: "2 pacchi" }), seen(null, { quantityText: "6 pacchi" }))).toBe(false);
    const rolls = (packages?: string) => seen(null, { hasUnknownPart: true, ...(packages ? { packages } : {}) });
    expect(sameToBuy(rolls("1"), rolls("3"))).toBe(false);
    expect(sameToBuy(rolls("3"), rolls("3"))).toBe(true);
    // An app opened before the packages were counted does not say them.
    expect(sameToBuy(rolls(), rolls("3"))).toBe(true);
  });
});
