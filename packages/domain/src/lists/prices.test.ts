import { describe, expect, it } from "vitest";
import { computeQuote } from "../cost/engine.ts";
import { input, line, observation, product, recipe } from "../cost/fixtures.ts";
import { buildListItems } from "./build.ts";
import { type ExistingItem, onlyPrices, planRecalculation } from "./diff.ts";

/** «Aggiorna i prezzi» (docs/algoritmi/spesa.md A.9): prices move, what to buy does not. */
const pasta = product("pasta", { value: "500", unit: "g" });
const riso = product("riso", { value: "1", unit: "kg" });

function content(prices: { pasta?: number; riso?: number }, { grams = "200", indicative = false, foods = ["pasta", "riso"] } = {}) {
  const extra = indicative ? ({ sourceType: "provider", indicative: true } as const) : {};
  const res = computeQuote(
    input({
      products: [pasta, riso],
      observations: [...(prices.pasta === undefined ? [] : [observation(pasta, prices.pasta, extra)]), ...(prices.riso === undefined ? [] : [observation(riso, prices.riso, extra)])],
      recipes: [recipe(foods.map((n) => line(n, n, n === "pasta" ? grams : "200", "g")))],
    }),
  );
  return buildListItems(
    { requirements: res.requirements, purchaseLines: res.purchaseLines, missingUnresolved: res.costs.missingPurchase.unresolved },
    { lineRecipe: new Map(), departmentOfIngredient: () => "altro", hasStore: true },
  ).items;
}
const rows = (items: ReturnType<typeof content>, over: Partial<ExistingItem> = {}): ExistingItem[] =>
  items.map((c) => ({ id: c.name, origin: "recipe", content: c, checked: false, state: "needed", topUp: null, ...over }));
const prices = (written: ExistingItem[], now: ReturnType<typeof content>) => onlyPrices(written, planRecalculation(written, now));

