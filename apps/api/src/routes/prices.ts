import { ManualContextCreate, ManualPriceCreate, ProductQuery, type ManualPriceResult, type SalesContext } from "@boh/contracts";
import { schema as s, type Tx } from "@boh/db";
import { zonedDate, zonedStartOfDay } from "@boh/domain";
import { and, asc, eq, ilike, inArray, or, sql, type SQL } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { AppError, notFound } from "../http/errors.ts";
import type { AppEnv } from "../http/env.ts";
import { jsonBody, uuidParam } from "../http/validate.ts";
import {
  contextCoverage,
  contextVisible,
  loadContextForSession,
  loadContexts,
  loadVisibleContext,
  matchVisible,
  productVisible,
  toSalesContext,
  withPrices,
} from "../pricing/visibility.ts";
import { withIdempotency } from "../security/idempotency.ts";
import { accountIdOf, requireAccount } from "../security/session.ts";

const SalesContextQuery = z.object({ q: z.string().trim().max(80).optional() });
const MAX_PRIVATE_STORES = 50;

const escapeLike = (q: string) => `%${q.replace(/[%_\\]/g, (m) => `\\${m}`)}%`;

async function manualProviderId(tx: Tx): Promise<string> {
  const [row] = await tx.select({ id: s.priceProviders.id }).from(s.priceProviders).where(eq(s.priceProviders.key, "manual"));
  if (!row) throw new Error("Registro fonti mancante: esegui il seed");
  return row.id;
}

