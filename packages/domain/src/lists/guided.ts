/**
 * «Fai una lista» (docs/algoritmi/spesa.md §3.6): one row per food even when two sources bring it.
 */

/** How two names are compared: case and spaces aside. */
export const sameNameKey = (name: string): string => name.normalize("NFC").trim().replace(/\s+/g, " ").toLocaleLowerCase("it-IT");

/**
 * «Da ricomprare» rows that a recipe row does not already bring: the recipe row counts the
 * pantry and buys a whole package, so it stays and the other goes.
 */
export function restockNotInRecipes<T extends { content: { ingredientId: string | null } }>(restock: readonly T[], recipeIngredientIds: Iterable<string | null>): T[] {
  const taken = new Set([...recipeIngredientIds].filter((id): id is string => id !== null));
  return restock.filter((r) => r.content.ingredientId === null || !taken.has(r.content.ingredientId));
}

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
