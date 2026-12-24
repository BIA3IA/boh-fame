import { describe, expect, it } from "vitest";
import { computeQuote, productsFor, type EngineConversion, type EngineInput, type EngineLine, type EngineProduct } from "./engine.ts";
import { input, line, lot, NOW, observation, product, recipe } from "./fixtures.ts";

const run = (lines: EngineLine[], priced: Array<[EngineProduct, number]>, over: Partial<EngineInput> = {}) =>
  computeQuote(input({ products: priced.map(([p]) => p), observations: priced.map(([p, cents]) => observation(p, cents)), recipes: [recipe(lines)], ...over }));
type Result = ReturnType<typeof run>;
const toBuy = (r: Result) => r.purchaseLines.filter((l) => l.metric === "missing_purchase");
const why = (r: Result) => r.costs.fullPurchase.unresolved.map((u) => u.reason);
const conversion = (ingredientId: string | null, from: string, to: "g" | "ml", factor: string): EngineConversion => {
  const unit = (["piece", "ml", "g"] as const).find((u) => u === from) ?? null;
  return { ingredientId, fromUnit: unit, fromUnitText: unit ? null : from, toUnit: to, factor, provenance: "test" };
};
const g = (value: string) => ({ value, unit: "g" as const });
const pieces = (value: string) => ({ value, unit: "piece" as const });

describe("what stands in for a food the shop doesn't have (spesa.md §5.6)", () => {
  const mince = (amount = "750") => line("macinato", "macinato", amount, "g", { substitutes: [{ ingredientId: "hamburger", name: "hamburger", ratio: "1" }] });
  const burgers = product("hamburger", g("400"));

  it("is bought in its place, and the line says so", () => {
    expect(toBuy(run([mince()], [[burgers, 539]]))).toMatchObject([
      { productId: burgers.productId, packages: 2, costCents: 1078, needed: g("750"), substitutes: [{ ingredientId: "hamburger", name: "hamburger" }] },
    ]);
  });

  it("never when the food itself can be bought, however dear", () => {
    const own = product("macinato", g("500"));
    const [bought] = toBuy(run([mince()], [[burgers, 100], [own, 900]]));
    expect(bought!.productId).toBe(own.productId);
    expect(bought).not.toHaveProperty("substitutes");
  });

  it("only what is written for that food: hamburgers are not bought for another one, nor mince for hamburgers", () => {
    expect(why(run([line("tacchino", "tacchino", "200", "g")], [[burgers, 539]]))).toEqual(["no_product"]);
    expect(why(run([line("hamburger", "hamburger", "200", "g")], [[product("macinato", g("500")), 500]]))).toEqual(["no_product"]);
  });

  it("without the food nor a stand-in the reason stays the food's own", () => {
    expect(why(run([mince()], []))).toEqual(["no_product"]);
  });

  it("takes its own weight: 12,5 g of fresh chilli are 1,6 g dried", () => {
    const fresh = line("peperoncino", "fresco", "1.25", "piece", { substitutes: [{ ingredientId: "secco", name: "peperoncino secco", ratio: "0.13" }] });
    const res = run([fresh], [[product("secco", g("20")), 150]], { conversions: [conversion("fresco", "piece", "g", "10")] });
    expect(toBuy(res)).toMatchObject([{ packages: 1, needed: g("1.625") }]);
    // Without the weight of a piece nobody can tell.
    expect(toBuy(run([fresh], [[product("secco", g("20")), 150]]))).toEqual([]);
  });

  it("one box for two foods: each need says it was replaced, and it is paid once", () => {
    const by = [{ ingredientId: "bosco", name: "frutti di bosco", ratio: "1" }];
    const res = run([line("lamponi", "lamponi", "100", "g", { substitutes: by }), line("ribes", "ribes", "50", "g", { substitutes: by })], [[product("bosco", g("150")), 388]]);
    expect(toBuy(res)).toHaveLength(1);
    expect(toBuy(res)[0]).toMatchObject({ packages: 1, costCents: 388 });
    expect(toBuy(res)[0]!.substitutes!.map((x) => x.requirementId).sort()).toEqual([...toBuy(res)[0]!.requirementIds].sort());
  });

  it("what is in the pantry of it does not cover the need: whoever cooks decides that", () => {
    const res = run([mince("400")], [[burgers, 539]], { lots: [lot("hamburger", g("400"))] });
    expect(res.requirements[0]).toMatchObject({ status: "to_buy", missing: "400" });
  });

  it("«Cambia prodotto» offers the stand-ins only when the food is not there", () => {
    const own = product("macinato", g("500"));
    const row = { ingredientId: "macinato", acceptedIngredientIds: ["macinato"], dimension: "mass" as const, amount: g("750"), substitutes: mince().substitutes! };
    const options = (all: EngineProduct[]) => productsFor({ ...input({ products: all, observations: all.map((p) => observation(p, 500)) }), now: NOW }, row).options;
    expect(options([burgers])).toMatchObject([{ productId: burgers.productId, packages: 2, substitutes: [{ name: "hamburger" }] }]);
    expect(options([burgers, own]).map((o) => o.productId)).toEqual([own.productId]);
  });
});

