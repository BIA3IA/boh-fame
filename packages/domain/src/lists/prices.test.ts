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
    expect(prices(rows(content({ pasta: 87 }), { checked: true }), content({ pasta: 109 }))).toEqual({ ops: [], changes: [] });
  });

  it("no row comes, goes or asks for another amount", () => {
    const written = rows(content({ pasta: 87 }, { foods: ["pasta"] }));
    expect(prices(written, content({ pasta: 109 }, { grams: "700", foods: ["pasta"] }))).toEqual({ ops: [], changes: [] });
    expect(prices(written, content({ riso: 250 }, { foods: ["riso"] }))).toEqual({ ops: [], changes: [] });
  });
});
