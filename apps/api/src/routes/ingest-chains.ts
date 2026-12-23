import { type IngestChainFinishResult, IngestChainFinishBody, IngestChainPricesBody, type IngestChainPricesResult, type Promotion } from "@boh/contracts";
import { holdVocabulary, linkByName, loadProductLinks, loadProductMatcher, schema as s, type Tx, writeProductLink } from "@boh/db";
import { addDays, normaliseShopText, recognizeChain, zonedDate, zonedStartOfDay } from "@boh/domain";
import { and, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { Hono } from "hono";
import type { z } from "zod";
import { AppError } from "../http/errors.ts";
import type { AppEnv } from "../http/env.ts";
import { jsonBody } from "../http/validate.ts";
import type { Logger } from "../log.ts";
import { loadedProductValues, matcherInput } from "./ingest-product.ts";

/**
 * The price list of a whole chain (docs/decisions.md, «Un listino per catena»). A reading arrives in
 * several requests with one `readId`; `finish` then removes what it no longer has. Only the current
 * price of each product is here: the history stays with whoever reads the chains.
 *
 * Mounted under /api/v1/ingest, behind its token.
 */

export const CHAIN_LISTS_PROVIDER_KEY = "chain-lists";

/** An offer without an end counts until the next weekly reading. */
const OPEN_OFFER_DAYS = 6;
/** The step a loose product is bought by: 50 g. */
const LOOSE_STEP = { g: "50", kg: "0.05" } as const;

type ChainProduct = z.output<typeof IngestChainPricesBody>["products"][number];

interface ListPrice {
  priceCents: number;
  promotion: Promotion | null;
  offerOnly: boolean;
}

/** What the list keeps of a price; null when its only price is an offer already over. */
export function listPrice(p: Pick<ChainProduct, "priceCents" | "offer">, readDay: string): ListPrice | null {
  const full = p.priceCents;
  const until = p.offer?.until ?? addDays(readDay, OPEN_OFFER_DAYS);
  if (!p.offer || until < readDay || (full !== null && p.offer.priceCents >= full)) {
    return full === null ? null : { priceCents: full, promotion: null, offerOnly: false };
  }
  return {
    // Without a full price the row holds the offer's, and its role says so: no reader takes it for a base price.
    priceCents: full ?? p.offer.priceCents,
    promotion: {
      kind: p.offer.card ? "loyalty_price" : "price_cut",
      priceCents: p.offer.priceCents,
      requiresLoyaltyCard: p.offer.card,
      validFrom: null,
      validUntil: new Date(zonedStartOfDay(addDays(until, 1)).getTime() - 1).toISOString(),
      description: null,
      modeled: true,
    },
    offerOnly: full === null,
  };
}

async function chainProvider(tx: Tx): Promise<string> {
  const [row] = await tx.select({ id: s.priceProviders.id }).from(s.priceProviders).where(eq(s.priceProviders.key, CHAIN_LISTS_PROVIDER_KEY));
  if (!row) throw new Error("Registro fonti mancante: esegui il seed");
  return row.id;
}

/** The chain as Boh Fame writes it: a name we don't recognise would tie the list to no store. */
function knownChain(chain: string): string {
  if (recognizeChain({ brand: chain }) === chain) return chain;
  throw new AppError(422, "VALIDATION_FAILED", "Catena sconosciuta.", { fieldErrors: { chain: ["Catena sconosciuta"] } });
}

/** One list at a time, until the transaction ends. */
const lockList = (tx: Tx, chain: string) => tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`chain-list:${chain}`}))`);

/**
 * The chain's row, with every store of the chain on it. A store chosen before we recognised the chain
 * has the name OpenStreetMap gives («IN'S Mercato»): that row goes into this one, with the cards,
 * the choices and the codes people saved for it.
 */
async function chainRetailer(tx: Tx, chain: string): Promise<string> {
  // The same lock as whoever chooses a store of this chain nearby (places/service.ts).
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`retailer:${chain}`}))`);
  const rows = await tx.select({ id: s.retailers.id, name: s.retailers.name }).from(s.retailers).orderBy(s.retailers.createdAt, s.retailers.id);
  const same = rows.filter((r) => recognizeChain({ brand: r.name }) === chain);
  const main = same.find((r) => r.name === chain) ?? same[0];
  if (!main) return (await tx.insert(s.retailers).values({ name: chain }).returning({ id: s.retailers.id }))[0]!.id;
  if (main.name !== chain) await tx.update(s.retailers).set({ name: chain }).where(eq(s.retailers.id, main.id));
  for (const { id } of same) {
    if (id === main.id) continue;
    await tx.update(s.stores).set({ retailerId: main.id }).where(eq(s.stores.retailerId, id));
    await tx.execute(sql`insert into loyalty_cards (principal_id, retailer_id, created_at)
      select principal_id, ${main.id}, created_at from loyalty_cards where retailer_id = ${id} on conflict do nothing`);
    await tx.execute(sql`update barcode_foods b set retailer_id = ${main.id} where b.retailer_id = ${id} and not exists (
      select 1 from barcode_foods o where o.retailer_id = ${main.id} and o.gtin = b.gtin and o.owner_principal_id is not distinct from b.owner_principal_id)`);
    await tx.execute(sql`update product_preferences p set retailer_id = ${main.id} where p.retailer_id = ${id} and not exists (
      select 1 from product_preferences o where o.retailer_id = ${main.id} and o.ingredient_id = p.ingredient_id
        and o.owner_principal_id is not distinct from p.owner_principal_id and o.house_id is not distinct from p.house_id)`);
    // What is left was a double of the chain's own, and goes with the row.
    await tx.delete(s.retailers).where(eq(s.retailers.id, id));
  }
  return main.id;
}

