/**
 * The links typed in «Importa» and not sent yet, kept for this tab: going to Settings for an AI
 * key and back (docs/algoritmi/chiavi-ai.md §4) must not lose them. One account's own.
 */
const KEY = "boh:link-da-importare";

export function readPastedLinks(owner: string | undefined): string {
  if (!owner) return "";
  try {
    const kept = JSON.parse(window.sessionStorage.getItem(KEY) ?? "null") as { owner?: unknown; text?: unknown } | null;
    return kept?.owner === owner && typeof kept.text === "string" ? kept.text : "";
  } catch {
    return "";
  }
}

export function keepPastedLinks(owner: string | undefined, text: string): void {
  try {
    if (owner && text) window.sessionStorage.setItem(KEY, JSON.stringify({ owner, text }));
    else window.sessionStorage.removeItem(KEY);
  } catch {
    // No storage (private mode): the field still works, it just starts empty.
  }
}
