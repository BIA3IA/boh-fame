import { z } from "zod";
import { DataSourceType, DecimalString, Dimension, Id, Limits, Money, Quantity, Timestamp, Unit } from "./primitives.ts";

export const Channel = z.enum(["physical", "online"]);
export type Channel = z.infer<typeof Channel>;

export const Fulfillment = z.enum(["in_store", "pickup", "delivery"]);
export type Fulfillment = z.infer<typeof Fulfillment>;

export const Scope = z.enum(["public", "private"]);
export type Scope = z.infer<typeof Scope>;

/** Price coverage of a context for the person asking (spec §11.2, §5.4). */
export const ContextCoverage = z.object({
  /** Products linked to a food, with at least one price visible to the caller in this context. */
  pricedProducts: z.int().nonnegative(),
  lastObservedAt: Timestamp.nullable(),
});
export type ContextCoverage = z.infer<typeof ContextCoverage>;

/** A price belongs to a sales context, not just a chain (spec §11.1). */
/** The most stores one answer of `GET /sales-contexts` lists. */
export const SALES_CONTEXTS_MAX = 50;

export const SalesContext = z.object({
  id: Id,
  providerId: Id.nullable(),
  storeId: Id.nullable(),
  /** The chain, when the store has one: loyalty cards are per chain. */
  retailerId: Id.nullable(),
  retailerName: z.string().nullable(),
  storeName: z.string().nullable(),
  /** Street and number of a physical store, when known (stores found on OpenStreetMap). */
  address: z.string().nullable(),
  city: z.string().nullable(),
  postalCode: z.string().nullable(),
  area: z.string().nullable(),
  channel: Channel,
  fulfillment: Fulfillment.nullable(),
  currency: z.literal("EUR"),
  scope: Scope,
  dataMode: DataSourceType,
  /**
   * The OpenStreetMap shop this store is (`node/123`), when it was found nearby.
   * Its prices are still the caller's own: no chain source is active yet.
   */
  osmId: z.string().nullable(),
  /** Prices read from the chain's site: only people with an account see this store, and no room can use it. */
  accountOnly: z.literal(true).optional(),
  coverage: ContextCoverage.optional(),
});
export type SalesContext = z.infer<typeof SalesContext>;

/** The chains whose loyalty card the person has, never a number (docs/algoritmi/spesa.md A.5). */
export const LoyaltyCards = z.object({ retailerIds: z.array(Id) });
export type LoyaltyCards = z.infer<typeof LoyaltyCards>;

/** PUT /sales-contexts/:id/loyalty-card: for the whole chain of that store. */
export const LoyaltyCardUpdate = z.strictObject({ has: z.boolean() });
export type LoyaltyCardUpdate = z.infer<typeof LoyaltyCardUpdate>;

const shortText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .optional()
    .transform((v) => (v ? v : null));

/** POST /sales-contexts/manual: a private store of the caller (spec §20.5). */
export const ManualContextCreate = z.object({
  storeName: z.string().trim().min(1).max(Limits.title),
  city: shortText(80),
  postalCode: z
    .string()
    .trim()
    .regex(/^\d{5}$/, "CAP di 5 cifre")
    .nullable()
    .optional()
    .or(z.literal("").transform(() => null))
    .transform((v) => v ?? null),
  channel: Channel.default("physical"),
  fulfillment: Fulfillment.nullable().default("in_store"),
});
export type ManualContextCreate = z.input<typeof ManualContextCreate>;

export const Availability = z.enum(["available", "unavailable", "unknown"]);
export type Availability = z.infer<typeof Availability>;

export const ObservedAtPrecision = z.enum(["instant", "date"]);
export type ObservedAtPrecision = z.infer<typeof ObservedAtPrecision>;

export const Promotion = z.object({
  kind: z.enum(["price_cut", "loyalty_price", "multi_buy", "other"]),
  /** Promo price of the selling unit when the condition holds. */
  priceCents: z.int().nonnegative().nullable(),
  requiresLoyaltyCard: z.boolean(),
  validFrom: Timestamp.nullable(),
  validUntil: Timestamp.nullable(),
  description: z.string().max(200).nullable(),
  /** Promotions the engine cannot model never reduce a total (spec §12.6). */
  modeled: z.boolean(),
});
export type Promotion = z.infer<typeof Promotion>;

