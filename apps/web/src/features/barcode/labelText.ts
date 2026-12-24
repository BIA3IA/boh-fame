import { ALLERGEN_LABELS, type Allergen, type DeclaredAllergens } from "@boh/contracts";

const list = new Intl.ListFormat("it-IT", { type: "conjunction" });
export const allergenNames = (a: readonly Allergen[]) => list.format(a.map((x) => ALLERGEN_LABELS[x].toLowerCase()));

/** What a label says of allergens, in one sentence. An empty or unread list is never «senza» (codice-a-barre.md §4.1). */
export function labelText(d: DeclaredAllergens, source: string): string {
  const said = [d.contains.length ? `dichiara ${allergenNames(d.contains)}` : null, d.mayContain.length ? `può contenere ${allergenNames(d.mayContain)}` : null].filter((x) => x !== null);
  if (d.incomplete) return `${said.length ? `Secondo ${source} ${said.join("; ")}, ma` : `Su ${source}`} una parte degli allergeni non la sappiamo leggere: controlla l'etichetta.`;
  if (said.length === 0) return `${source} non dichiara allergeni: controlla l'etichetta.`;
  return `Secondo ${source} ${said.join("; ")}. Controlla comunque l'etichetta.`;
}
