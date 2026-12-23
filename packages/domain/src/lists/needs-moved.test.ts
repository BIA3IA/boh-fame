import { describe, expect, it } from "vitest";
import { computeQuote } from "../cost/engine.ts";
import { input, line, observation, product, recipe } from "../cost/fixtures.ts";
import { buildListItems } from "./build.ts";
import { type ExistingItem, needsMoved, planRecalculation } from "./diff.ts";

/** «La dispensa è cambiata» (docs/algoritmi/spesa.md §8): the rows that ask for something else. */
const pasta = product("pasta", { value: "500", unit: "g" });

function content(foods: Record<string, string>, price = 87) {
  const res = computeQuote(input({ products: [pasta], observations: [observation(pasta, price)], recipes: [recipe(Object.entries(foods).map(([n, grams]) => line(n, n, grams, "g")))] }));
  return buildListItems(
    { requirements: res.requirements, purchaseLines: res.purchaseLines, missingUnresolved: res.costs.missingPurchase.unresolved },
    { lineRecipe: new Map(), departmentOfIngredient: () => "altro", hasStore: true },
  ).items;
}
const rows = (items: ReturnType<typeof content>, over: Partial<ExistingItem> = {}): ExistingItem[] =>
  items.map((c) => ({ id: c.name, origin: "recipe", content: c, checked: false, state: "needed", topUp: null, ...over }));
const moved = (written: ExistingItem[], now: ReturnType<typeof content>) => needsMoved(written, planRecalculation(written, now));

describe("needsMoved", () => {
  const two = { pasta: "200", riso: "200" };

  it("nothing, when only the price is another", () => {
    expect(moved(rows(content(two)), content(two))).toBe(0);
    expect(moved(rows(content(two)), content(two, 109))).toBe(0);
  });

  it("a row with another amount, one that goes and one that comes", () => {
    expect(moved(rows(content(two)), content({ ...two, riso: "120" }))).toBe(1);
    expect(moved(rows(content(two)), content({ pasta: "200" }))).toBe(1);
    expect(moved(rows(content({ pasta: "200" })), content(two))).toBe(1);
    expect(moved(rows(content(two)), content({ pasta: "300", farro: "80" }))).toBe(3);
  });

  it("a row already bought counts when there is more to buy, once", () => {
    const written = rows(content({ riso: "200" }), { checked: true });
    expect(moved(written, content({ riso: "200" }))).toBe(0);
    expect(moved(written, content({ riso: "350" }))).toBe(1);
  });
});
