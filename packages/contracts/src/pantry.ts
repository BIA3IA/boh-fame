import { z } from "zod";
import { Ownership } from "./houses.ts";
import { Id, Limits, Quantity, Timestamp } from "./primitives.ts";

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
  expiresOn: isoDate.nullable(),
  /** Expiry date already passed: not counted until the user updates it (spec §10.2). */
  expired: z.boolean(),
  note: z.string().nullable(),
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

function checkLot(v: { quantityState: LotQuantityState; quantity: Quantity | null }, ctx: z.RefinementCtx) {
  if (v.quantityState === "known") {
    if (!v.quantity) ctx.addIssue({ code: "custom", path: ["quantity"], message: "Indica la quantità" });
    else if (Number(v.quantity.value) <= 0) ctx.addIssue({ code: "custom", path: ["quantity"], message: "La quantità deve essere maggiore di zero" });
  } else if (v.quantity) {
    ctx.addIssue({ code: "custom", path: ["quantity"], message: "Una quantità ignota o assente non ha valore numerico" });
  }
}

export const PantryLotCreate = z.object({ ingredientId: Id, ...lotFields }).superRefine(checkLot);
export type PantryLotCreate = z.input<typeof PantryLotCreate>;

export const PantryLotPatch = z.object({ expectedVersion: z.int().nonnegative(), ...lotFields }).superRefine(checkLot);
export type PantryLotPatch = z.input<typeof PantryLotPatch>;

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

const positive = (q: { value: string }) => Number(q.value) > 0;

/**
 * POST /pantries/:id/inventory-events (spec §10.5, frigo.md §4): a fact the
 * user confirmed. Atomic and idempotent by operationId (AC-34, spec §21.5).
 * Corrections are not sent here: the lot routes write them (frigo.md A.2).
 */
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
  expiresOn: isoDate.nullable().optional(),
});
export type PurchaseAdjustment = z.infer<typeof PurchaseAdjustment>;

export const PurchaseAdjustments = z
  .array(PurchaseAdjustment)
  .min(1)
  .max(150)
  .refine((a) => a.every((x) => (x.quantity === null || positive(x.quantity)) && (!x.packageQuantity || positive(x.packageQuantity))), "Le quantità devono essere positive");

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
