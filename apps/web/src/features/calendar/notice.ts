import { ApiError } from "../../lib/api.ts";

/**
 * A line at the top of a panel or of the week: what happened, or what went wrong (§13.6). An
 * action, when there is one, is a button next to it: «Toglili» (§4.4); `undo` is «Annulla».
 */
export type PanelNotice = { tone: "success" | "error"; text: string; action?: { label: string; run: () => void }; undo?: () => void };

export function noticeOf(err: unknown): PanelNotice {
  if (err instanceof ApiError) {
    if (err.code === "NETWORK") return { tone: "error", text: "Non salvato: sei senza rete. Riprova." };
    if (err.code === "VERSION_CONFLICT") return { tone: "error", text: "Questo pasto è appena cambiato: lo abbiamo ricaricato, controlla e riprova." };
    return { tone: "error", text: err.message };
  }
  return { tone: "error", text: "Non salvato. Riprova tra poco." };
}
