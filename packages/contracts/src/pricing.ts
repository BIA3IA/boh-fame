import { z } from "zod";
import { DataSourceType, DecimalString, Id, Money, Quantity, Timestamp } from "./primitives.ts";

export const Channel = z.enum(["physical", "online"]);
export type Channel = z.infer<typeof Channel>;

export const Fulfillment = z.enum(["in_store", "pickup", "delivery"]);
export type Fulfillment = z.infer<typeof Fulfillment>;

export const Scope = z.enum(["public", "private"]);
export type Scope = z.infer<typeof Scope>;

/** A price belongs to a sales context, not just a chain (spec §11.1). */
export const SalesContext = z.object({
  id: Id,
  providerId: Id.nullable(),
  storeId: Id.nullable(),
  retailerName: z.string().nullable(),
  storeName: z.string().nullable(),
  city: z.string().nullable(),
  postalCode: z.string().nullable(),
  area: z.string().nullable(),
  channel: Channel,
  fulfillment: Fulfillment.nullable(),
  currency: z.literal("EUR"),
  scope: Scope,
  dataMode: DataSourceType,
});
export type SalesContext = z.infer<typeof SalesContext>;

export const Availability = z.enum(["available", "unavailable", "unknown"]);
export type Availability = z.infer<typeof Availability>;

export const ObservedAtPrecision = z.enum(["instant", "date"]);

export const Promotion = z.object({
  kind: z.enum(["price_cut", "loyalty_price", "multi_buy", "other"]),
  /** Promo price of the selling unit when the condition holds. */
  priceCents: z.int().nonnegative().nullable(),
  requiresLoyaltyCard: z.boolean(),
  validFrom: Timestamp.nullable(),
  validUntil: Timestamp.nullable(),
  description: z.string().nullable(),
  /** Promotions the engine cannot model never reduce a total (spec §12.6). */
  modeled: z.boolean(),
});
export type Promotion = z.infer<typeof Promotion>;

/** Immutable price observation (spec §11.4). */
export const PriceObservation = z.object({
  id: Id,
  productId: Id,
  contextId: Id,
  price: Money,
  unitPriceCentsPerBase: DecimalString.nullable(),
  usableQuantity: Quantity.nullable(),
  observedAt: Timestamp,
  observedAtPrecision: ObservedAtPrecision,
  fetchedAt: Timestamp,
  validFrom: Timestamp.nullable(),
  validUntil: Timestamp.nullable(),
  sourceType: DataSourceType,
  sourceUrl: z.string().nullable(),
  providerId: Id.nullable(),
  promotion: Promotion.nullable(),
  availability: Availability,
});
export type PriceObservation = z.infer<typeof PriceObservation>;

export const Coverage = z.enum(["complete", "partial", "none"]);
export type Coverage = z.infer<typeof Coverage>;

export const Freshness = z.enum(["fresh", "stale", "unknown"]);
export type Freshness = z.infer<typeof Freshness>;

export const BudgetMode = z.enum(["total", "per_person"]);
export const BudgetBasis = z.enum(["missing_purchase", "full_purchase", "consumption"]);
export type BudgetBasis = z.infer<typeof BudgetBasis>;

export const Budget = z.object({
  amountCents: z.int().nonnegative(),
  mode: BudgetMode,
  basis: BudgetBasis,
  strict: z.boolean(),
});
export type Budget = z.infer<typeof Budget>;

export const BudgetStatus = z.enum(["within", "over", "unknown"]);
export type BudgetStatus = z.infer<typeof BudgetStatus>;

export const CostMetric = z.object({
  totalCents: z.int().nonnegative().nullable(),
  estimatedTotalCents: z.int().nonnegative().nullable(),
  knownSubtotalCents: z.int().nonnegative(),
  coverage: Coverage,
  quality: DataSourceType,
  freshness: Freshness,
});
export type CostMetric = z.infer<typeof CostMetric>;

/**
 * Quote shell (spec §20.6). Requirement and purchase line shapes are filled in
 * by the cost engine milestone (M3); M0 fixes the envelope and the data mode.
 */
export const Quote = z.object({
  quoteId: Id,
  engineVersion: z.string(),
  dataMode: DataSourceType,
  context: z.object({
    salesContextId: Id,
    channel: Channel,
    currency: z.literal("EUR"),
  }),
  costs: z.object({
    consumption: CostMetric,
    fullPurchase: CostMetric,
    missingPurchase: CostMetric,
  }),
  budget: z
    .object({
      basis: BudgetBasis,
      amountCents: z.int().nonnegative(),
      status: BudgetStatus,
      evaluationMode: DataSourceType,
    })
    .nullable(),
  requirements: z.array(z.unknown()),
  purchaseLines: z.array(z.unknown()),
  unresolvedRequirements: z.array(z.unknown()),
  assumptions: z.array(z.unknown()),
  availability: Availability,
  createdAt: Timestamp,
});
export type Quote = z.infer<typeof Quote>;