/** Who to credit for data that comes from someone else: wherever it is shown, this is too. */
export const SourceAttribution = z.object({
  providerKey: z.string(),
  label: z.string(),
  licence: z.string().nullable(),
  url: z.string().nullable(),
});
export type SourceAttribution = z.infer<typeof SourceAttribution>;

/**
 * Who to credit for a price from a real provider (spec §11.4 provenance). Open
 * Prices data is ODbL: wherever such a price is shown, its source and date are too.
 */
export const PriceAttribution = SourceAttribution;
export type PriceAttribution = SourceAttribution;

/** Attribution of each real provider, by registry key. Manual and demo prices have none. */
export const PRICE_ATTRIBUTIONS: Record<string, PriceAttribution> = {
  "open-prices": {
    providerKey: "open-prices",
    label: "Open Prices (Open Food Facts)",
    licence: "ODbL",
    url: "https://prices.openfoodfacts.org",
  },
  // The site doesn't say which store these prices are from, and nobody compared them with one.
  esselunga: {
    providerKey: "esselunga",
    label: "Esselunga online, prezzi indicativi",
    licence: null,
    url: "https://spesaonline.esselunga.it",
  },
  // Loaded in bulk by a person: we don't know the origin yet, and nobody compared the prices with the shops.
  ingest: {
    providerKey: "ingest",
    label: "catalogo caricato, da verificare",
    licence: null,
    url: null,
  },
  "chain-lists": {
    providerKey: "chain-lists",
    label: "sito o volantino della catena",
    licence: null,
    url: null,
  },
};

export const attributionFor = (providerKey: string | null | undefined): PriceAttribution | null =>
  (providerKey && PRICE_ATTRIBUTIONS[providerKey]) || null;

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
  /** The source gave only the offer: `price` is the offer's, and once it ends there is no price (docs/algoritmi/spesa.md A.5). */
  offerOnly: z.literal(true).optional(),
  availability: Availability,
  /** Credit for prices from a real provider (source, licence, link); null for manual and demo. */
  attribution: PriceAttribution.nullable().default(null),
});
export type PriceObservation = z.infer<typeof PriceObservation>;

/**
 * Commercial product (spec §11.3). `usable` is what covers a requirement:
 * drained weight for a jar of chickpeas, total for a multipack. A variable
 * weight package ("circa 500 g") is never a certain 500 g.
 */
export const Product = z.object({
  id: Id,
  name: z.string(),
  brand: z.string().nullable(),
  packageLabel: z.string(),
  net: Quantity.nullable(),
  drained: Quantity.nullable(),
  usable: Quantity,
  multipackCount: z.int().positive().nullable(),
  variableWeight: z.boolean(),
  scope: Scope,
  ingredientIds: z.array(Id),
});
export type Product = z.infer<typeof Product>;

export const ProductWithPrice = Product.extend({
  /** Latest observation visible to the caller in the requested context. */
  observation: PriceObservation.nullable(),
});
export type ProductWithPrice = z.infer<typeof ProductWithPrice>;

/** What a person types to search. Postgres can't store a NUL, so it can't look for one either. */
export const SearchText = z
  .string()
  .trim()
  .max(80)
  .refine((v) => !v.includes("\0"), "Testo non valido");

export const ProductQuery = z.object({
  contextId: Id,
  ingredientId: Id.optional(),
  q: SearchText.optional(),
});

const isoDate = z.iso.date();

/**
 * POST /price-observations/manual (spec §11.6, FR-16). Either an accessible
 * product or a new one; either an accessible context or a new private store.
 * The server creates what is missing and the observation in one transaction.
 */