describe("onlyPrices", () => {
  it("a q.b. row saved without a price gets the estimate of one package", () => {
    const basilico = product("basilico", { value: "20", unit: "g" });
    const res = computeQuote(input({ products: [basilico], observations: [observation(basilico, 99)], recipes: [recipe([line("basilico", "basilico", null, null)])] }));
    const make = (possibleLines?: typeof res.possibleLines) =>
      buildListItems(
        { requirements: res.requirements, purchaseLines: res.purchaseLines, missingUnresolved: res.costs.missingPurchase.unresolved, ...(possibleLines ? { possibleLines } : {}) },
        { lineRecipe: new Map(), departmentOfIngredient: () => "altro", hasStore: true },
      ).items;
    const { ops, changes } = prices(rows(make()), make(res.possibleLines));
    expect(changes).toMatchObject([{ name: "basilico", beforeCents: null, afterCents: 99 }]);
    expect(ops).toMatchObject([{ op: "update", item: { product: { costCents: null, estimatedCostCents: 99 } } }]);
  });

  it("the rows with another price, and only those", () => {
    const { ops, changes } = prices(rows(content({ pasta: 87, riso: 250 })), content({ pasta: 109, riso: 250 }));
    expect(changes).toEqual([{ itemId: "pasta", name: "pasta", beforeCents: 87, afterCents: 109 }]);
    expect(ops).toMatchObject([{ op: "update", itemId: "pasta", item: { product: { costCents: 109 } } }]);
  });

  it("an indicative price counts too, and says so", () => {
    const { changes } = prices(rows(content({ pasta: 87 }, { indicative: true })), content({ pasta: 109 }, { indicative: true }));
    expect(changes).toEqual([{ itemId: "pasta", name: "pasta", beforeCents: 87, afterCents: 109, indicative: true }]);
  });

  it("a price that comes or goes is null on that side, never zero", () => {
    expect(prices(rows(content({ pasta: 87 })), content({})).changes).toEqual([{ itemId: "pasta", name: "pasta", beforeCents: 87, afterCents: null }]);
    expect(prices(rows(content({})), content({ pasta: 87 })).changes).toEqual([{ itemId: "pasta", name: "pasta", beforeCents: null, afterCents: 87 }]);
  });

  it("a ticked row keeps its price", () => {
    expect(prices(rows(content({ pasta: 87 }), { checked: true }), content({ pasta: 109 }))).toMatchObject({ ops: [], changes: [] });
  });

  it("no row comes, goes or asks for another amount", () => {
    const written = rows(content({ pasta: 87 }, { foods: ["pasta"] }));
    expect(prices(written, content({ pasta: 109 }, { grams: "700", foods: ["pasta"] }))).toMatchObject({ ops: [], changes: [] });
    expect(prices(written, content({ riso: 250 }, { foods: ["riso"] }))).toMatchObject({ ops: [], changes: [] });
  });

  it("another product is said by name, also at the same price", () => {
    const other = (c: number) => content({ pasta: 87 }, { foods: ["pasta"] }).map((i) => ({ ...i, product: { ...i.product!, productId: "altra", name: "Pasta Prova", packageLabel: "1 kg", costCents: c, estimatedCostCents: c } }));
    const written = rows(content({ pasta: 87 }, { foods: ["pasta"] }));
    expect(prices(written, other(80)).changes).toEqual([{ itemId: "pasta", name: "pasta", beforeCents: 87, afterCents: 80, product: "Pasta Prova, 1 kg" }]);
    expect(prices(written, other(87)).changes).toEqual([{ itemId: "pasta", name: "pasta", beforeCents: 87, afterCents: 87, product: "Pasta Prova, 1 kg" }]);
  });

  describe("two rows in one package", () => {
    /** Pasta buys the package; riso, asked and answered «Da comprare», counts on it. */
    const two = (cents: number, together = true, holderAtHome = false) => {
      const [p, r] = content({ pasta: cents, riso: cents }) as [ReturnType<typeof content>[0], ReturnType<typeof content>[0]];
      const check = (ifBought: object, answer: string) => ({ reason: "unknown_quantity", answer, answeredFor: null, ifBought: { missing: null, ...ifBought } });
      const own = { product: p.product, uncertainty: p.uncertainty };
      const holder = holderAtHome ? { ...p, product: null, missing: null, uncertainty: "pantry_quantity_unknown", pantryCheck: check(own, "have") } : p;
      const inside = together ? { product: null, uncertainty: "in_other_package", inPackageOf: p.key } : { product: r.product, uncertainty: r.uncertainty };
      const guest = { ...r, missing: null, ...inside, inPackageOf: undefined, pantryCheck: check(inside, "buy") };
      return [holder, guest] as unknown as ReturnType<typeof content>;
    };
    const update = (written: ExistingItem[], now: ReturnType<typeof content>) => onlyPrices(written, { ops: written.map((w, i) => ({ op: "update" as const, itemId: w.id, item: now[i]! })) });

    it("move together, or stay together", () => {
      expect(update(rows(two(250)), two(300))).toMatchObject({ complete: true, changes: [{ itemId: "pasta", beforeCents: 250, afterCents: 300 }] });
      // The package no longer serves both: a cheaper one for the first alone would leave the second without.
      expect(update(rows(two(250)), two(150, false))).toEqual({ ops: [], changes: [], complete: false });
    });

    it("one already bought does not hold the other back, unless its package becomes another", () => {
      const written = rows(two(250)).map((r, i) => ({ ...r, checked: i === 1 }));
      expect(prices(written, two(300))).toMatchObject({ complete: true, changes: [{ itemId: "pasta", afterCents: 300 }] });
      const other = two(150).map((x) => (x.product ? { ...x, product: { ...x.product, productId: "altra" } } : x));
      expect(prices(written, other)).toEqual({ ops: [], changes: [], complete: false });
    });

    it("the price is on the row that has the package in the list", () => {
      const written = rows(two(250, true, true)).map((r, i) => ({ ...r, state: i === 0 ? ("not_needed" as const) : r.state }));
      expect(update(written, two(300, true, true)).changes).toMatchObject([{ itemId: "riso", beforeCents: 250, afterCents: 300 }]);
    });
  });
});
