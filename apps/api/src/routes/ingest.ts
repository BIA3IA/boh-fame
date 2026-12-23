import { createHash, timingSafeEqual } from "node:crypto";
import {
  IngestProductsBody,
  IngestStoresBody,
  type IngestIngredientList,
  type IngestProductsResult,
  type IngestStoreList,
  type IngestStoresResult,
  type IngestStoreView,
} from "@boh/contracts";
import {
  holdVocabulary,
  ingredientUsableBy,
  linkByName,
  loadProductLinks,
  loadProductMatcher,
  loadPublicIngredientsByKey,
  type ProductLink,
  schema as s,
  type Database,
  type Tx,
  writeProductLink,
} from "@boh/db";
import { type ProductMatch, zonedDate, zonedStartOfDay } from "@boh/domain";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { Hono, type MiddlewareHandler } from "hono";
import { AppError, notFound } from "../http/errors.ts";
import type { AppEnv } from "../http/env.ts";
import { jsonBody } from "../http/validate.ts";
import type { Logger } from "../log.ts";
import { packageLabel } from "../pricing/package-label.ts";
import { upsertPlace } from "../providers/refresh.ts";

/**
 * Hidden bulk load of stores and prices (docs/decisions.md, «Caricamento di negozi e
 * prezzi»). Not part of the site and not behind the session: a script calls it with
 * `Authorization: Bearer <INGEST_TOKEN>`. Without the variable, or with a wrong token,
 * every path answers 404 as if it did not exist.
 *
 * Everything is written under the `ingest` price source. Its status in the database
 * decides whether the site reads it: "enabled" since 22/12/2026 (docs/sources.md#ingest);
 * "evaluating" stores without showing (docs/algoritmi/spesa.md §10).
 */

export const INGEST_PROVIDER_KEY = "ingest";

const digest = (v: string) => createHash("sha256").update(v).digest();

/** Constant-time check of the bearer token (hashes first, so lengths never leak). */
export function ingestTokenMatches(expected: string | undefined, header: string | undefined): boolean {
  if (!expected) return false;
  const match = /^Bearer ([^\s]+)$/.exec(header ?? "");
  if (!match) return false;
  return timingSafeEqual(digest(match[1]!), digest(expected));
}

const requireIngestToken: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!ingestTokenMatches(c.get("deps").config.INGEST_TOKEN, c.req.header("authorization"))) {
    throw new AppError(404, "NOT_FOUND", "Questa risorsa non esiste.");
  }
  c.header("Cache-Control", "no-store");
  await next();
};

async function ingestProvider(db: Database | Tx) {
  const [row] = await db.select({ id: s.priceProviders.id, status: s.priceProviders.status }).from(s.priceProviders).where(eq(s.priceProviders.key, INGEST_PROVIDER_KEY));
  if (!row) throw new Error("Registro fonti mancante: esegui il seed");
  return row;
}

const iso = (v: Date | string | null): string | null => (v === null ? null : new Date(v).toISOString());

/** The source's stores with their price counts; only the given contexts when `contextIds` is set. */
async function storeViews(db: Database, providerId: string, contextIds?: string[]): Promise<IngestStoreView[]> {
  const rows = await db
    .select({
      contextId: s.salesContexts.id,
      externalId: s.salesContexts.externalId,
      channel: s.salesContexts.channel,
      name: s.stores.name,
      city: s.stores.city,
      postalCode: s.stores.postalCode,
      brand: s.retailers.name,
    })
    .from(s.salesContexts)
    .innerJoin(s.stores, eq(s.stores.id, s.salesContexts.storeId))
    .leftJoin(s.retailers, eq(s.retailers.id, s.stores.retailerId))
    .where(and(eq(s.salesContexts.providerId, providerId), contextIds ? inArray(s.salesContexts.id, contextIds) : undefined))
    .orderBy(asc(s.stores.name), asc(s.salesContexts.externalId));
  if (rows.length === 0) return [];
  const counts = await db
    .select({
      contextId: s.priceObservations.contextId,
      pricedProducts: sql<number>`count(distinct ${s.priceObservations.productId})::int`,
      prices: sql<number>`count(*)::int`,
      lastObservedAt: sql<Date | string | null>`max(${s.priceObservations.observedAt})`,
    })
    .from(s.priceObservations)
    .where(and(eq(s.priceObservations.providerId, providerId), inArray(s.priceObservations.contextId, rows.map((r) => r.contextId))))
    .groupBy(s.priceObservations.contextId);
  const byContext = new Map(counts.map((r) => [r.contextId, r]));
  return rows.map((r) => {
    const c = byContext.get(r.contextId);
    return {
      externalId: r.externalId!,
      contextId: r.contextId,
      name: r.name,
      brand: r.brand,
      city: r.city,
      postalCode: r.postalCode,
      channel: r.channel,
      pricedProducts: c?.pricedProducts ?? 0,
      prices: c?.prices ?? 0,
      lastObservedAt: iso(c?.lastObservedAt ?? null),
    };
  });
}

