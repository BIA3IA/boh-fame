import type { SignInOutcome } from "@boh/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../../lib/api.ts";
import { meQuery, metaQuery } from "../../lib/queries.ts";

/**
 * Where "Accedi con Google" points. A plain navigation, not fetch: the API
 * answers with a redirect to Google and keeps every token server-side.
 */
export function googleStartHref(returnTo: string): string {
  return `/api/v1/auth/google/start?returnTo=${encodeURIComponent(returnTo)}`;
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
  | { status: "signed-out"; hasGuestData: boolean }
  | { status: "signed-in"; email: string | null };

/** What the account UI needs to know: is Google configured, and who is here. */
export function useAccount(): AccountState {
  const meta = useQuery(metaQuery);
  const me = useQuery(meQuery);
  if (me.data && me.data.kind !== "guest") return { status: "signed-in", email: me.data.account?.email ?? null };
  if (meta.isPending || me.isPending) return { status: "loading" };
  if (!meta.data?.auth.google) return { status: "unavailable" };
  return { status: "signed-out", hasGuestData: Boolean(me.data) };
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

/** Plain-Italian text for each `?accesso=` outcome. */
export const SIGN_IN_MESSAGES: Record<SignInOutcome, { tone: "success" | "info" | "error"; text: string }> = {
  ok: { tone: "success", text: "Fatto, sei dentro. Ritrovi le tue cose su ogni dispositivo in cui accedi con Google." },
  annullato: { tone: "info", text: "Accesso annullato: nessun problema, puoi continuare come ospite." },
  scaduto: {
    tone: "error",
    text: "L'accesso ha impiegato troppo o è partito da un'altra finestra. Riprova da qui con «Accedi con Google».",
  },
  "non-verificato": {
    tone: "error",
    text: "Google non ci conferma che l'indirizzo email sia verificato. Verificalo nel tuo account Google e riprova.",
  },
  "non-ammesso": {
    tone: "error",
    text: "Questo account Google non è tra quelli ammessi. Chiedi a chi gestisce Boh, fame. di aggiungerlo.",
  },
  "non-configurato": {
    tone: "info",
    text: "L'accesso con Google non è ancora attivo su questo servizio. Puoi continuare come ospite.",
  },
  errore: { tone: "error", text: "Non siamo riusciti a completare l'accesso. Riprova tra poco." },
};

export const ACCOUNT_COPY = {
  explain: "Accedi per ritrovare dispense, preferiti e ricette su tutti i tuoi dispositivi. Quello che hai già salvato resta tuo.",
  unavailable: "L'accesso con Google non è attivo su questo servizio: per ora resti ospite, su questo browser.",
} as const;