export const ManualPriceCreate = z
  .object({
    contextId: Id.nullable().default(null),
    newContext: ManualContextCreate.nullable().default(null),
    productId: Id.nullable().default(null),
    newProduct: z
      .object({
        ingredientId: Id,
        name: z.string().trim().min(1).max(Limits.title),
        brand: shortText(80),
        /** Net quantity of the package as sold. */
        packageQuantity: Quantity,
        /** Drained/usable quantity when it differs (jar of chickpeas). */
        usableQuantity: Quantity.nullable().default(null),
        multipackCount: z.int().min(2).max(48).nullable().default(null),
        variableWeight: z.boolean().default(false),
      })
      .nullable()
      .default(null),
    priceCents: z.int().nonnegative().max(1_000_000),
    /** Date the price was seen. Never in the future (spec §11.6). */
    observedOn: isoDate,
    availability: Availability.default("unknown"),
  })
  .superRefine((v, ctx) => {
    if ((v.contextId === null) === (v.newContext === null))
      ctx.addIssue({ code: "custom", path: ["contextId"], message: "Indica un negozio esistente oppure uno nuovo" });
    if ((v.productId === null) === (v.newProduct === null))
      ctx.addIssue({ code: "custom", path: ["productId"], message: "Indica un prodotto esistente oppure uno nuovo" });
    for (const key of ["packageQuantity", "usableQuantity"] as const) {
      const q = v.newProduct?.[key];
      if (q && Number(q.value) <= 0) ctx.addIssue({ code: "custom", path: ["newProduct", key], message: "La confezione non può essere vuota" });
    }
  });
export type ManualPriceCreate = z.input<typeof ManualPriceCreate>;

export const ManualPriceResult = z.object({
  context: SalesContext,
  product: ProductWithPrice,
});
export type ManualPriceResult = z.infer<typeof ManualPriceResult>;

// ---------------------------------------------------------------------------
// Quotes (spec §12, §20.6)
// ---------------------------------------------------------------------------

export const Coverage = z.enum(["complete", "partial", "none"]);
export type Coverage = z.infer<typeof Coverage>;

/** Freshness of the observations behind a metric (spec §12.8). */
export const Freshness = z.enum(["fresh", "stale", "mixed", "not_applicable"]);
export type Freshness = z.infer<typeof Freshness>;

export const MetricQuality = z.enum(["observed", "manual", "estimated", "mixed", "demo"]);
export type MetricQuality = z.infer<typeof MetricQuality>;

export const BudgetMode = z.enum(["total", "per_person"]);
export type BudgetMode = z.infer<typeof BudgetMode>;
export const BudgetBasis = z.enum(["missing_purchase", "full_purchase", "consumption"]);
export type BudgetBasis = z.infer<typeof BudgetBasis>;

export const Budget = z.object({
  amountCents: z.int().nonnegative().max(10_000_000),
  mode: BudgetMode.default("total"),
  basis: BudgetBasis.default("missing_purchase"),
  strict: z.boolean().default(true),
});
export type Budget = z.infer<typeof Budget>;

export const BudgetStatus = z.enum(["within", "over", "unknown"]);
export type BudgetStatus = z.infer<typeof BudgetStatus>;

export const UnresolvedReason = z.enum([
  /** The recipe line is not linked to a canonical ingredient. */
  "ingredient_unresolved",
  /** q.b. or no quantity, not confirmed. */
  "quantity_unknown",
  /** Culinary unit without a registered conversion (spec §9.3). */
  "unit_not_convertible",
  /** The pantry has it with unknown quantity: maybe enough, maybe not (spec §10.2). */
  "pantry_quantity_unknown",
  /** No product of any shop is linked to this food: it was never seen, or only with a doubt (operator queue). */
  "no_product",
  /** Other shops' products are linked to it, and the price list of this store's chain never had one. */
  "not_in_store",
  /** No price today: withdrawn, or only an offer that is over or not ours; or the store has no price list of its chain, so nobody knows what it sells. */
  "missing_price",
  "unavailable",
]);
export type UnresolvedReason = z.infer<typeof UnresolvedReason>;

export const MetricKey = z.enum(["consumption", "full_purchase", "missing_purchase"]);
export type MetricKey = z.infer<typeof MetricKey>;

export const UnresolvedRequirement = z.object({
  requirementId: z.string(),
  metric: MetricKey,
  reason: UnresolvedReason,
});
export type UnresolvedRequirement = z.infer<typeof UnresolvedRequirement>;

/** Why a cost is not complete: prices we don't have, and ingredients the person can still confirm. */
export const CostGaps = z.object({ prices: z.int().nonnegative(), toConfirm: z.int().nonnegative() });
export type CostGaps = z.infer<typeof CostGaps>;