/** A private store and its context, created together (spec §20.5). */
async function createManualContext(tx: Tx, principalId: string, input: z.output<typeof ManualContextCreate>): Promise<string> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`stores:${principalId}`}))`);
  const [{ n } = { n: 0 }] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(s.stores)
    .where(eq(s.stores.ownerPrincipalId, principalId));
  if (n >= MAX_PRIVATE_STORES) {
    throw new AppError(409, "LIMIT_REACHED", `Hai già ${MAX_PRIVATE_STORES} negozi personali. Eliminane qualcuno per aggiungerne altri.`);
  }
  const [store] = await tx
    .insert(s.stores)
    .values({ name: input.storeName, city: input.city, postalCode: input.postalCode, ownerPrincipalId: principalId })
    .returning({ id: s.stores.id });
  const [ctx] = await tx
    .insert(s.salesContexts)
    .values({
      providerId: await manualProviderId(tx),
      storeId: store!.id,
      channel: input.channel,
      fulfillment: input.fulfillment,
      scope: "private",
      ownerPrincipalId: principalId,
      dataMode: "manual",
    })
    .returning({ id: s.salesContexts.id });
  return ctx!.id;
}

export const priceRoutes = new Hono<AppEnv>()
  /**
   * Supported sales contexts with their price coverage. Demo contexts exist
   * only when DEMO_MODE is on (AC-53); private ones only for their owner.
   */
  .get("/sales-contexts", async (c) => {
    const { db, config } = c.get("deps");
    const parsed = SalesContextQuery.safeParse(c.req.query());
    if (!parsed.success) throw new AppError(422, "VALIDATION_FAILED", "Parametri non validi.");
    const { q } = parsed.data;
    // Public stores for everybody; private ones only for their owner's account.
    const principalId = accountIdOf(c);
    const filters: SQL[] = [contextVisible(config, principalId)];
    if (q) {
      const like = escapeLike(q);
      filters.push(or(ilike(s.stores.name, like), ilike(s.stores.city, like), ilike(s.stores.postalCode, like), ilike(s.salesContexts.area, like))!);
    }
    const rows = await loadContexts(db, and(...filters)!);
    const coverage = await contextCoverage(db, rows.map((r) => r.ctx.id), principalId);
    c.header("Cache-Control", principalId ? "private, no-store" : "no-cache");
    return c.json({ items: rows.map((r): SalesContext => toSalesContext(r, coverage.get(r.ctx.id))) });
  })
  .get("/sales-contexts/:id", async (c) => {
    const { db, config } = c.get("deps");
    const id = uuidParam(c, "id");
    const principalId = accountIdOf(c);
    const row = await loadContextForSession(db, config, id, c.get("session"));
    if (!row) throw notFound();
    const coverage = await contextCoverage(db, [id], principalId);
    c.header("Cache-Control", "private, no-store");
    return c.json(toSalesContext(row, coverage.get(id)));
  })
  .post("/sales-contexts/manual", async (c) => {
    const session = requireAccount(c);
    const body = await jsonBody(c, ManualContextCreate);
    const { db, config } = c.get("deps");
    const result = await withIdempotency(c, session.principalId, "sales-contexts.manual", body, async () => {
      const id = await db.transaction((tx) => createManualContext(tx, session.principalId, body));
      const row = (await loadVisibleContext(db, config, id, session.principalId))!;
      return { status: 201, body: toSalesContext(row, { pricedProducts: 0, lastObservedAt: null }) };
    });
    return c.json(result.body, result.status);
  })
  /** Products for one context, filtered by ingredient or name, with the latest visible price. */
  .get("/products", async (c) => {
    const parsed = ProductQuery.safeParse(c.req.query());
    if (!parsed.success) throw new AppError(422, "VALIDATION_FAILED", "Parametri non validi.");
    const { contextId, ingredientId, q } = parsed.data;
    const { db, config } = c.get("deps");
    const principalId = accountIdOf(c);
    const ctx = await loadContextForSession(db, config, contextId, c.get("session"));
    if (!ctx) throw notFound();
    const filters: SQL[] = [productVisible(principalId, ctx.ctx.dataMode === "demo")];
    if (ingredientId) {
      filters.push(sql`exists (select 1 from ${s.productMatches} where ${and(
        eq(s.productMatches.productId, s.products.id),
        eq(s.productMatches.ingredientId, ingredientId),
        eq(s.productMatches.status, "approved"),
        matchVisible(principalId),
      )})`);
    }
    if (q) filters.push(or(ilike(s.products.name, escapeLike(q)), ilike(s.products.brand, escapeLike(q)))!);
    if (!ingredientId && !q) {
      // Without a filter: only products that have a price here, so the list stays meaningful.
      filters.push(sql`exists (select 1 from ${s.priceObservations} po where po.product_id = ${s.products.id} and po.context_id = ${contextId}
        and (po.owner_principal_id is null or po.owner_principal_id = ${principalId}))`);
    }
    const products = await db
      .select()
      .from(s.products)
      .where(and(...filters))
      .orderBy(asc(s.products.name), asc(s.products.usableQuantity), asc(s.products.id))
      .limit(100);
    c.header("Cache-Control", "private, no-store");
    return c.json({ items: await withPrices(db, products, contextId, principalId) });
  })
  /**
   * Manual price (FR-16): private product, mapping and context created with the
   * observation in one transaction (AC-27). Never visible to anyone else.
   */
  .post("/price-observations/manual", async (c) => {
    const session = requireAccount(c);
    const body = await jsonBody(c, ManualPriceCreate);
    const { db, config } = c.get("deps");
    const now = c.get("deps").now?.() ?? new Date();
    if (body.observedOn > zonedDate(now)) {
      throw new AppError(422, "VALIDATION_FAILED", "La data del prezzo non può essere nel futuro.", { fieldErrors: { observedOn: ["Data futura"] } });
    }
    const result = await withIdempotency(c, session.principalId, "price-observations.manual", body, async () => {
      const ids = await db.transaction(async (tx) => {
        let contextId: string;
        if (body.contextId) {
          const ctx = await loadVisibleContext(tx, config, body.contextId, session.principalId);
          if (!ctx) throw notFound();
          contextId = ctx.ctx.id;
        } else {
          contextId = await createManualContext(tx, session.principalId, ManualContextCreate.parse(body.newContext));
        }
        const providerId = await manualProviderId(tx);

        let product: typeof s.products.$inferSelect;
        if (body.productId) {
          const ctx = (await loadVisibleContext(tx, config, contextId, session.principalId))!;
          const [p] = await tx
            .select()
            .from(s.products)
            .where(and(eq(s.products.id, body.productId), productVisible(session.principalId, ctx.ctx.dataMode === "demo")));
          if (!p) throw notFound();
          product = p;
        } else {
          const np = body.newProduct!;
          const [ing] = await tx.select({ id: s.ingredients.id }).from(s.ingredients).where(eq(s.ingredients.id, np.ingredientId));
          if (!ing) throw new AppError(422, "VALIDATION_FAILED", "Ingrediente sconosciuto.", { fieldErrors: { "newProduct.ingredientId": ["Sconosciuto"] } });
          const usable = np.usableQuantity ?? np.packageQuantity;
          const label = np.usableQuantity
            ? `${np.packageQuantity.value} ${np.packageQuantity.unit === "piece" ? "pz" : np.packageQuantity.unit} (${usable.value} ${usable.unit === "piece" ? "pz" : usable.unit} utilizzabili)`
            : `${np.multipackCount ? `${np.multipackCount} × ` : ""}${np.packageQuantity.value} ${np.packageQuantity.unit === "piece" ? "pz" : np.packageQuantity.unit}`;
          const [p] = await tx
            .insert(s.products)
            .values({
              providerId,
              name: np.name,
              brand: np.brand,
              packageLabel: np.variableWeight ? `circa ${label}` : label,
              netQuantity: np.packageQuantity.value,
              netUnit: np.packageQuantity.unit,
              drainedQuantity: np.usableQuantity?.value ?? null,
              drainedUnit: np.usableQuantity?.unit ?? null,
              usableQuantity: usable.value,
              usableUnit: usable.unit,
              multipackCount: np.multipackCount,
              variableWeight: np.variableWeight,
              scope: "private",
              ownerPrincipalId: session.principalId,
            })
            .returning();
          product = p!;
          await tx.insert(s.productMatches).values({
            productId: product.id,
            ingredientId: np.ingredientId,
            status: "approved",
            scope: "private",
            ownerPrincipalId: session.principalId,
          });
        }

        await tx.insert(s.priceObservations).values({
          productId: product.id,
          contextId,
          priceCents: body.priceCents,
          usableQuantity: product.usableQuantity,
          usableUnit: product.usableUnit,
          // Only the date is known: age it from the start of that day (spec §11.7).
          observedAt: zonedStartOfDay(body.observedOn),
          observedAtPrecision: "date",
          fetchedAt: now,
          sourceType: "manual",
          providerId,
          availability: body.availability,
          ownerPrincipalId: session.principalId,
        });
        return { contextId, productId: product.id };
      });
      const ctx = (await loadVisibleContext(db, config, ids.contextId, session.principalId))!;
      const coverage = await contextCoverage(db, [ids.contextId], session.principalId);
      const [p] = await db.select().from(s.products).where(eq(s.products.id, ids.productId));
      const [withPrice] = await withPrices(db, [p!], ids.contextId, session.principalId);
      const out: ManualPriceResult = { context: toSalesContext(ctx, coverage.get(ids.contextId)), product: withPrice! };
      return { status: 201, body: out };
    });
    return c.json(result.body, result.status);
  })
  /** Common basics for the pantry quick-add (spec §10.3). Selections start off in the UI. */
  .get("/ingredients/basics", async (c) => {
    const keys = ["sale-fino", "pepe-nero", "olio-evo", "aceto-vino", "farina-00", "zucchero", "burro", "uovo", "latte-intero", "aglio", "cipolla", "parmigiano"];
    const rows = await c
      .get("deps")
      .db.select({ id: s.ingredients.id, name: s.ingredients.canonicalName, key: s.ingredients.key })
      .from(s.ingredients)
      .where(inArray(s.ingredients.key, keys));
    rows.sort((a, b) => keys.indexOf(a.key) - keys.indexOf(b.key));
    c.header("Cache-Control", "public, max-age=300");
    return c.json({ items: rows.map(({ id, name }) => ({ id, name })) });
  });
