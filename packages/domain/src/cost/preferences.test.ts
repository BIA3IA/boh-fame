import { describe, expect, it } from "vitest";
import { computeQuote, productsFor, type ProductPreference } from "./engine.ts";
import { input, line, observation, product, recipe } from "./fixtures.ts";

/** The choices of products remembered (docs/algoritmi/spesa.md A.4, S5). */
const G = "guanciale";
const g = (value: string) => ({ value, unit: "g" as const });
const x150 = product(G, g("150"), { productId: "x150", brand: "Marca X" });
const x250 = product(G, g("250"), { productId: "x250", brand: " MARCA  x" });
const plain = product(G, g("150"), { productId: "plain", brand: "Altra" });
const PRICES = { x150: 340, x250: 500, plain: 300 };

const shelf = (...products: (typeof x150)[]) => ({ products, observations: products.map((p) => observation(p, PRICES[p.productId as keyof typeof PRICES])) });
const need = (amount: string) => recipe([line("guanciale", G, amount, "g", { lineId: "l" })]);
const bought = (store: ReturnType<typeof shelf>, preference?: ProductPreference, extra: Parameters<typeof input>[0] = {}) => {
  const res = computeQuote(input({ ...store, recipes: [need("150")], ...(preference ? { preferences: { [G]: preference } } : {}), ...extra }));
  const [l] = res.purchaseLines.filter((p) => p.metric === "missing_purchase");
  return { productId: l?.productId, choice: l?.choice };
};
const chosen = { productId: "x150", brand: "Marca X" };

describe("a remembered product (S5)", () => {
  it("is bought even when it costs more, saying how much", () => {
    expect(bought(shelf(x150, x250, plain), chosen)).toEqual({ productId: "x150", choice: { outcome: "product", extraCents: 40 } });
  });

  it("not sold here: the same brand, however it is written", () => {
    expect(bought(shelf(x250, plain), chosen)).toEqual({ productId: "x250", choice: { outcome: "brand", extraCents: 200 } });
    expect(bought(shelf(x250, plain), { productId: null, brand: "marca x" }).productId).toBe("x250");
  });

  it("without the brand either: the cheapest, and the row says why", () => {
    expect(bought(shelf(plain), chosen)).toEqual({ productId: "plain", choice: { outcome: "brand_missing", extraCents: 0 } });
    expect(bought(shelf(plain), { productId: "x150", brand: null })).toEqual({ productId: "plain", choice: { outcome: "product_missing", extraCents: 0 } });
  });

  it("sold out or without a price it does not count", () => {
    const gone = shelf(x150, plain);
    gone.observations[0] = { ...gone.observations[0]!, availability: "unavailable" };
    expect(bought(gone, chosen)).toEqual({ productId: "plain", choice: { outcome: "brand_missing", extraCents: 0 } });
    expect(bought({ products: [x150, plain], observations: [observation(plain, 300)] }, chosen).choice?.outcome).toBe("brand_missing");
  });

  it("no difference is said between a sure price and an indicative one", () => {
    const store = shelf(x150, plain);
    store.observations[0] = { ...store.observations[0]!, indicative: true };
    expect(bought(store, chosen)).toEqual({ productId: "x150", choice: { outcome: "product", extraCents: null } });
  });

  it("nothing remembered, or another product asked for this once: no word about it", () => {
    expect(bought(shelf(x150, plain))).toEqual({ productId: "plain", choice: undefined });
    expect(bought(shelf(x150, plain), chosen, { productOverrides: { [`ing:${G}:mass`]: "plain" } })).toEqual({ productId: "plain", choice: undefined });
  });

  it("another product asked for this once but not sold here: the remembered one still counts", () => {
    expect(bought(shelf(x150, plain), chosen, { productOverrides: { [`ing:${G}:mass`]: "elsewhere" } }).productId).toBe("x150");
  });
});

describe("«Cambia prodotto»: what a row could be", () => {
  const row = (amount: string | null) => ({ ingredientId: G, acceptedIngredientIds: [G], dimension: "mass" as const, amount: amount === null ? null : g(amount) });

  it("whole packages for the need, the cheapest first, with the price per kilo", () => {
    const { options, picked } = productsFor(input(shelf(x150, x250, plain)), row("200"));
    expect(options.map((o) => [o.productId, o.packages, o.costCents, o.leftover, o.unitPrice])).toEqual([
      ["x250", 1, 500, g("50"), { cents: 2000, per: "kg" }],
      ["plain", 2, 600, g("100"), { cents: 2000, per: "kg" }],
      ["x150", 2, 680, g("100"), { cents: 2267, per: "kg" }],
    ]);
    expect(picked).toEqual({ productId: "x250", choice: null });
  });

  it("«una confezione basta»: one package each, and nobody knows what is left", () => {
    const { options } = productsFor(input(shelf(x150, plain)), row(null));
    expect(options.map((o) => [o.productId, o.packages, o.leftover])).toEqual([["plain", 1, null], ["x150", 1, null]]);
  });

  it("picks what a whole computation would", () => {
    for (const preference of [chosen, { productId: null, brand: "Marca X" }, { productId: "gone", brand: "Nessuna" }]) {
      for (const store of [shelf(x150, x250, plain), shelf(x250, plain), shelf(plain)]) {
        const { picked } = productsFor(input({ ...store, preferences: { [G]: preference } }), row("150"));
        expect(picked).toEqual(bought(store, preference));
      }
    }
  });

  it("leaves out what is sold out or has no price", () => {
    const store = shelf(x150, plain);
    store.observations[0] = { ...store.observations[0]!, availability: "unavailable" };
    expect(productsFor(input({ ...store, products: [...store.products, x250] }), row("150")).options.map((o) => o.productId)).toEqual(["plain"]);
    expect(productsFor(input({}), row("150"))).toEqual({ options: [], picked: null });
  });
});
