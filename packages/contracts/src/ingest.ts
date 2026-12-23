import { z } from "zod";
import { Channel } from "./pricing.ts";
import { Id, Quantity, Timestamp } from "./primitives.ts";

/**
 * Bulk load of stores and prices from an outside catalogue (docs/decisions.md,
 * «Caricamento di negozi e prezzi»). Not part of the site: a script calls it with
 * the INGEST_TOKEN. Everything lands under the `ingest` price source, which shows
 * nothing until the owner enables it (docs/sources.md#ingest).
 */

/** The caller's own id of a store or product: stable across pushes, so a push twice updates. */
export const IngestExternalId = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9._:\/-]{1,80}$/, "Usa 1-80 caratteri tra lettere, cifre e . _ : / -");

const text = (max: number) => z.string().trim().min(1).max(max);
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => (v ? v : null));

/** Batches stay small: one request is one transaction and under the 256 KB body limit. */
export const INGEST_MAX_BATCH = 500;

export const IngestStore = z.object({
  externalId: IngestExternalId,
  name: text(120),
  /** Chain or brand (Esselunga, Coop…): becomes the retailer. */
  brand: optionalText(80),
  city: optionalText(80),
  postalCode: z
    .string()
    .trim()
    .regex(/^\d{5}$/, "CAP di 5 cifre")
    .nullish()
    .transform((v) => v ?? null),
  channel: Channel.default("physical"),
});
export type IngestStore = z.input<typeof IngestStore>;

const uniqueBy =
  <T>(key: (item: T) => string, label: string) =>
  (items: T[], ctx: z.RefinementCtx) => {
    const seen = new Set<string>();
    items.forEach((item, i) => {
      const k = key(item);
      if (seen.has(k)) ctx.addIssue({ code: "custom", path: [i, "externalId"], message: `${label} ripetuto nella stessa richiesta` });
      seen.add(k);
    });
  };

export const IngestStoresBody = z.object({
  stores: z.array(IngestStore).min(1).max(INGEST_MAX_BATCH).superRefine(uniqueBy((s) => s.externalId, "Negozio")),
});
export type IngestStoresBody = z.input<typeof IngestStoresBody>;

export const IngestStoreView = z.object({
  externalId: z.string(),
  contextId: Id,
  name: z.string(),
  brand: z.string().nullable(),
  city: z.string().nullable(),
  postalCode: z.string().nullable(),
  channel: Channel,
  /** Products with at least one price here, and how many prices. */
  pricedProducts: z.int().nonnegative(),
  prices: z.int().nonnegative(),
  lastObservedAt: Timestamp.nullable(),
});
export type IngestStoreView = z.infer<typeof IngestStoreView>;

export const IngestStoreList = z.object({
  /** Status of the `ingest` source: until it is "enabled" the site shows none of this. */
  sourceStatus: z.string(),
  items: z.array(IngestStoreView),
});
export type IngestStoreList = z.infer<typeof IngestStoreList>;

export const IngestStoresResult = z.object({
  created: z.int().nonnegative(),
  updated: z.int().nonnegative(),
  items: z.array(IngestStoreView),
});
export type IngestStoresResult = z.infer<typeof IngestStoresResult>;

const positive = (q: { value: string } | null | undefined) => !q || Number(q.value) > 0;

/** What a product is, wherever its price comes from. */
const productFields = {
  externalId: IngestExternalId,
  /** EAN/GTIN barcode, when known. */
  gtin: z
    .string()
    .trim()
    .regex(/^\d{8,14}$/, "EAN di 8-14 cifre")
    .nullish()
    .transform((v) => v ?? null),
  name: text(160),
  /**
   * The brand on the shelf. Three different things: a brand; `null`, the shop shows none; no key (or an
   * empty text), the caller doesn't say, and then the name alone never links the product.
   */
  brand: z
    .string()
    .trim()
    .max(80)
    .nullish()
    .transform((v) => (v === "" ? undefined : v)),
  /**
   * The shelf the shop keeps it on, in its own words ("Dispensa > Pasta di semola"). It says what the
   * name leaves out, so more names are sure (docs/algoritmi/prodotti.md §2.3). Never shown.
   */
  category: optionalText(200),
  /** Net quantity of the package as sold (500 g, 1 l, 6 piece). */
  packageQuantity: Quantity,
  /** What can be used when it differs (drained weight of a jar). */
  usableQuantity: Quantity.nullish().transform((v) => v ?? null),
  multipackCount: z.int().min(2).max(48).nullish().transform((v) => v ?? null),
  /** Sold by weight (fruit, cheese at the counter): the quantity is an estimate. */
  variableWeight: z.boolean().default(false),
  /** Public page of the product at the source, if any. */
  sourceUrl: z
    .url({ protocol: /^https$/ })
    .max(2048)
    .nullish()
    .transform((v) => v ?? null),
};

