import { z } from "zod";

/** Opaque UUID identifiers (spec §19.1). */
export const Id = z.uuid();
export type Id = z.infer<typeof Id>;

/** ISO 8601 UTC timestamp. */
export const Timestamp = z.iso.datetime({ offset: true });

/**
 * Decimal quantities travel as strings so they never pass through binary floats
 * (spec §19.1, §20.1). Italian comma decimals are parsed elsewhere, never here.
 */
export const DecimalString = z
  .string()
  .regex(/^\d{1,14}(\.\d{1,6})?$/, "Quantità decimale non valida");
export type DecimalString = z.infer<typeof DecimalString>;

export const Currency = z.enum(["EUR"]);
export type Currency = z.infer<typeof Currency>;

/** Money is always integer cents with an explicit currency. Never a float. */
export const Money = z.object({
  amountCents: z.int().nonnegative(),
  currency: Currency,
});
export type Money = z.infer<typeof Money>;

/** Base and display units (spec §9.3). Mass and volume are never interchangeable. */
export const Unit = z.enum(["mg", "g", "kg", "ml", "cl", "l", "piece"]);
export type Unit = z.infer<typeof Unit>;

export const Dimension = z.enum(["mass", "volume", "count"]);
export type Dimension = z.infer<typeof Dimension>;

export const Quantity = z.object({
  value: DecimalString,
  unit: Unit,
});
export type Quantity = z.infer<typeof Quantity>;

/** Where a number comes from. Every economic figure must say it (spec §1.3). */
export const DataSourceType = z.enum(["provider", "manual", "reference_estimate", "demo"]);
export type DataSourceType = z.infer<typeof DataSourceType>;

/** Provenance status of a normalized field (spec §8.4). */
export const ResolutionStatus = z.enum(["confirmed", "inferred", "unresolved"]);
export type ResolutionStatus = z.infer<typeof ResolutionStatus>;

/** String limits from spec §23.4. */
export const Limits = {
  title: 160,
  personalNote: 2000,
  roomName: 80,
  memberName: 40,
  url: 2048,
  pantryName: 80,
} as const;

/**
 * A room or house link: at least 128 bits, base64url (spec §23.2). Only its hash is stored.
 * Here and not in rooms.ts: pantries and lists import houses, which imports it, and rooms
 * imports pantries, so taking it from rooms would make an import cycle.
 */
export const InviteToken = z.string().regex(/^[A-Za-z0-9_-]{22,128}$/, "Invito non valido");
