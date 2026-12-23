import { z } from "zod";
import { BarcodeText, DeclaredAllergens } from "./barcodes.ts";
import { SourceAttribution } from "./pricing.ts";
import { Ownership } from "./houses.ts";
import { Dimension, Id, Limits, Quantity, Timestamp } from "./primitives.ts";

export const PantrySummary = z.object({
  id: Id,
  name: z.string().min(1).max(Limits.pantryName),
  /** Mine or a house's (docs/algoritmi/condivisione.md §4). */
  owner: Ownership,
  /** Mine; or, for a house's, the caller manages the house or created it (§6.1). */
  canDelete: z.boolean(),
  version: z.int().nonnegative(),
  createdAt: Timestamp,
  updatedAt: Timestamp,
});
export type PantrySummary = z.infer<typeof PantrySummary>;

export const PantryCreate = z.object({
  name: z.string().trim().min(1).max(Limits.pantryName),
});
export type PantryCreate = z.infer<typeof PantryCreate>;

export const PantryPatch = z.object({
  name: z.string().trim().min(1).max(Limits.pantryName),
  expectedVersion: z.int().nonnegative(),
});
export type PantryPatch = z.infer<typeof PantryPatch>;

/** Lot quantity states (spec §10.2). "sufficient" is a quote confirmation, not a lot state. */
export const LotQuantityState = z.enum(["known", "present_unknown", "absent", "check_expiry"]);
export type LotQuantityState = z.infer<typeof LotQuantityState>;

/** Where a lot is kept (docs/algoritmi/frigo.md §6.1). */
export const LotStorage = z.enum(["fridge", "freezer", "pantry"]);
export type LotStorage = z.infer<typeof LotStorage>;

/** Who set a lot's expiry date (frigo.md §6.1): the person, or a confirmed catalogue suggestion. */
export const LotExpirySource = z.enum(["user", "suggested"]);
export type LotExpirySource = z.infer<typeof LotExpirySource>;

/**
 * Catalogue shelf life (alimenti.md §7.4): conservative minimum (and optional maximum) days per
 * storage place and open/closed state. Only used to propose a date the person confirms.
 */
export const ShelfLifeRange = z
  .object({
    min: z.int().positive(),
    max: z.int().positive().optional(),
  })
  .refine((r) => r.max === undefined || r.max >= r.min, "Il massimo non può essere minore del minimo");
export type ShelfLifeRange = z.infer<typeof ShelfLifeRange>;

export const ShelfLifePlace = z.object({
  closed: ShelfLifeRange.optional(),
  open: ShelfLifeRange.optional(),
});
export type ShelfLifePlace = z.infer<typeof ShelfLifePlace>;

export const ShelfLife = z.object({
  defaultStorage: LotStorage.optional(),
  fridge: ShelfLifePlace.optional(),
  freezer: ShelfLifePlace.optional(),
  pantry: ShelfLifePlace.optional(),
});
export type ShelfLife = z.infer<typeof ShelfLife>;

const isoDate = z.iso.date();

/** Why a lot went in the bin (frigo.md §4.3): optional, never asked twice. */
export const DiscardReason = z.enum(["expired", "spoiled", "other"]);
export type DiscardReason = z.infer<typeof DiscardReason>;

export const LotLastEvent = z.object({
  type: z.enum(["finished", "discarded"]),
  at: Timestamp,
  /** The caller did it. */
  byMe: z.boolean(),
  /**
   * In a house pantry, someone else: the name they use in the house (null once
   * the account is gone), and whether they are still in it. Null otherwise.
   */
  by: z.object({ name: z.string().nullable(), inHouse: z.boolean() }).nullable(),
  reason: DiscardReason.nullable(),
  /** Part of the lot thrown away; null when the whole lot went. */
  quantity: Quantity.nullable(),
});
export type LotLastEvent = z.infer<typeof LotLastEvent>;