/** One of the three metrics (spec §12.1, §12.8). Coverages are independent. */
export const CostMetric = z.object({
  /** Only for a complete, determined calculation. Never a disguised subtotal. */
  totalCents: z.int().nonnegative().nullable(),
  /** Complete but possibly indicative (variable weight). null when something is missing. */
  estimatedTotalCents: z.int().nonnegative().nullable(),
  /** Determined rows only. */
  knownSubtotalCents: z.int().nonnegative(),
  /** Certain and indicative prices together: something to show, never a proof for the budget. Missing in what was saved before it existed. */
  estimatedSubtotalCents: z.int().nonnegative().optional(),
  /** Determined rows backed by fresh, valid observations: the only basis for "already over". */
  eligibleSubtotalCents: z.int().nonnegative(),
  coverage: Coverage,
  /** Requirement groups with a value, out of the groups that need one (spec §12.8: groups, not euros). */
  coveredGroups: z.int().nonnegative(),
  totalGroups: z.int().nonnegative(),
  freshness: Freshness,
  quality: MetricQuality.nullable(),
  unresolved: z.array(UnresolvedRequirement),
});
export type CostMetric = z.infer<typeof CostMetric>;

export const RequirementStatus = z.enum(["available", "partial", "to_buy", "to_confirm"]);
export type RequirementStatus = z.infer<typeof RequirementStatus>;

export const ConfirmationKind = z.enum([
  /** "Ne ho abbastanza" for this requirement (spec §9.4, §10.2). */
  "sufficient",
  /** "Una confezione basta" for the purchase; consumption stays unknown. */
  "one_package",
  /** "Non basta": ignore a pantry lot of unknown quantity and buy what is needed. */
  "not_enough",
]);
export type ConfirmationKind = z.infer<typeof ConfirmationKind>;

/**
 * A confirmation is bound to the requirement as it was shown: if people or
 * recipes make it grow, it no longer applies (spec §10.2, AC-12).
 */
export const SufficiencyConfirmation = z.object({
  requirementId: z.string().min(1).max(300),
  kind: ConfirmationKind,
  /** Known part of the requirement when confirmed, in base units; null when it had none. */
  requiredQuantity: DecimalString.nullable(),
  /** Scale factor of the recipes when confirmed. */
  scale: DecimalString,
  /** How many packages the need was when confirmed («2 rotoli»); null when it was not in packages. */
  packages: DecimalString.nullable().optional(),
});
export type SufficiencyConfirmation = z.infer<typeof SufficiencyConfirmation>;

export const ExtraClass = z.enum(["none", "certain", "uncertain"]);
export type ExtraClass = z.infer<typeof ExtraClass>;

/** What the pantry has for a need: nothing, amounts one knows, or also some without an amount. */
export const PantryHolds = z.enum(["nothing", "known", "unknown"]);
export type PantryHolds = z.infer<typeof PantryHolds>;

/**
 * What a need asks for in words no registered conversion turns into g, ml or pieces: «1 rotolo»,
 * «2 pizzichi». `unit` is the key of the unit catalogue.
 */
export const Unmeasured = z.object({
  amounts: z.array(
    z.object({
      unit: z.string(),
      value: DecimalString,
      /** The word alone does not say it, but for this food each one is a package: «2 pezzi di pasta sfoglia». */
      wholePackage: z.boolean().optional(),
    }),
  ),
  /** Some line has no amount at all: q.b. */
  toTaste: z.boolean(),
});
export type Unmeasured = z.infer<typeof Unmeasured>;

export const Requirement = z.object({
  requirementId: z.string(),
  ingredient: z.object({ id: Id, name: z.string() }).nullable(),
  name: z.string(),
  dimension: Dimension,
  baseUnit: Unit,
  lineIds: z.array(Id),
  /** Known part of the need in base units (g/ml/pieces). null when only q.b. lines. */
  required: DecimalString.nullable(),
  /** Some line is q.b., unspecified or not convertible. */
  hasUnknownPart: z.boolean(),
  /** What the unknown part is, as the recipes say it. Absent when there is none, and from an older server. */
  unmeasured: Unmeasured.optional(),
  scale: DecimalString,
  allocated: DecimalString,
  /** Missing after the pantry; null when not determinable. */
  missing: DecimalString.nullable(),
  /** Absent from an older server. */
  pantry: z
    .object({
      /**
       * How much of `required` goes beyond the amounts known in the pantry; null when only q.b. Unlike
       * `missing` it is there also with a q.b. next to it, or with a lot of unknown amount.
       */
      uncovered: DecimalString.nullable(),
      holds: PantryHolds,
    })
    .optional(),
  allocations: z.array(z.object({ lotId: Id, quantity: DecimalString, unit: Unit })),
  presenceUnknownLotIds: z.array(Id),
  confirmation: z.object({ kind: ConfirmationKind, valid: z.boolean() }).nullable(),
  status: RequirementStatus,
  extra: ExtraClass,
  /** Integer cents shown on the row; rows sum to the metric subtotal. */
  consumptionCents: z.int().nonnegative().nullable(),
  consumptionIndicative: z.boolean(),
  assumptions: z.array(z.string()),
});
export type Requirement = z.infer<typeof Requirement>;

