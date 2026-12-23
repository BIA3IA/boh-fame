import type { Allergen, DeclaredAllergens, Quantity, Unit } from "@boh/contracts";
import { ALLERGEN_KEYS } from "@boh/contracts";
import { D, toDecimalString } from "../decimal.ts";
import { allergensInName } from "../dietary/allergens.ts";
import { compareBase, toBase } from "../quantity.ts";

/**
 * What a scanned product tells us, read with fixed rules
 * (`docs/algoritmi/codice-a-barre.md` §4.1 and §7). Pure: no I/O.
 */

/**
 * Every way of writing the same code, from its single form (`parseBarcode`): a shop's file may have
 * a UPC-A as 12 digits or as 13, an EAN-8 padded with zeros. A code of another length is itself.
 */
export function gtinForms(gtin: string): string[] {
  const forms = new Set([gtin]);
  if (gtin.length <= 14) {
    const long = gtin.padStart(14, "0");
    for (const length of [13, 12]) if (long.startsWith("0".repeat(14 - length))) forms.add(long.slice(14 - length));
    forms.add(long);
  }
  return [...forms];
}

/** Open Food Facts' allergen tags, by their canonical English name, and the nuts and cereals people write alone. */
const OFF_ALLERGENS: Readonly<Record<string, Allergen>> = {
  gluten: "glutine",
  wheat: "glutine",
  rye: "glutine",
  barley: "glutine",
  oat: "glutine",
  oats: "glutine",
  spelt: "glutine",
  kamut: "glutine",
  milk: "latte",
  lactose: "latte",
  eggs: "uova",
  egg: "uova",
  nuts: "frutta_a_guscio",
  nut: "frutta_a_guscio",
  almond: "frutta_a_guscio",
  almonds: "frutta_a_guscio",
  hazelnut: "frutta_a_guscio",
  hazelnuts: "frutta_a_guscio",
  walnut: "frutta_a_guscio",
  walnuts: "frutta_a_guscio",
  cashew: "frutta_a_guscio",
  "cashew-nut": "frutta_a_guscio",
  "cashew-nuts": "frutta_a_guscio",
  cashews: "frutta_a_guscio",
  pecan: "frutta_a_guscio",
  pecans: "frutta_a_guscio",
  "pecan-nut": "frutta_a_guscio",
  "pecan-nuts": "frutta_a_guscio",
  "brazil-nut": "frutta_a_guscio",
  "brazil-nuts": "frutta_a_guscio",
  pistachio: "frutta_a_guscio",
  "pistachio-nut": "frutta_a_guscio",
  "pistachio-nuts": "frutta_a_guscio",
  pistachios: "frutta_a_guscio",
  macadamia: "frutta_a_guscio",
  "macadamia-nut": "frutta_a_guscio",
  "macadamia-nuts": "frutta_a_guscio",
  peanut: "arachidi",
  peanuts: "arachidi",
  soybean: "soia",
  soybeans: "soia",
  soy: "soia",
  soya: "soia",
  fish: "pesce",
  crustacean: "crostacei",
  crustaceans: "crostacei",
  mollusc: "molluschi",
  molluscs: "molluschi",
  celery: "sedano",
  mustard: "senape",
  "sesame-seed": "sesamo",
  "sesame-seeds": "sesamo",
  sesame: "sesamo",
  "sulphur-dioxide-and-sulphites": "solfiti",
  sulphite: "solfiti",
  sulphites: "solfiti",
  lupin: "lupini",
};

/** `complete` is false when a tag says something we can't read: it may be any allergen. */
function allergensOfTags(tags: readonly string[]): { found: Set<Allergen>; complete: boolean } {
  const found = new Set<Allergen>();
  let complete = true;
  for (const tag of tags) {
    const [, lang, text] = /^(?:([a-z]{2,3}):)?(.*)$/.exec(tag.trim().toLowerCase()) ?? [];
    if (!text || text === "none") continue;
    const known = Object.hasOwn(OFF_ALLERGENS, text) ? OFF_ALLERGENS[text] : undefined;
    if (known) {
      found.add(known);
      continue;
    }
    // Written by hand in Italian («it:nocciole»): the words of the catalogue. They only ever add.
    const words = lang === "en" ? [] : allergensInName(text.replaceAll("-", " ")).contains;
    for (const a of words) found.add(a);
    // In another language an Italian-looking word may be half of what it says.
    if (words.length === 0 || (lang !== undefined && lang !== "it")) complete = false;
  }
  return { found, complete };
}

const inOrder = (found: ReadonlySet<Allergen>): Allergen[] => ALLERGEN_KEYS.filter((a) => found.has(a));

/** The tags of a product as our allergens. Two empty lists mean that nobody declared any, never «senza». */
export function offAllergens(allergens: readonly string[], traces: readonly string[]): DeclaredAllergens {
  const contains = allergensOfTags(allergens);
  const mayContain = allergensOfTags(traces);
  for (const a of contains.found) mayContain.found.delete(a);
  return { contains: inOrder(contains.found), mayContain: inOrder(mayContain.found), incomplete: !contains.complete || !mayContain.complete };
}

/**
 * What the label declares and the food does not have: that food is not proposed, nor remembered.
 * Traces don't count: half the shelf has some, and the lot keeps them anyway. A food nobody has
 * reviewed yet (`null`) can't be compared: it stays «da controllare».
 */
export function undeclaredByFood(declared: DeclaredAllergens | null, food: readonly Allergen[] | null): Allergen[] {
  if (!declared || !food) return [];
  return declared.contains.filter((a) => !food.includes(a));
}

const OFF_UNITS: Readonly<Record<string, Unit>> = { g: "g", kg: "kg", ml: "ml", cl: "cl", l: "l" };

/** Their quantity, only when it is a positive number in a unit we know. Never read from the free text. */
export function offQuantity(amount: unknown, unit: unknown): Quantity | null {
  const known = typeof unit === "string" ? unit.trim().toLowerCase() : "";
  if (!Object.hasOwn(OFF_UNITS, known)) return null;
  const text = typeof amount === "number" ? String(amount) : typeof amount === "string" ? amount.trim() : "";
  if (!/^\d+(\.\d+)?$/.test(text)) return null;
  const value = new D(text).toDecimalPlaces(6);
  if (!value.isPositive() || value.isZero() || value.gte("1e8")) return null;
  return { value: toDecimalString(value), unit: OFF_UNITS[known]! };
}

/** Two packages known to be of different sizes. Unknown, or not comparable: we can't say, so no. */
export function packageDiffers(a: Quantity | null, b: Quantity | null): boolean {
  if (!a || !b) return false;
  const [x, y] = [toBase(a), toBase(b)];
  return x.dimension === y.dimension && compareBase(x, y) !== 0;
}