/** One pantry lot (spec §10.1). Several lots of the same ingredient are allowed. */
export const PantryLot = z.object({
  id: Id,
  ingredient: z.object({ id: Id, name: z.string() }),
  quantityState: LotQuantityState,
  /** Only for "known": the amount, never invented for the other states. */
  quantity: Quantity.nullable(),
  /** Where it is kept: fridge, freezer or pantry (frigo.md §6.1). */
  storage: LotStorage.nullable(),
  /** Set when the person taps «L'ho aperto» (§6.1, §6.2). */
  openedOn: isoDate.nullable(),
  expiresOn: isoDate.nullable(),
  /** Who wrote `expiresOn`: null only when `expiresOn` is null (a legacy date without source reads as "user"). */
  expirySource: LotExpirySource.nullable(),
  /** Size of one package, in the lot's unit, for «L'ho aperto» on multipacks (§6.2). */
  packageQuantity: Quantity.nullable(),
  /** Expiry date already passed: not counted until the user updates it (spec §10.2). */
  expired: z.boolean(),
  note: z.string().nullable(),
  /** What the label of its barcode declared when it was added. Null: nobody told us, which is not «senza». */
  declaredAllergens: DeclaredAllergens.nullable(),
  /** Who said so, shown with it wherever it is (ODbL); null without a label. */
  allergensAttribution: SourceAttribution.nullable(),
  /**
   * The last «Finito» or «Buttato» on this lot, while the lot is still as that
   * event left it (docs/algoritmi/frigo.md §4.3, §8.3: who and when).
   */
  lastEvent: LotLastEvent.nullable(),
  version: z.int().nonnegative(),
  createdAt: Timestamp,
  updatedAt: Timestamp,
});
export type PantryLot = z.infer<typeof PantryLot>;

export const PantryDetail = PantrySummary.extend({ lots: z.array(PantryLot) });
export type PantryDetail = z.infer<typeof PantryDetail>;

const positive = (q: { value: string }) => Number(q.value) > 0;

const lotFields = {
  quantityState: LotQuantityState,
  quantity: Quantity.nullable().default(null),
  expiresOn: isoDate.nullable().default(null),
  note: z
    .string()
    .trim()
    .max(200)
    .nullable()
    .default(null)
    .transform((v) => (v ? v : null)),
};

function checkLot(
  v: { quantityState: LotQuantityState; quantity: Quantity | null; packageQuantity?: Quantity | null },
  ctx: z.RefinementCtx,
) {
  if (v.quantityState === "known") {
    if (!v.quantity) ctx.addIssue({ code: "custom", path: ["quantity"], message: "Indica la quantità" });
    else if (Number(v.quantity.value) <= 0) ctx.addIssue({ code: "custom", path: ["quantity"], message: "La quantità deve essere maggiore di zero" });
  } else if (v.quantity) {
    ctx.addIssue({ code: "custom", path: ["quantity"], message: "Una quantità ignota o assente non ha valore numerico" });
  }
  if (v.packageQuantity && !positive(v.packageQuantity)) {
    ctx.addIssue({ code: "custom", path: ["packageQuantity"], message: "La confezione deve essere maggiore di zero" });
  }
}

export const PantryLotCreate = z
  .object({
    ingredientId: Id,
    ...lotFields,
    storage: LotStorage.nullable().default(null),
    openedOn: isoDate.nullable().default(null),
    expirySource: LotExpirySource.nullable().optional(),
    packageQuantity: Quantity.nullable().default(null),
    /** The barcode it was added with. The label's allergens are read by the server, never sent. */
    gtin: BarcodeText.nullable().optional(),
  })
  .superRefine(checkLot);
export type PantryLotCreate = z.input<typeof PantryLotCreate>;

export const PantryLotPatch = z
  .object({
    expectedVersion: z.int().nonnegative(),
    ...lotFields,
    storage: LotStorage.nullable().optional(),
    openedOn: isoDate.nullable().optional(),
    expirySource: LotExpirySource.nullable().optional(),
    packageQuantity: Quantity.nullable().optional(),
  })
  .superRefine(checkLot);
