import { z } from "zod";
import { Department } from "./lists.ts";
import { ProductWithPrice, SearchText } from "./pricing.ts";

/*
 * The page of a store: only products linked to a food the caller can see (docs/decisions.md,
 * «La pagina di un negozio»). A lamp the shop also sells is not in the counts, nor found by a search.
 */

/** How many products a page brings. */
export const STORE_PRODUCTS_PAGE = 20;

/**
 * GET /sales-contexts/:id/departments. A product is in one department only, so the counts add up to
 * `total`. In the order of the shopping list, never with a zero.
 */
export const StoreDepartments = z.object({
  departments: z.array(z.object({ department: Department, count: z.int().positive() })),
  total: z.int().nonnegative(),
});
export type StoreDepartments = z.infer<typeof StoreDepartments>;

/** GET /sales-contexts/:id/products. Every word of `q` is in the name or brand of the product, or in the names of its food or of the food's family; accents don't count. */
export const StoreProductsQuery = z.object({
  department: Department.optional(),
  q: SearchText.optional(),
  cursor: z.string().max(2000).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(STORE_PRODUCTS_PAGE),
});
export type StoreProductsQuery = z.infer<typeof StoreProductsQuery>;

export const StoreProducts = z.object({
  items: z.array(ProductWithPrice),
  /** All that match, not only this page. */
  total: z.int().nonnegative(),
  nextCursor: z.string().nullable(),
});
export type StoreProducts = z.infer<typeof StoreProducts>;
