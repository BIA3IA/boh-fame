import { describe, expect, it } from "vitest";
import { freeLinesToAdd, restockNotInRecipes, sameNameKey } from "./guided.ts";

describe("lista guidata", () => {
  it("compares names without case and extra spaces", () => {
    expect(sameNameKey("  Carta  Forno ")).toBe("carta forno");
  });

  it("keeps a hand line once, and not when another row has its name", () => {
    expect(freeLinesToAdd(["Latte", "carta forno", "Carta  forno", " ", "tovaglioli"], ["latte"])).toEqual(["carta forno", "tovaglioli"]);
  });

  it("drops the restock of a food a recipe row already buys", () => {
    const restock = [{ content: { ingredientId: "a" } }, { content: { ingredientId: "b" } }, { content: { ingredientId: null } }];
    expect(restockNotInRecipes(restock, ["b", null])).toEqual([{ content: { ingredientId: "a" } }, { content: { ingredientId: null } }]);
  });
});