export type PantryLotPatch = z.input<typeof PantryLotPatch>;

/** POST /pantries/:id/lots/:lotId/open (frigo.md §6.2): mark a lot (or one package of it) opened today. */
export const PantryLotOpen = z.object({
  expectedVersion: z.int().nonnegative(),
  /** Optional confirmed expiry date; omitted keeps the current date. */
  expiresOn: isoDate.nullable().optional(),
  expirySource: LotExpirySource.nullable().optional(),
  /** Optional storage change on open (e.g. from pantry to fridge). */
  storage: LotStorage.nullable().optional(),
});
export type PantryLotOpen = z.input<typeof PantryLotOpen>;

/** POST /pantries/:id/lots/:lotId/still-good (frigo.md §6.3): confirm an expired lot is still good until a new user date. */
export const PantryLotStillGood = z.object({
  expectedVersion: z.int().nonnegative(),
  expiresOn: isoDate,
});
export type PantryLotStillGood = z.input<typeof PantryLotStillGood>;

/** POST /pantries/:id/expiry-suggestions (frigo.md §6.2, A.3). */
export const ExpirySuggestionAction = z.enum(["add", "open", "to_freezer", "from_freezer"]);
export type ExpirySuggestionAction = z.infer<typeof ExpirySuggestionAction>;

export const ExpirySuggestionItem = z.object({
  ingredientId: Id,
  lotId: Id.optional(),
  action: ExpirySuggestionAction,
  storage: LotStorage.nullable().optional(),
  purchasedOn: isoDate.nullable().optional(),
  currentExpiresOn: isoDate.nullable().optional(),
  currentSource: LotExpirySource.nullable().optional(),
});
export type ExpirySuggestionItem = z.input<typeof ExpirySuggestionItem>;

export const ExpirySuggestionsRequest = z.object({
  items: z.array(ExpirySuggestionItem).min(1).max(100),
});
export type ExpirySuggestionsRequest = z.input<typeof ExpirySuggestionsRequest>;

export const ExpirySuggestion = z.object({
  ingredientId: Id,
  lotId: Id.nullable(),
  action: ExpirySuggestionAction,
  storage: LotStorage.nullable(),
  suggestedExpiresOn: isoDate.nullable(),
});
export type ExpirySuggestion = z.infer<typeof ExpirySuggestion>;

export const ExpirySuggestionsResponse = z.object({
  today: isoDate,
  items: z.array(ExpirySuggestion),
});
export type ExpirySuggestionsResponse = z.infer<typeof ExpirySuggestionsResponse>;

/**
 * Operation ids from the browser are UUIDs; the server's own carry a prefix
 * with a colon (`cook:`, `lot:`), so a client cannot take one of them (frigo.md A.2).
 */
export const ClientOperationId = z
  .string()
  .trim()
  .min(8)
  .max(128)
  .refine((v) => !v.includes(":"), "Identificativo di operazione non valido");

/**
 * One line of a purchase (frigo.md §4.1, A.2). Without a quantity it is «c'è, non so quanto»:
 * unknown stays unknown, never zero. With a date it is a lot of its own; without, it adds up
 * to a known lot without a date. The package size is remembered for «L'ho aperto» (§6.2).
 * The optional fields are absent, not null, when not given: a purchase sent before they
 * existed keeps the same hash on a retry.
 */
export const PurchaseAdjustment = z.object({
  ingredientId: Id,
  quantity: Quantity.nullable(),
  /** How many packages; null when the amount is not a whole number of them. */
  packages: z.int().positive().max(999).nullable().optional(),
  /** One package, in the unit of the lot. */
  packageQuantity: Quantity.nullable().optional(),
  storage: LotStorage.nullable().optional(),
  expiresOn: isoDate.nullable().optional(),
  expirySource: LotExpirySource.optional(),
  /**
   * The purchase came from «Da ricomprare» (frigo.md §5.3, A.2): written when the purchase is
   * made, never recomputed, so the rhythm (step 5) knows it did not close a cycle by itself.
   * "fact": the staple was finished, thrown away, missing or under its threshold.
   */
  fromRestock: z.enum(["fact", "estimate"]).optional(),
});
export type PurchaseAdjustment = z.infer<typeof PurchaseAdjustment>;

