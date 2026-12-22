import type { ProposedItem, Quantity } from "@boh/contracts";
import { describe, expect, it } from "vitest";
import { pantryFoodsOf, purchasePackaging, purchaseProposal, topUpProposal } from "./purchases.ts";

const item = (over: Partial<ProposedItem> = {}): ProposedItem => ({
  key: "pasta",
  requirementIds: ["r1"],
  ingredientId: "00000000-0000-4000-8000-000000000001",
  name: "spaghetti",
  department: "dispensa",
  required: { value: "600", unit: "g" },
  missing: { value: "300", unit: "g" },
  hasUnknownPart: false,
  product: null,
  uncertainty: null,
  recipes: [],
  ...over,
});

const withPacks = (packages: number, purchased: Quantity) =>
  item({
    product: {
      productId: "00000000-0000-4000-8000-000000000002",
      name: "Spaghetti n.5",
      brand: null,
      packageLabel: "500 g",
      packages,
      purchased,
      leftover: { value: "200", unit: "g" },
      costCents: 89,
      estimatedCostCents: 89,
      observedAt: "2026-12-20T10:00:00.000Z",
      sourceType: "manual",
      fresh: true,
    },
  });

describe("purchaseProposal (frigo.md §4.1, spesa.md §5.5)", () => {
  it("proposes the whole packages bought, not only what the recipes needed", () => {
    expect(purchaseProposal(withPacks(1, { value: "500", unit: "g" }))).toEqual({
      quantity: { value: "500", unit: "g" },
      packages: 1,
      packageQuantity: { value: "500", unit: "g" },
      needed: { value: "300", unit: "g" },
    });
    expect(purchaseProposal(withPacks(3, { value: "1.5", unit: "l" })).packageQuantity).toEqual({ value: "500", unit: "ml" });
  });

  it("without a product, what was missing; without that either, unknown: never zero", () => {
    expect(purchaseProposal(item())).toEqual({ quantity: { value: "300", unit: "g" }, packages: null, packageQuantity: null, needed: { value: "300", unit: "g" } });
    expect(purchaseProposal(item({ missing: null })).quantity).toBeNull();
    expect(purchaseProposal(null).quantity).toBeNull();
  });
});

describe("purchasePackaging", () => {
  const two = withPacks(2, { value: "1000", unit: "g" });

  it("counts the packages of the list's product in what was really bought, in any unit", () => {
    expect(purchasePackaging(two, { value: "1", unit: "kg" })).toEqual({ packages: 2, packageQuantity: { value: "500", unit: "g" } });
    expect(purchasePackaging(two, { value: "1500", unit: "g" })).toEqual({ packages: 3, packageQuantity: { value: "500", unit: "g" } });
  });

  it("not a whole number of packages, an unknown amount, another dimension or no product: no count", () => {
    expect(purchasePackaging(two, { value: "750", unit: "g" })).toEqual({ packages: null, packageQuantity: { value: "500", unit: "g" } });
    expect(purchasePackaging(two, null)).toEqual({ packages: null, packageQuantity: { value: "500", unit: "g" } });
    expect(purchasePackaging(two, { value: "3", unit: "piece" })).toEqual({ packages: null, packageQuantity: null });
    expect(purchasePackaging(item(), { value: "500", unit: "g" })).toEqual({ packages: null, packageQuantity: null });
  });

  it("a package that does not divide evenly still counts whole packages", () => {
    const three = withPacks(3, { value: "1000", unit: "g" });
    expect(purchasePackaging(three, { value: "1", unit: "kg" }).packages).toBe(3);
    expect(purchasePackaging(three, { value: "2000", unit: "g" }).packages).toBe(6);
  });
});

describe("topUpProposal: a bought row that needs more («da integrare»)", () => {
  const more: Quantity = { value: "200", unit: "g" };
  it("is the top-up alone when the rest is already in a pantry, else both", () => {
    expect(topUpProposal(withPacks(1, { value: "500", unit: "g" }), more, true)).toEqual(more);
    expect(topUpProposal(withPacks(1, { value: "0.5", unit: "kg" }), more, false)).toEqual({ value: "700", unit: "g" });
  });
  it("is unknown when what was bought before is, or does not add up", () => {
    expect(topUpProposal(item({ missing: null }), more, false)).toBeNull();
    expect(topUpProposal(item({ missing: { value: "2", unit: "piece" } }), more, false)).toBeNull();
  });
});

describe("a row bought for several ingredients (spesa.md §5.5)", () => {
  const food = (ingredientId: string, name: string) => ({ ingredientId, name });
  const [egg, yolk, white] = [food("e", "uovo"), food("y", "tuorlo"), food("w", "albume")];
  const boughtAs = new Map([["y", "e"], ["w", "e"]]);
  const names = (foods: Parameters<typeof pantryFoodsOf>[0], as = boughtAs) => pantryFoodsOf(foods, as).map((x) => x.name);

  it("proposes the one another is bought as, whatever the order; the others by name", () => {
    expect(names([yolk!, white!, egg!])).toEqual(["uovo", "albume", "tuorlo"]);
    expect(names([egg!, yolk!])).toEqual(["uovo", "tuorlo"]);
  });

  it("not known, or not one of the row's: the first by name, always the same", () => {
    expect(names([yolk!, egg!], new Map())).toEqual(["tuorlo", "uovo"]);
    // Bought as eggs, but no recipe of this row asks for eggs.
    expect(names([yolk!, white!])).toEqual(["albume", "tuorlo"]);
    for (const foods of [[food("2", "pane"), food("1", "pane")], [food("1", "pane"), food("2", "pane")]]) expect(pantryFoodsOf(foods, new Map())[0]!.ingredientId).toBe("1");
    expect(names([])).toEqual([]);
  });
});
