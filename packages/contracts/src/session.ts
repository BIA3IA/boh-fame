import { z } from "zod";
import { Id, Timestamp } from "./primitives.ts";

export const PrincipalKind = z.enum(["guest", "account", "operator"]);
export type PrincipalKind = z.infer<typeof PrincipalKind>;

export const Theme = z.enum(["system", "dark", "light"]);
export type Theme = z.infer<typeof Theme>;

export const Preferences = z.object({
  locale: z.enum(["it-IT"]),
  theme: Theme,
  version: z.int().nonnegative(),
});
export type Preferences = z.infer<typeof Preferences>;

export const PreferencesPatch = z.object({
  theme: Theme.optional(),
  expectedVersion: z.int().nonnegative(),
});
export type PreferencesPatch = z.infer<typeof PreferencesPatch>;

/** GET /me — never contains the session token (spec §20.2). */
export const Me = z.object({
  principalId: Id,
  kind: PrincipalKind,
  expiresAt: Timestamp,
  preferences: Preferences,
});
export type Me = z.infer<typeof Me>;