/** Up to five minutes ahead is clock skew between the caller and us, not a future price. */
const CLOCK_SKEW_MS = 5 * 60_000;

export function ingestRoutes(log: Logger) {
  return (
    new Hono<AppEnv>()
      .use("*", requireIngestToken)
      /** The stores loaded so far, with how many prices each has. */
      .get("/stores", async (c) => {
        const { db } = c.get("deps");
        const provider = await ingestProvider(db);
        const out: IngestStoreList = { sourceStatus: provider.status, items: await storeViews(db, provider.id) };
        return c.json(out);
      })
      /** Adds stores, or updates them when their `externalId` is already known. */
      .post("/stores", async (c) => {
        const body = await jsonBody(c, IngestStoresBody);
        const { db } = c.get("deps");
        const provider = await ingestProvider(db);
        const known = await db
          .select({ externalId: s.salesContexts.externalId })
          .from(s.salesContexts)
          .where(and(eq(s.salesContexts.providerId, provider.id), inArray(s.salesContexts.externalId, body.stores.map((st) => st.externalId))));
        const knownIds = new Set(known.map((k) => k.externalId));
        const contextIds: string[] = [];
        for (const st of body.stores) {
          const contextId = await upsertPlace(db, provider.id, st.city ?? st.name, {
            externalId: st.externalId,
            channel: st.channel,
            name: st.name,
            brand: st.brand,
            city: st.city,
            postalCode: st.postalCode,
            countryCode: "IT",
            priceCount: 0,
          });
          contextIds.push(contextId);
        }
        const updated = body.stores.filter((st) => knownIds.has(st.externalId)).length;
        const out: IngestStoresResult = { created: body.stores.length - updated, updated, items: await storeViews(db, provider.id, contextIds) };
        log.info("ingest_stores", { requestId: c.get("requestId"), created: out.created, updated });
        return c.json(out);
      })
      /**
       * Catalogue ingredients, for the `ingredientKey` of each product: the public approved ones,
       * never a private, pending or merged one (alimenti.md §3.4, §3.6).
       */
      .get("/ingredients", async (c) => {
        const rows = await c
          .get("deps")
          .db.select({ key: s.ingredients.key, name: s.ingredients.canonicalName, dimension: s.ingredients.baseDimension })
          .from(s.ingredients)
          .where(ingredientUsableBy(null))
          .orderBy(asc(s.ingredients.key));
        const out: IngestIngredientList = { items: rows };
        return c.json(out);
      })
      /**
       * Products with their price at a store. A product is upserted on its `externalId`;
       * a price is appended once (its `priceId`, or store + product + time + price),
       * so sending the same batch twice stores nothing new. One transaction per request.
       *
       * The ingredient is the caller's when a known key comes with the product; without a key it is
       * the one its name surely says, unless the caller or a person chose before
       * (docs/algoritmi/prodotti.md §3).
       */
      .post("/products", async (c) => {
        const body = await jsonBody(c, IngestProductsBody);
        const { db } = c.get("deps");
        const now = c.get("deps").now?.() ?? new Date();
        const today = zonedDate(now);

        const out = await db.transaction(async (tx) => {
          await holdVocabulary(tx);
          const provider = await ingestProvider(tx);
          const storeIds = [...new Set(body.products.map((p) => p.storeExternalId))];
          const contexts = await tx
            .select({ id: s.salesContexts.id, externalId: s.salesContexts.externalId })
            .from(s.salesContexts)
            .where(and(eq(s.salesContexts.providerId, provider.id), inArray(s.salesContexts.externalId, storeIds)));
          const contextOf = new Map(contexts.map((r) => [r.externalId!, r.id]));
          const keys = [...new Set(body.products.flatMap((p) => (p.ingredientKey ? [p.ingredientKey] : [])))];
          // A merged key is matched to the ingredient it went into; a private or pending one is
          // unknown here (alimenti.md §3.4, §3.6).
          const ingredientOf = new Map([...(await loadPublicIngredientsByKey(tx, keys))].map(([key, i]) => [key, i.id]));

          const result: IngestProductsResult = {
            received: body.products.length,
            products: { created: 0, updated: 0 },
            prices: { inserted: 0, alreadyKnown: 0 },
            skipped: [],
            autoMatched: [],
            unmatched: [],
          };
          const matcher = await loadProductMatcher(tx);
          // Read once per product, after the upsert has locked its row, and kept up to date below.
          const linkOf = new Map<string, ProductLink>();
          const seenProducts = new Map<string, string>();
          // Each upsert locks its row until the end: always in the same order, whatever the caller's,
          // or two loads of the same products would wait for each other. The sort is stable.
          const inLockOrder = [...body.products.entries()].sort(([, a], [, b]) => (a.externalId < b.externalId ? -1 : a.externalId > b.externalId ? 1 : 0));
          const productIndex: { index: number; externalId: string; productId: string; ingredientKey: string | null; match: ProductMatch }[] = [];

          for (const [index, p] of inLockOrder) {
            const contextId = contextOf.get(p.storeExternalId);
            if (!contextId) {
              result.skipped.push({ index, externalId: p.externalId, reason: "unknown_store" });
              continue;
            }
            const isDay = p.observedAt.length === 10;
            const observedAt = isDay ? zonedStartOfDay(p.observedAt) : new Date(p.observedAt);
            if (isDay ? p.observedAt > today : observedAt.getTime() > now.getTime() + CLOCK_SKEW_MS) {
              result.skipped.push({ index, externalId: p.externalId, reason: "future_date" });
              continue;
            }

            const usable = p.usableQuantity ?? p.packageQuantity;
            const values = {
              gtin: p.gtin,
              name: p.name,
              // Like every optional field, what this load doesn't say is forgotten: no earlier brand stays.
              brand: p.brand ?? null,
              noBrand: p.brand === null,
              packageLabel: packageLabel(p),
              netQuantity: p.packageQuantity.value,
              netUnit: p.packageQuantity.unit,
              drainedQuantity: p.usableQuantity?.value ?? null,
              drainedUnit: p.usableQuantity?.unit ?? null,
              usableQuantity: usable.value,
              usableUnit: usable.unit,
              multipackCount: p.multipackCount,
              variableWeight: p.variableWeight,
              // Beside the match mark, which stays: a product that exists already keeps the rest.
              attributes: sql`${s.products.attributes} || ${JSON.stringify({ category: p.category })}::jsonb`,
            };
            const [product] = await tx
              .insert(s.products)
              .values({ ...values, attributes: { category: p.category }, providerId: provider.id, externalId: p.externalId, scope: "public", ownerPrincipalId: null })
              .onConflictDoUpdate({
                target: [s.products.providerId, s.products.externalId],
                targetWhere: sql`${s.products.externalId} is not null`,
                set: values,
              })
              .returning({ id: s.products.id, inserted: sql<boolean>`(xmax = 0)` });
            const productId = product!.id;
            if (!seenProducts.has(p.externalId)) {
              seenProducts.set(p.externalId, productId);
              if (product!.inserted) result.products.created++;
              else result.products.updated++;
            }
            const match = matcher.match({
              name: p.name,
              brand: p.brand,
              amount: Number(p.packageQuantity.value),
              unit: p.packageQuantity.unit,
              multipack: p.multipackCount,
              variableWeight: p.variableWeight,
              category: p.category,
            });
            productIndex.push({ index, externalId: p.externalId, productId, ingredientKey: p.ingredientKey, match });

            const before = linkOf.get(productId) ?? (await loadProductLinks(tx, [productId])).get(productId)!;
            const ingredientId = p.ingredientKey ? ingredientOf.get(p.ingredientKey) : undefined;
            let after = before;
            if (ingredientId) {
              // The caller says which ingredient this is: that becomes the product's public match.
              after = { mark: { by: "caller", outcome: "linked" }, ingredientId };
            } else if (p.ingredientKey === null) {
              after = linkByName(before, match);
            } else if (before.ingredientId === null && before.mark?.by !== "person") {
              // The caller meant a food we don't have under that key: not ours to guess, a person can.
              after = { mark: { by: "caller", outcome: matcher.proposals(match).length ? "doubt" : "none" }, ingredientId: null };
            }
            await writeProductLink(tx, productId, before, after);
            linkOf.set(productId, after);

            // A price is one store's: the caller's price id counts within that store only.
            const identity = p.priceId ? `id|${p.storeExternalId}|${p.priceId}` : `${p.storeExternalId}|${p.externalId}|${observedAt.toISOString()}|${p.priceCents}`;
            const priceKey = createHash("sha256").update(identity).digest("hex").slice(0, 40);
            const inserted = await tx
              .insert(s.priceObservations)
              .values({
                productId,
                contextId,
                priceCents: p.priceCents,
                currency: "EUR",
                usableQuantity: usable.value,
                usableUnit: usable.unit,
                // A day only: the price ages from the start of that day in Rome (spec §11.7).
                observedAt,
                observedAtPrecision: isDay ? "date" : "instant",
                fetchedAt: now,
                sourceType: "provider",
                sourceUrl: p.sourceUrl,
                providerId: provider.id,
                availability: p.availability,
                externalId: priceKey,
                provenance: { adapter: INGEST_PROVIDER_KEY, store: p.storeExternalId, product: p.externalId, priceId: p.priceId },
              })
              .onConflictDoNothing({ target: [s.priceObservations.providerId, s.priceObservations.externalId], where: sql`${s.priceObservations.externalId} is not null` })
              .returning({ id: s.priceObservations.id });
            if (inserted.length) result.prices.inserted++;
            else result.prices.alreadyKnown++;
          }

          // The answer follows the order of the request.
          result.skipped.sort((a, b) => a.index - b.index);
          productIndex.sort((a, b) => a.index - b.index);
          for (const { index, externalId, productId, ingredientKey, match } of productIndex) {
            const link = linkOf.get(productId)!;
            // A key we do not know is reported even when an earlier push matched the product:
            // the caller must learn that this key was not taken.
            const unknownKey = ingredientKey !== null && !ingredientOf.has(ingredientKey);
            if (unknownKey || link.ingredientId === null) {
              const refused = !unknownKey && link.mark?.by === "person" && link.mark.outcome === "none";
              const candidates = refused ? [] : matcher.proposals(match).map(({ key, name, why }) => ({ key, name, why }));
              const reason = unknownKey ? "unknown_key" : refused ? "refused" : candidates.length ? "doubtful" : "no_match";
              result.unmatched.push({ index, externalId, ingredientKey, reason, candidates });
            } else if (ingredientKey === null && link.mark?.by === "auto") {
              const food = matcher.food(link.ingredientId)!;
              result.autoMatched.push({ index, externalId, ingredientKey: food.key, ingredientName: food.name });
            }
          }

          await tx.update(s.priceProviders).set({ lastSuccessAt: now, updatedAt: now }).where(eq(s.priceProviders.id, provider.id));
          return result;
        });
        log.info("ingest_products", {
          requestId: c.get("requestId"),
          received: out.received,
          productsCreated: out.products.created,
          productsUpdated: out.products.updated,
          pricesInserted: out.prices.inserted,
          pricesKnown: out.prices.alreadyKnown,
          skipped: out.skipped.length,
          autoMatched: out.autoMatched.length,
          unmatched: out.unmatched.length,
        });
        return c.json(out);
      })
      .all("*", () => {
        throw notFound();
      })
  );
}