async function listContext(tx: Tx, providerId: string, chain: string): Promise<string | null> {
  const [row] = await tx
    .select({ id: s.salesContexts.id })
    .from(s.salesContexts)
    .where(and(eq(s.salesContexts.providerId, providerId), eq(s.salesContexts.externalId, chain)));
  return row?.id ?? null;
}

export function chainIngestRoutes(log: Logger) {
  return (
    new Hono<AppEnv>()
      /**
       * Prices of one chain. A product is stored only when something in the catalogue looks like it:
       * a sure one is linked, a doubtful one waits in the operator's queue with its price, any other is
       * left out, so the site never holds a chain's whole catalogue (docs/sources.md#chain-lists).
       */
      .post("/prices", async (c) => {
        const body = await jsonBody(c, IngestChainPricesBody);
        const chain = knownChain(body.chain);
        const { db } = c.get("deps");
        const now = c.get("deps").now?.() ?? new Date();
        if (body.readDay > zonedDate(now)) {
          throw new AppError(422, "VALIDATION_FAILED", "Il giorno della lettura è nel futuro.", { fieldErrors: { readDay: ["Data futura"] } });
        }
        const observedAt = zonedStartOfDay(body.readDay);

        const out = await db.transaction(async (tx) => {
          await lockList(tx, chain);
          await holdVocabulary(tx);
          const providerId = await chainProvider(tx);
          const retailerId = await chainRetailer(tx, chain);
          const contextId =
            (await listContext(tx, providerId, chain)) ??
            (
              await tx
                .insert(s.salesContexts)
                .values({ providerId, retailerId, channel: "physical", fulfillment: "in_store", scope: "public", dataMode: "provider", externalId: chain })
                .returning({ id: s.salesContexts.id })
            )[0]!.id;

          const matcher = await loadProductMatcher(tx);
          const prefix = `${normaliseShopText(chain)}:`;
          // In one order, whatever the caller's: a person's choice on the operator page locks the same rows.
          const items = body.products.map((p) => ({ ...p, key: prefix + p.externalId })).sort((a, b) => (a.key < b.key ? -1 : 1));
          const known = await tx
            .select({ id: s.products.id, externalId: s.products.externalId })
            .from(s.products)
            .where(and(eq(s.products.providerId, providerId), inArray(s.products.externalId, items.map((p) => p.key))))
            .orderBy(s.products.externalId)
            .for("update");
          const idOf = new Map(known.map((r) => [r.externalId!, r.id]));
          const links = await loadProductLinks(tx, known.map((r) => r.id));
          const result: IngestChainPricesResult = { received: items.length, stored: 0, linked: 0, doubtful: 0, ignored: 0 };

          for (const p of items) {
            // What is loose is stored as weighed: the daily re-reading must see the same product.
            const match = matcher.match(matcherInput({ ...p, variableWeight: p.variableWeight || p.loose }));
            const price = listPrice(p, body.readDay);
            let productId = idOf.get(p.key) ?? null;
            if (!productId && (!price || (!match.ingredientId && match.candidates.length === 0))) {
              result.ignored++;
              continue;
            }
            const usable = p.usableQuantity ?? p.packageQuantity;
            const values = {
              ...loadedProductValues(p),
              ...(p.loose
                ? { packageLabel: "sfuso, al kg", variableWeight: true, incrementQuantity: LOOSE_STEP[usable.unit as keyof typeof LOOSE_STEP] }
                : { incrementQuantity: null }),
            };
            if (productId) await tx.update(s.products).set(values).where(eq(s.products.id, productId));
            else {
              const [row] = await tx
                .insert(s.products)
                .values({ ...values, attributes: { category: p.category }, providerId, externalId: p.key, scope: "public", ownerPrincipalId: null })
                .returning({ id: s.products.id });
              productId = row!.id;
            }
            const before = links.get(productId) ?? { mark: null, ingredientId: null };
            const after = linkByName(before, match);
            await writeProductLink(tx, productId, before, after);
            const doubtful = after.ingredientId === null && after.mark?.outcome === "doubt";
            // A product that is no food any more, or that the owner refused: its old price goes at the end of the reading.
            if (!price || (after.ingredientId === null && !doubtful)) {
              result.ignored++;
              continue;
            }

            const row = {
              contextId,
              priceCents: price.priceCents,
              usableQuantity: usable.value,
              usableUnit: usable.unit,
              observedAt,
              observedAtPrecision: "date" as const,
              fetchedAt: now,
              sourceUrl: p.sourceUrl,
              promotion: price.promotion,
              provenance: { adapter: CHAIN_LISTS_PROVIDER_KEY, chain, product: p.externalId, readId: body.readId, ...(price.offerOnly ? { priceRole: "offer_only" } : {}) },
            };
            // The one source whose rows change: a list is what the chain asks now. A saved quote has its own copy.
            await tx
              .insert(s.priceObservations)
              .values({ ...row, productId, currency: "EUR", sourceType: "provider", providerId, externalId: p.key })
              .onConflictDoUpdate({
                target: [s.priceObservations.providerId, s.priceObservations.externalId],
                targetWhere: sql`${s.priceObservations.externalId} is not null`,
                set: row,
              });
            result.stored++;
            if (doubtful) result.doubtful++;
            else result.linked++;
          }
          return result;
        });
        log.info("ingest_chain_prices", { requestId: c.get("requestId"), chain, ...out });
        return c.json(out);
      })
      /** The reading is complete: what it didn't have is no longer in the list. */
      .post("/finish", async (c) => {
        const body = await jsonBody(c, IngestChainFinishBody);
        const chain = knownChain(body.chain);
        const { db } = c.get("deps");
        const now = c.get("deps").now?.() ?? new Date();
        const out = await db.transaction(async (tx) => {
          await lockList(tx, chain);
          const providerId = await chainProvider(tx);
          const contextId = await listContext(tx, providerId, chain);
          const o = s.priceObservations;
          const inList = and(eq(o.providerId, providerId), contextId ? eq(o.contextId, contextId) : sql`false`, isNull(o.ownerPrincipalId));
          const readId = sql`${o.provenance} ->> 'readId'`;
          const [{ n } = { n: 0 }] = await tx.select({ n: sql<number>`count(*)::int` }).from(o).where(and(inList, eq(readId, body.readId)));
          // A lost request must not empty the list: the last complete one stays.
          if (n !== body.stored) throw new AppError(409, "VERSION_CONFLICT", `Di questa lettura ci sono ${n} prezzi, non ${body.stored}: non tolgo quelli di prima.`);
          const removed = await tx.delete(o).where(and(inList, ne(readId, body.readId))).returning({ id: o.id });
          await tx.update(s.priceProviders).set({ lastSuccessAt: now, updatedAt: now }).where(eq(s.priceProviders.id, providerId));
          const result: IngestChainFinishResult = { prices: n, removed: removed.length };
          return result;
        });
        log.info("ingest_chain_finish", { requestId: c.get("requestId"), chain, ...out });
        return c.json(out);
      })
  );
}
