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
 * POST /pantries/:id/inventory-events (spec §10.5): purchase or consumption
 * confirmed by the user. Atomic and idempotent by operationId (AC-34).
 */
export const InventoryEventCreate = z.object({
  operationId: z.string().trim().min(8).max(128),
  type: z.enum(["purchase", "consumption"]),
  adjustments: z
    .array(z.object({ ingredientId: Id, quantity: Quantity }))
    .min(1)
    .max(80)
    .refine((a) => a.every((x) => Number(x.quantity.value) > 0), "Le quantità devono essere positive"),
});
export type InventoryEventCreate = z.input<typeof InventoryEventCreate>;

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