export const PurchaseAdjustments = z
  .array(PurchaseAdjustment)
  .min(1)
  .max(150)
  .refine((a) => a.every((x) => (x.quantity === null || positive(x.quantity)) && (!x.packageQuantity || positive(x.packageQuantity))), "Le quantità devono essere positive");

/**
 * POST /pantries/:id/inventory-events (spec §10.5, frigo.md §4): a fact the
 * user confirmed. Atomic and idempotent by operationId (AC-34, spec §21.5).
 * Corrections are not sent here: the lot routes write them (frigo.md A.2).
 */
export const InventoryEventCreate = z.discriminatedUnion("type", [
  z.object({
    operationId: ClientOperationId,
    type: z.literal("purchase"),
    adjustments: PurchaseAdjustments,
  }),
  z.object({
    operationId: ClientOperationId,
    type: z.literal("consumption"),
    adjustments: z
      .array(z.object({ ingredientId: Id, quantity: Quantity }))
      .min(1)
      .max(80)
      .refine((a) => a.every((x) => positive(x.quantity)), "Le quantità devono essere positive"),
  }),
  /** «Finito»: with lotId only that lot, without it every lot of the ingredient becomes absent. */
  z.object({
    operationId: ClientOperationId,
    type: z.literal("finished"),
    adjustments: z
      .array(z.object({ ingredientId: Id, lotId: Id.optional() }))
      .min(1)
      .max(80),
  }),
  /** «Buttato»: the whole lot, or a part of a lot with a known quantity. */
  z.object({
    operationId: ClientOperationId,
    type: z.literal("discarded"),
    adjustments: z
      .array(z.object({ lotId: Id, quantity: Quantity.nullable().default(null), reason: DiscardReason.nullable().default(null) }))
      .min(1)
      .max(80)
      .refine((a) => a.every((x) => x.quantity === null || positive(x.quantity)), "Le quantità devono essere positive")
      .refine((a) => new Set(a.map((x) => x.lotId)).size === a.length, "Ogni elemento una volta sola"),
  }),
]);
export type InventoryEventCreate = z.input<typeof InventoryEventCreate>;
export type InventoryEventApply = z.output<typeof InventoryEventCreate>;

/** The state of a lot before and after a correction (frigo.md A.2); null = no lot. */
export const LotStateSnapshot = z.object({ quantityState: LotQuantityState, quantity: Quantity.nullable() });
export type LotStateSnapshot = z.infer<typeof LotStateSnapshot>;

export const InventoryEventResult = z.object({
  eventId: Id,
  operationId: z.string(),
  /** true when this answer replays an operation already applied. */
  replayed: z.boolean(),
  pantry: PantryDetail,
  /** Quantities that could not be subtracted because the pantry had less (never negative). */
  notSubtracted: z.array(z.object({ ingredientId: Id, quantity: Quantity })),
});
export type InventoryEventResult = z.infer<typeof InventoryEventResult>;

/** Quick-add list of common basics (spec §10.3): selections start off. */
export const BasicIngredients = z.object({ items: z.array(z.object({ id: Id, name: z.string() })) });
export type BasicIngredients = z.infer<typeof BasicIngredients>;

/**
 * «Da tenere sempre» (docs/algoritmi/frigo.md §5.1): an ingredient that must never be missing
 * from this pantry, with an optional threshold in the ingredient's base dimension. A house's
 * staples are the house's: any member changes them (§8.3).
 */
