/**
 * «Fai una lista» (docs/algoritmi/spesa.md §3.6): a line written by hand doesn't repeat another row.
 * A recipe row and a «Da ricomprare» row of the same food both stay: each is a need of its own.
 */

/** How two names are compared: case and spaces aside. */
export const sameNameKey = (name: string): string => name.normalize("NFC").trim().replace(/\s+/g, " ").toLocaleLowerCase("it-IT");

/** Lines written by hand, without those equal to another row or to an earlier line. */
export function freeLinesToAdd(lines: readonly string[], otherNames: readonly string[]): string[] {
  const seen = new Set(otherNames.map(sameNameKey));
  const out: string[] = [];
  for (const line of lines) {
    const text = line.trim().replace(/\s+/g, " ");
    const key = sameNameKey(text);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(text);
  }
  return out;
}
