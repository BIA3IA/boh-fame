import type { SignInOutcome } from "@boh/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../../lib/api.ts";
import { meQuery, metaQuery } from "../../lib/queries.ts";

/** Shown until /meta answers; the server's OIDC_NAME wins (default "PocketID"). */
export const DEFAULT_PROVIDER_NAME = "PocketID";

/**
 * Where "Accedi con PocketID" points. A plain navigation, not fetch: the API
 * answers with a redirect to the provider and keeps every token server-side.
 */
export function signInHref(returnTo: string): string {
  return `/api/v1/auth/oidc/start?returnTo=${encodeURIComponent(returnTo)}`;
}

/** The sign-in provider's name, for "Accedi con …" and the messages around it. */
export function useProviderName(): string {
  const meta = useQuery(metaQuery);
  return meta.data?.auth.name || DEFAULT_PROVIDER_NAME;
}

/** The page to come back to after sign-in, without a stale `?accesso=`. */
export function currentReturnTo(location: { pathname: string; search: string }): string {
  const params = new URLSearchParams(location.search);
  params.delete("accesso");
  const qs = params.toString();
  return `${location.pathname}${qs ? `?${qs}` : ""}`;
}

export type AccountState =
  | { status: "loading" }
  | { status: "unavailable" }
  /** `guestSession`: this browser already has a guest session, which may hold data saved before accounts. */
  | { status: "signed-out"; guestSession: boolean }
  | { status: "signed-in"; email: string | null };

/** What the account UI needs to know: is sign-in configured, and who is here. */
export function useAccount(): AccountState {
  const meta = useQuery(metaQuery);
  const me = useQuery(meQuery);
  if (me.data && me.data.kind !== "guest") return { status: "signed-in", email: me.data.account?.email ?? null };
  if (meta.isPending || me.isPending) return { status: "loading" };
  if (!meta.data?.auth.enabled) return { status: "unavailable" };
  return { status: "signed-out", guestSession: Boolean(me.data) };
}

/**
 * Whether this browser may use the account-only features (pantries, lists,
 * own recipes, favorites, history): "visitor" covers guests and visitors
 * without a session. See docs/decisions.md, «Cosa serve l'account».
 */
export type Access = "loading" | "account" | "visitor";

export function useAccess(): Access {
  const me = useQuery(meQuery);
  if (me.isPending) return "loading";
  return me.data && me.data.kind !== "guest" ? "account" : "visitor";
}

/** Logs this browser out; everything cached belonged to the old session. */
export function useLogout() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api<void>("/auth/logout", { method: "POST" }),
    // Refetch rather than clear, so mounted pages re-render as a fresh visitor.
    onSuccess: () => qc.resetQueries(),
  });
}

/** Plain-Italian text for each `?accesso=` outcome, given the provider's name. */
export const SIGN_IN_MESSAGES: Record<SignInOutcome, { tone: "success" | "info" | "error"; text: (name: string) => string }> = {
  ok: { tone: "success", text: (name) => `Fatto, sei dentro. Ritrovi le tue cose su ogni dispositivo in cui accedi con ${name}.` },
  annullato: { tone: "info", text: () => "Accesso annullato: nessun problema, puoi continuare come ospite." },
  scaduto: {
    tone: "error",
    text: (name) => `L'accesso ha impiegato troppo o è partito da un'altra finestra. Riprova da qui con «Accedi con ${name}».`,
  },
  "non-verificato": {
    tone: "error",
    text: (name) =>
      `${name} non ci conferma un indirizzo email verificato, e qui serve per sapere chi è ammesso. Chiedi a chi gestisce Boh, fame. di verificarlo e riprova.`,
  },
  "non-ammesso": {
    tone: "error",
    text: (name) => `Questo account ${name} non è tra quelli ammessi. Chiedi a chi gestisce Boh, fame. di aggiungerlo.`,
  },
  "non-configurato": {
    tone: "info",
    text: (name) => `L'accesso con ${name} non è ancora attivo su questo servizio. Puoi continuare come ospite.`,
  },
  errore: { tone: "error", text: () => "Non siamo riusciti a completare l'accesso. Riprova tra poco." },
};

export const ACCOUNT_COPY = {
  explain:
    "Accedi per usare dispense, liste della spesa, preferiti, storico e le tue ricette, e per ritrovarli su tutti i tuoi dispositivi. Ricette, proposte e gruppi restano aperti a tutti.",
  unavailable: (name: string) =>
    `L'accesso con ${name} non è attivo su questo servizio: puoi cercare ricette e giocare nei gruppi, ma dispense, liste e ricette tue restano chiuse.`,
  /**
   * Under a sign-in link, for a browser that already has a guest session. The
   * session alone does not say whether anything was saved, so the line holds
   * either way.
   */
  recover: "Se su questo browser avevi già salvato dispense, liste o ricette, dopo l'accesso le ritrovi nel tuo account.",
  notActive: (name: string) => `L'accesso con ${name} non è ancora attivo su questo servizio, quindi per ora questa parte resta chiusa.`,
} as const;
