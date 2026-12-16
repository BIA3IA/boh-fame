import { z } from "zod";
import { Id, Limits, Timestamp } from "./primitives.ts";

export const PantrySummary = z.object({
  id: Id,
  name: z.string().min(1).max(Limits.pantryName),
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