export const PantryStaple = z.object({
  /** dimension: the ingredient's base dimension, the one a threshold is written in (null: unknown). */
  ingredient: z.object({ id: Id, name: z.string(), dimension: Dimension.nullable() }),
  /** «Avvisami sotto i 500 ml»; null: only when it is finished. */
  threshold: Quantity.nullable(),
  /**
   * What the pantry records, facts only: the sum of the lots still there, when every one has a
   * known quantity in the same dimension. Null when unknown, not comparable or nothing is there.
   */
  recorded: Quantity.nullable(),
  version: z.int().nonnegative(),
  updatedAt: Timestamp,
});
export type PantryStaple = z.infer<typeof PantryStaple>;

/**
 * PUT /pantries/:id/staples/:ingredientId: the desired state, so a retry changes nothing.
 * Without `threshold` it only marks the ingredient: a threshold somebody else set stays.
 * `threshold: null` takes the threshold away.
 */
export const StaplePut = z.object({
  threshold: Quantity.nullable()
    .optional()
    .refine((q) => q == null || positive(q), "La soglia deve essere maggiore di zero"),
  /** To change an existing threshold: another phone's change, or a «Togli» meanwhile, answers 409. */
  expectedVersion: z.int().nonnegative().optional(),
});
export type StaplePut = z.input<typeof StaplePut>;

/**
 * Why a staple is in «Da ricomprare», from facts only (frigo.md §5.5, step 3):
 * - finished: every lot is finished (with «Finito», a recipe that used the last of it, a correction);
 * - discarded: every lot is finished and the last went with «Buttato»;
 * - missing: the pantry has no lot of it at all;
 * - below_threshold: what the pantry records is under the threshold.
 */
export const RestockReason = z.enum(["finished", "discarded", "missing", "below_threshold"]);
export type RestockReason = z.infer<typeof RestockReason>;

export const RestockItem = z.object({
  ingredient: z.object({ id: Id, name: z.string() }),
  reason: RestockReason,
  /** below_threshold only: what the pantry records and the threshold. */
  recorded: Quantity.nullable(),
  threshold: Quantity.nullable(),
  /**
   * How much to buy: one package as last time, or what is missing up to the threshold if that is
   * more. Null when nothing says how much: unknown stays unknown, never zero.
   */
  suggested: Quantity.nullable(),
  /** The «Finito» or «Buttato» that finished it: who and when (§8.3). */
  lastEvent: LotLastEvent.nullable(),
  /**
   * An active list the caller sees, for this pantry, that already has it to buy: the next list
   * does not propose it again.
   */
  inList: z.object({ id: Id, name: z.string() }).nullable(),
});
export type RestockItem = z.infer<typeof RestockItem>;

/** Expiring (0–3 days) or expired lot in `GET /pantries/:id/outlook` (frigo.md §6.3, A.6). */
export const ExpiringStatus = z.enum(["expiring", "expired"]);
export type ExpiringStatus = z.infer<typeof ExpiringStatus>;

export const ExpiringLot = z.object({
  lotId: Id,
  ingredient: z.object({ id: Id, name: z.string() }),
  quantityState: LotQuantityState,
  quantity: Quantity.nullable(),
  storage: LotStorage.nullable(),
  openedOn: isoDate.nullable(),
  expiresOn: isoDate,
  expirySource: LotExpirySource,
  status: ExpiringStatus,
  /** 0 = today, 1..3 = in N days, < 0 = expired N days ago. */
  daysLeft: z.int(),
});
export type ExpiringLot = z.infer<typeof ExpiringLot>;

/** GET /pantries/:id/outlook (frigo.md A.6): staples, «Da ricomprare» and «In scadenza»; estimates come later. */
export const PantryOutlook = z.object({
  pantryId: Id,
  staples: z.array(PantryStaple),
  restock: z.array(RestockItem),
  expiring: z.array(ExpiringLot),
});
export type PantryOutlook = z.infer<typeof PantryOutlook>;
