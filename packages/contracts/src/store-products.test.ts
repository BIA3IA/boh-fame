import { expect, it } from "vitest";
import { STORE_PRODUCTS_PAGE, StoreDepartments, StoreProductsQuery } from "./index.ts";

it("the foods of a store: a page has a default and a ceiling, a department is one of the list's", () => {
  expect(StoreProductsQuery.parse({})).toEqual({ limit: STORE_PRODUCTS_PAGE });
  expect(StoreProductsQuery.parse({ q: "  pasta ", limit: "5", department: "dispensa" })).toEqual({ q: "pasta", limit: 5, department: "dispensa" });
  for (const bad of [{ limit: "0" }, { limit: "51" }, { limit: "x" }, { department: "giocattoli" }, { q: "a".repeat(81) }]) {
    expect(StoreProductsQuery.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
  }
});

it("a department with nothing in it is not sent", () => {
  expect(StoreDepartments.safeParse({ departments: [{ department: "altro", count: 0 }], total: 0 }).success).toBe(false);
  expect(StoreDepartments.safeParse({ departments: [], total: 0 }).success).toBe(true);
});