describe("yolks and whites are bought as eggs (alimenti.md §5.4)", () => {
  const egg = (n: string) => line("uovo", "uovo", n, "piece");
  const yolk = (n: string) => line("tuorlo", "tuorlo", n, "piece", { boughtAs: "uovo" });
  const white = (n: string) => line("albume", "albume", n, "piece", { boughtAs: "uovo" });
  const six = product("uovo", pieces("6"));
  const bought = (lines: EngineLine[], over: Partial<EngineInput> = {}) => toBuy(run(lines, [[six, 200]], over));

  it("0,75 yolks are a box of eggs, and the line says what it is", () => {
    expect(bought([yolk("0.75")])).toMatchObject([{ packages: 1, boughtAs: [{ ingredientId: "uovo" }] }]);
    expect(bought([egg("1")])[0]).not.toHaveProperty("boughtAs");
  });

  it("yolks and whites come out of the same eggs, whole eggs do not", () => {
    // Four yolks give the three whites: four eggs, not seven.
    expect(bought([yolk("4"), white("3")])).toMatchObject([{ packages: 1, needed: pieces("4") }]);
    expect(bought([white("5"), yolk("4")])).toMatchObject([{ packages: 1, needed: pieces("5") }]);
    // Three eggs and four yolks: seven.
    expect(bought([egg("3"), yolk("4"), white("4")])).toMatchObject([{ packages: 2, needed: pieces("7") }]);
  });

  it("eggs in the pantry count for the yolks, once", () => {
    const lots = [lot("uovo", pieces("5"))];
    expect(bought([yolk("4")], { lots })).toEqual([]);
    expect(bought([egg("3"), yolk("4")], { lots })).toMatchObject([{ packages: 1, needed: pieces("2") }]);
  });

  it("a carton of yolks is yolks", () => {
    const carton = product("tuorlo", pieces("10"));
    expect(toBuy(run([yolk("4")], [[carton, 150], [six, 200]]))[0]).toMatchObject({ productId: carton.productId });
    expect(toBuy(run([yolk("4")], [[carton, 150]]))[0]).not.toHaveProperty("boughtAs");
  });
});

describe("weights and spoons the need and the shop don't share", () => {
  it("a piece the shop sells by weight, with the weight of a piece", () => {
    const parsley = [[product("alloro", g("15")), 98]] as Array<[EngineProduct, number]>;
    const need = [line("alloro", "alloro", "6.75", "piece")];
    expect(why(run(need, parsley))).toEqual(["unit_not_convertible"]);
    expect(toBuy(run(need, parsley, { conversions: [conversion("alloro", "piece", "g", "0.5")] }))).toMatchObject([{ packages: 1, costCents: 98 }]);
  });

  it("five buns, sold in fours by weight, are two bags", () => {
    expect(toBuy(run([line("panini", "panini", "5", "piece")], [[product("panini", g("300")), 189]], { conversions: [conversion("panini", "piece", "g", "75")] }))).toMatchObject([{ packages: 2, costCents: 378 }]);
  });

  it("grams of milk, sold by the litre, with its density", () => {
    const milk = [[product("latte", { value: "1", unit: "l" }), 150]] as Array<[EngineProduct, number]>;
    expect(why(run([line("latte", "latte", "1587.5", "g")], milk))).toEqual(["unit_not_convertible"]);
    expect(toBuy(run([line("latte", "latte", "1587.5", "g")], milk, { conversions: [conversion("latte", "ml", "g", "1.03")] }))).toMatchObject([{ packages: 2 }]);
  });

  it("a tablespoon is three of the food's own teaspoons", () => {
    const spoon = line("paprika", "paprika", "4.5", null, { unitText: "cucchiaio", baseDimension: "mass" });
    const res = run([spoon, line("paprika", "paprika", "0.53", "g")], [[product("paprika", g("40")), 199]], { conversions: [conversion("paprika", "cucchiaino", "g", "2.5")] });
    expect(res.requirements[0]).toMatchObject({ required: "34.28" });
    expect(toBuy(res)).toMatchObject([{ packages: 1 }]);
  });
});