export const PromotionStatus = z.enum(["applied", "expired", "not_started", "not_eligible", "not_modeled", "not_cheaper"]);
export type PromotionStatus = z.infer<typeof PromotionStatus>;

/** An offer that ends before the day of the shopping (not counted), or starts by then (counted): docs/algoritmi/spesa.md §6.5. */
export const OfferDay = z.object({ kind: z.enum(["until", "from"]), date: z.iso.date() });
export type OfferDay = z.infer<typeof OfferDay>;

/**
 * What a choice remembered for a food did here (docs/algoritmi/spesa.md A.4): the product chosen in this
 * chain, another one of the same brand, or the cheapest because this store has no price for either.
 */
export const ChoiceOutcome = z.enum(["product", "brand", "brand_missing", "product_missing"]);
export type ChoiceOutcome = z.infer<typeof ChoiceOutcome>;

export const ProductChoice = z.object({
  outcome: ChoiceOutcome,
  /** How much more than the cheapest, for this need; null when the two prices are not equally certain. */
  extraCents: z.int().nonnegative().nullable(),
});
export type ProductChoice = z.infer<typeof ProductChoice>;

export const PurchaseLine = z.object({
  metric: z.enum(["full_purchase", "missing_purchase"]),
  productId: Id,
  productName: z.string(),
  brand: z.string().nullable(),
  packageLabel: z.string(),
  usable: Quantity,
  variableWeight: z.boolean(),
  /** Set when the price comes from a source whose prices are only indicative (Esselunga online). */
  indicativeSource: z.boolean().optional(),
  /** Set when the recipe counts packages («1 rotolo») and we take the shop's as the same: an estimate. */
  packagesAssumed: z.boolean().optional(),
  /** The needs it stands in for, since the shop has none of their food, and the food it is instead (spesa.md §5.6). */
  substitutes: z.array(z.object({ requirementId: z.string(), ingredientId: Id, name: z.string() })).optional(),
  /** The needs that come out of it, and the food it is: the eggs bought for the yolks (alimenti.md §5.4). */
  boughtAs: z.array(z.object({ requirementId: z.string(), ingredientId: Id })).optional(),
  requirementIds: z.array(z.string()),
  needed: Quantity,
  packages: z.int().positive(),
  purchased: Quantity,
  /** null: not known, when part of the need is «una confezione basta» (spesa.md A.8). */
  leftover: Quantity.nullable(),
  observationId: Id,
  observedAt: Timestamp,
  observedAtPrecision: ObservedAtPrecision,
  sourceType: DataSourceType,
  fresh: z.boolean(),
  basePriceCents: z.int().nonnegative(),
  appliedPriceCents: z.int().nonnegative(),
  promotion: z.object({ description: z.string().nullable(), status: PromotionStatus }).nullable(),
  offerDay: OfferDay.optional(),
  /** null when indicative (variable weight, or an indicative source): it cannot prove a budget. */
  costCents: z.int().nonnegative().nullable(),
  estimatedCostCents: z.int().nonnegative(),
  availability: Availability,
  /** Cost of the product split over the requirements it serves; sums to the cost. */
  shares: z.array(z.object({ requirementId: z.string(), cents: z.int().nonnegative() })),
  /** Only on a line bought for one need, when a choice is remembered for its food. */
  choice: ProductChoice.optional(),
  /** Credit for a price from a real provider; absent or null for manual and demo prices. */
  attribution: PriceAttribution.nullable().optional(),
});
export type PurchaseLine = z.infer<typeof PurchaseLine>;