const wholePackage = (v: { packageQuantity: { value: string }; usableQuantity: { value: string } | null }, ctx: z.RefinementCtx) => {
  if (!positive(v.packageQuantity)) ctx.addIssue({ code: "custom", path: ["packageQuantity"], message: "La confezione non può essere vuota" });
  if (!positive(v.usableQuantity)) ctx.addIssue({ code: "custom", path: ["usableQuantity"], message: "La confezione non può essere vuota" });
};

/**
 * One product with its price at one store. The product is shared by every store
 * that sells it (same `externalId`); the price belongs to the store.
 */
export const IngestProduct = z
  .object({
    storeExternalId: IngestExternalId,
    ...productFields,
    /**
     * Catalogue ingredient this product is (a key from `GET /api/v1/ingest/ingredients`, e.g. "farina-00").
     * Optional: without it the server links the product by its name when the match is sure
     * (docs/algoritmi/prodotti.md), and otherwise answers with candidates in `unmatched`.
     */
    ingredientKey: z
      .string()
      .trim()
      .regex(/^[a-z0-9-]{1,80}$/)
      .nullish()
      .transform((v) => v ?? null),
    /** Regular shelf price of one package, integer euro cents. Never a per-kg price. */
    priceCents: z.int().positive().max(1_000_000),
    /** When the price was seen: a date (YYYY-MM-DD) or an instant with offset. Never in the future. */
    observedAt: z.union([z.iso.date(), Timestamp]),
    availability: z.enum(["available", "unavailable", "unknown"]).default("unknown"),
    /**
     * The caller's id of this price at this store, if it has one: a new price needs a new id.
     * Without it, store, product, time and price identify it.
     */
    priceId: IngestExternalId.nullish().transform((v) => v ?? null),
  })
  .superRefine(wholePackage);
export type IngestProduct = z.input<typeof IngestProduct>;

export const IngestProductsBody = z.object({
  products: z.array(IngestProduct).min(1).max(INGEST_MAX_BATCH),
});
export type IngestProductsBody = z.input<typeof IngestProductsBody>;

export const IngestSkipReason = z.enum(["unknown_store", "future_date"]);
export type IngestSkipReason = z.infer<typeof IngestSkipReason>;

/**
 * Why a food is only proposed for a product (docs/algoritmi/prodotti.md §2). `same_name`: the name
 * is surely this food's, but the caller sent a key we do not know, so nothing was linked.
 */
export const ProductDoubt = z.enum([
  "same_name",
  "extra_words",
  "generic_name",
  "several_foods",
  "form_unknown",
  "unit",
  "pack_size",
  "brand_unknown",
  "brand_missing",
  "allergens",
  "similar_name",
]);
export type ProductDoubt = z.infer<typeof ProductDoubt>;

/** Why an item is in `unmatched`. */
export const IngestUnmatchedReason = z.enum([
  /** The key is not in the catalogue. An earlier match, if any, stays. */
  "unknown_key",
  /** No key, and the name is not enough to be sure. */
  "doubtful",
  /** No key, and nothing in the catalogue looks like it. */
  "no_match",
  /** The owner said that none of the catalogue's foods is this product. */
  "refused",
]);
export type IngestUnmatchedReason = z.infer<typeof IngestUnmatchedReason>;

export const IngestCandidate = z.object({ key: z.string(), name: z.string(), why: ProductDoubt });
export type IngestCandidate = z.infer<typeof IngestCandidate>;

