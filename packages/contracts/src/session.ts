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

/** Stored per identity. PocketID is the only provider (docs/decisions.md, "Accesso con PocketID"). */
export const AuthProvider = z.enum(["pocketid"]);
export type AuthProvider = z.infer<typeof AuthProvider>;

/** The identity an account signs in with. Never a token (spec §23.1). */
export const AccountInfo = z.object({
  provider: AuthProvider,
  /** Verified email, shown as "Accesso come …"; null if the provider gave none. */
  email: z.string().nullable(),
});
export type AccountInfo = z.infer<typeof AccountInfo>;

/** GET /me — never contains the session token (spec §20.2). */
export const Me = z.object({
  principalId: Id,
  kind: PrincipalKind,
  /** When this browser's session ends if unused (each visit renews it). */
  expiresAt: Timestamp,
  /** null for guests. */
  account: AccountInfo.nullable(),
  preferences: Preferences,
  /** The cook page may ask for recorded steps (docs/algoritmi/voce-cucina.md). Never true for a guest. */
  personalVoice: z.boolean(),
});
export type Me = z.infer<typeof Me>;

/**
 * Outcome of a sign-in, passed back to the site as `?accesso=<code>` after the
 * provider redirect (the API never renders pages). The UI turns it into Italian.
 */
export const SignInOutcome = z.enum(["ok", "annullato", "scaduto", "non-verificato", "non-ammesso", "non-configurato", "errore"]);
export type SignInOutcome = z.infer<typeof SignInOutcome>;
