import { type StoreProducts, StoreProductsQuery, type StoreSuggestions, StoreSuggestionsQuery } from "@boh/contracts";
import { type Context, Hono } from "hono";
import { AppError, notFound } from "../http/errors.ts";
import type { AppEnv } from "../http/env.ts";
import { uuidParam } from "../http/validate.ts";
import { type ProductCursor, storeDepartments, storeProducts, storeSuggestions, type StoreView } from "../pricing/store-products.ts";
import { loadContextForSession, withPrices } from "../pricing/visibility.ts";
import { accountIdOf } from "../security/session.ts";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const encodeCursor = (c: ProductCursor) => Buffer.from(JSON.stringify(c)).toString("base64url");

/** Null = not one of ours. Its values reach typed comparisons: a wrong one would be a database error. */
function decodeCursor(cursor: string): ProductCursor | null {
  try {
    const v = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as unknown;
    if (!Array.isArray(v) || v.length !== 3 || !v.every((x) => typeof x === "string")) return null;
    const [name, quantity, id] = v as ProductCursor;
    return !name.includes("\0") && /^\d{1,14}(\.\d{1,6})?$/.test(quantity) && UUID_RE.test(id) ? [name, quantity, id] : null;
  } catch {
    return null;
  }
}

/** The store of the address, if the caller can see it: any other is a 404. */
async function storeView(c: Context<AppEnv>): Promise<StoreView> {
  const { db, config } = c.get("deps");
  const row = await loadContextForSession(db, config, uuidParam(c, "id"), c.get("session"));
  if (!row) throw notFound();
  return { contextId: row.ctx.id, demo: row.ctx.dataMode === "demo", principalId: accountIdOf(c), now: c.get("deps").now?.() };
}

/** The page of a store, department by department (docs/decisions.md, «La pagina di un negozio»). */
export const storeProductRoutes = new Hono<AppEnv>()
  .get("/sales-contexts/:id/departments", async (c) => {
    const view = await storeView(c);
    c.header("Cache-Control", "private, no-store");
    return c.json(await storeDepartments(c.get("deps").db, view));
  })
  .get("/sales-contexts/:id/products", async (c) => {
    const view = await storeView(c);
    const parsed = StoreProductsQuery.safeParse(c.req.query());
    if (!parsed.success) throw new AppError(422, "VALIDATION_FAILED", "Parametri non validi.");
    const { department, q, cursor, limit } = parsed.data;
    const after = cursor ? decodeCursor(cursor) : null;
    if (cursor && !after) throw new AppError(422, "VALIDATION_FAILED", "Cursore non valido.");
    const { db } = c.get("deps");
    const { rows, total, next } = await storeProducts(db, view, { department, q, after, limit });
    const items = await withPrices(db, rows, view.contextId, view.principalId, view.now);
    c.header("Cache-Control", "private, no-store");
    return c.json({ items, total, nextCursor: next && encodeCursor(next) } satisfies StoreProducts);
  })
  /** What to propose while one writes in «Aggiungi a mano» (docs/decisions.md, «La lista: ricette, opzioni e aggiunte»). */
  .get("/sales-contexts/:id/suggestions", async (c) => {
    const view = await storeView(c);
    const parsed = StoreSuggestionsQuery.safeParse(c.req.query());
    if (!parsed.success) throw new AppError(422, "VALIDATION_FAILED", "Parametri non validi.");
    const { db } = c.get("deps");
    const found = await storeSuggestions(db, view, parsed.data.q);
    const departments = new Map(found.map((r) => [r.product.id, r.department]));
    const items = await withPrices(db, found.map((r) => r.product), view.contextId, view.principalId, view.now);
    c.header("Cache-Control", "private, no-store");
    return c.json({ items: items.map((i) => ({ ...i, department: departments.get(i.id)! })) } satisfies StoreSuggestions);
  });