export const ExclusionReason = z.enum(["optional_not_selected", "alternative_not_selected", "tap_water"]);
export type ExclusionReason = z.infer<typeof ExclusionReason>;

export const BudgetResult = z.object({
  basis: BudgetBasis,
  mode: BudgetMode,
  amountCents: z.int().nonnegative(),
  /** Per-person budgets are converted once: amount × people (spec §12.7). */
  totalBudgetCents: z.int().nonnegative().nullable(),
  people: z.int().positive().nullable(),
  status: BudgetStatus,
  reason: z.string().nullable(),
  evaluationMode: DataSourceType,
});
export type BudgetResult = z.infer<typeof BudgetResult>;

export const QuoteRecipeInput = z.object({
  recipeVersionId: Id,
  /** Target yield of the same kind as the recipe; null keeps the original. */
  targetYield: z.object({ kind: z.enum(["servings", "pieces", "weight"]), value: DecimalString }).nullable().default(null),
  selectedAlternativeIds: z.array(Id).max(80).default([]),
  selectedOptionalIngredientIds: z.array(Id).max(80).default([]),
  /** Explicit roundings of indivisible quantities (spec §7.4), in the line's own unit. */
  quantityOverrides: z.array(z.object({ lineId: Id, value: DecimalString })).max(80).default([]),
});
export type QuoteRecipeInput = z.input<typeof QuoteRecipeInput>;

/**
 * POST /quotes (spec §20.6). No final prices, permissions or ownership from the
 * client: overrides are ids of accessible products, never amounts.
 */
export const QuoteRequest = z.object({
  recipes: z.array(QuoteRecipeInput).min(1).max(10),
  pantryId: Id.nullable().default(null),
  expectedPantryVersion: z.int().nonnegative().nullable().default(null),
  salesContextId: Id,
  loyaltyEligibility: z.boolean().default(false),
  productOverrides: z.array(z.object({ requirementId: z.string().max(300), productId: Id })).max(80).default([]),
  sufficiencyConfirmations: z.array(SufficiencyConfirmation).max(80).default([]),
  budget: Budget.nullable().default(null),
  /** People for a per-person budget; defaults to the target servings. */
  people: z.int().positive().max(200).nullable().default(null),
});
export type QuoteRequest = z.input<typeof QuoteRequest>;

/** Immutable quote snapshot (spec §12.11, §20.6). */
export const Quote = z.object({
  quoteId: Id,
  engineVersion: z.string(),
  dataMode: DataSourceType,
  createdAt: Timestamp,
  /** Technical hint to recheck, not a commercial validity (spec §12.11). */
  recheckAfter: Timestamp,
  context: z.object({
    salesContextId: Id,
    storeName: z.string().nullable(),
    city: z.string().nullable(),
    channel: Channel,
    fulfillment: Fulfillment.nullable(),
    currency: z.literal("EUR"),
    scope: Scope,
  }),
  recipes: z.array(
    z.object({
      recipeId: Id,
      recipeVersionId: Id,
      title: z.string(),
      targetYield: z.object({ kind: z.string(), value: DecimalString }).nullable(),
      scale: DecimalString,
    }),
  ),
  pantry: z.object({ pantryId: Id, name: z.string(), version: z.int().nonnegative() }).nullable(),
  loyaltyEligibility: z.boolean(),
  costs: z.object({
    consumption: CostMetric,
    fullPurchase: CostMetric,
    missingPurchase: CostMetric,
  }),
  budget: BudgetResult.nullable(),
  extras: z.object({ extraMin: z.int().nonnegative(), extraMax: z.int().nonnegative() }),
  requirements: z.array(Requirement),
  purchaseLines: z.array(PurchaseLine),
  /**
   * What one would buy for the needs nobody can say the amount of («q.b.», «2 pizzichi»): to show, in no
   * total. Absent from an older quote.
   */
  possibleLines: z.array(PurchaseLine).optional(),
  excluded: z.array(z.object({ lineId: Id, name: z.string(), reason: ExclusionReason })),
  unresolvedRequirements: z.array(UnresolvedRequirement),
  assumptions: z.array(z.string()),
  availability: Availability,
});
export type Quote = z.infer<typeof Quote>;