export const IngestProductsResult = z.object({
  received: z.int().nonnegative(),
  products: z.object({ created: z.int().nonnegative(), updated: z.int().nonnegative() }),
  prices: z.object({ inserted: z.int().nonnegative(), alreadyKnown: z.int().nonnegative() }),
  /** Items not stored, by position in the request. */
  skipped: z.array(z.object({ index: z.int().nonnegative(), externalId: z.string(), reason: IngestSkipReason })),
  /** Sent without a key and linked by name, now or earlier: to check, and to correct by sending a key. */
  autoMatched: z.array(z.object({ index: z.int().nonnegative(), externalId: z.string(), ingredientKey: z.string(), ingredientName: z.string() })),
  /**
   * Stored, but this item's ingredient was not taken: a key we do not know, or no key and no sure
   * match. `candidates` are keys to choose from: send the product again with the right one.
   */
  unmatched: z.array(
    z.object({
      index: z.int().nonnegative(),
      externalId: z.string(),
      ingredientKey: z.string().nullable(),
      reason: IngestUnmatchedReason,
      candidates: z.array(IngestCandidate),
    }),
  ),
});
export type IngestProductsResult = z.infer<typeof IngestProductsResult>;

const PriceCents = z.int().positive().max(1_000_000);

/**
 * One product of a chain's price list (docs/decisions.md, «Un listino per catena»): valid in every
 * store of the chain. A full price, an offer, or both; a flyer has only the offer.
 */
export const IngestChainProduct = z
  .object({
    ...productFields,
    /**
     * Sold loose, by weight: the price is for `packageQuantity` (1 kg) and people buy what they need.
     * Not `variableWeight`, a tray that weighs about that much and is bought whole.
     */
    loose: z.boolean().default(false),
    /** Full shelf price. Null: only the offer is known, so without the offer there is no price. */
    priceCents: PriceCents.nullable(),
    offer: z
      .object({
        priceCents: PriceCents,
        /** Only with the chain's loyalty card. */
        card: z.boolean().default(false),
        /** Last day of the offer. Null: the shop doesn't say, and it counts until the next weekly reading. */
        until: z.iso.date().nullable(),
      })
      .nullish()
      .transform((v) => v ?? null),
  })
  .superRefine((v, ctx) => {
    wholePackage(v, ctx);
    if (v.priceCents === null && v.offer === null) ctx.addIssue({ code: "custom", path: ["priceCents"], message: "Manca un prezzo o un'offerta" });
    if (v.loose && v.packageQuantity.unit !== "g" && v.packageQuantity.unit !== "kg") ctx.addIssue({ code: "custom", path: ["packageQuantity"], message: "Lo sfuso si vende a peso" });
  });
export type IngestChainProduct = z.input<typeof IngestChainProduct>;

/** One reading of a chain, whatever the number of requests it takes. */
const IngestReadId = IngestExternalId;

export const IngestChainPricesBody = z.object({
  /** The chain's name as Boh Fame writes it («Esselunga», «iN's»). */
  chain: text(80),
  readId: IngestReadId,
  /** The day the prices were read, in Italy. Never in the future. */
  readDay: z.iso.date(),
  products: z.array(IngestChainProduct).min(1).max(INGEST_MAX_BATCH).superRefine(uniqueBy((p) => p.externalId, "Prodotto")),
});
export type IngestChainPricesBody = z.input<typeof IngestChainPricesBody>;

export const IngestChainPricesResult = z.object({
  received: z.int().nonnegative(),
  /** Prices now in the list, and of these how many wait for a person to say which food they are. */
  stored: z.int().nonnegative(),
  linked: z.int().nonnegative(),
  doubtful: z.int().nonnegative(),
  /** Not stored: nothing in the catalogue looks like them, or their only price is an offer already over. */
  ignored: z.int().nonnegative(),
});
export type IngestChainPricesResult = z.infer<typeof IngestChainPricesResult>;

export const IngestChainFinishBody = z.object({
  chain: text(80),
  readId: IngestReadId,
  /** How many prices the answers of this reading said were `stored`: a different number means a request was lost. */
  stored: z.int().positive(),
});
export type IngestChainFinishBody = z.input<typeof IngestChainFinishBody>;

export const IngestChainFinishResult = z.object({
  prices: z.int().nonnegative(),
  /** Prices of earlier readings, no longer in the list. */
  removed: z.int().nonnegative(),
});
export type IngestChainFinishResult = z.infer<typeof IngestChainFinishResult>;

/** Catalogue ingredients a product can be matched to. */
export const IngestIngredientList = z.object({
  items: z.array(z.object({ key: z.string(), name: z.string(), dimension: z.string().nullable() })),
});
export type IngestIngredientList = z.infer<typeof IngestIngredientList>;
