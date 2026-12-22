/**
 * The links typed in «Importa» and not sent yet, kept for this tab: going to Settings for an AI
 * key and back (docs/algoritmi/chiavi-ai.md §4) must not lose them. One account's own.
 */
const KEY = "boh:link-da-importare";

export type PastedLinks = { link: string; batch: string };
const NONE: PastedLinks = { link: "", batch: "" };

export function readPastedLinks(owner: string | undefined): PastedLinks {
  if (!owner) return NONE;
  try {
    const kept = JSON.parse(window.sessionStorage.getItem(KEY) ?? "null") as Partial<PastedLinks & { owner: string }> | null;
    if (!kept || kept.owner !== owner) return NONE;
    return { link: typeof kept.link === "string" ? kept.link : "", batch: typeof kept.batch === "string" ? kept.batch : "" };
  } catch {
    return NONE;
  }
}

export function keepPastedLinks(owner: string | undefined, { link, batch }: PastedLinks): void {
  try {
    if (owner && (link || batch)) window.sessionStorage.setItem(KEY, JSON.stringify({ owner, link, batch }));
    else window.sessionStorage.removeItem(KEY);
  } catch {
    // No storage (private mode): the fields still work, they just start empty.
  }
}
