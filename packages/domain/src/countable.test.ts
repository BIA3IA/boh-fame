import { describe, expect, it } from "vitest";
import conversionsFile from "../../db/seed-data/unit-conversions.json" with { type: "json" };
import seedFile from "../../db/seed-data/ingredients.json" with { type: "json" };
import { COUNTABLE_FOODS, COUNTABLE_VARIETIES, isCountableFood } from "./countable.ts";
import { normalizeIngredientName, parseIngredientLine } from "./ingredient-line.ts";

/** The reader's list of counted foods against the catalogue of the seed (alimenti.md §6.1). */

interface SeedFood { key: string; name: string; plural?: string; dimension: string; aliases: string[]; regional?: string[]; abbreviations?: string[]; varieties?: string[] }
const foods = seedFile as SeedFood[];
const pieces = new Set((conversionsFile as Array<{ ingredient: string; from: string; to: string }>).filter((c) => c.from === "piece" || c.to === "piece").map((c) => c.ingredient));
/** They have a weight per piece only because shops sell pots and bunches: «basilico 5» is more likely five leaves. */
const HERBS = ["basilico", "prezzemolo", "menta", "aneto", "erba-cipollina", "coriandolo", "rosmarino", "salvia", "timo", "maggiorana", "dragoncello"];
const counted = foods.filter((f) => (f.dimension === "count" || pieces.has(f.key)) && !HERBS.includes(f.key));
const namesOf = (f: SeedFood) => [f.name, f.plural, ...f.aliases, ...(f.regional ?? []), ...(f.abbreviations ?? [])].filter((n): n is string => !!n).map(normalizeIngredientName);

/** Names of counted foods that are not whole pieces, or are too vague: a number after them is not a count. */
const NOT_COUNTED = ["anice", "bufala", "chicchi di melagrana", "chiodi di garofano in polvere", "chiodi di garofano macinati", "cime di broccolo", "polpa di ananas", "the"];

describe("the foods a bare number counts", () => {
  it("are the names of the seed foods that are counted or have a weight per piece", () => {
    const names = new Set(counted.flatMap(namesOf));
    expect([...COUNTABLE_FOODS].sort()).toEqual([...names].filter((n) => !NOT_COUNTED.includes(n)).sort());
    expect([...COUNTABLE_VARIETIES].sort()).toEqual([...new Set(counted.flatMap((f) => f.varieties ?? []).map((v) => v.toLowerCase()))].sort());
  });

  it("no name of any other food is counted, whatever the number: all pasta shapes included", () => {
    const allowed = new Set(counted.flatMap(namesOf));
    const wrong: string[] = [];
    for (const name of foods.filter((f) => !counted.includes(f)).flatMap(namesOf)) {
      if (allowed.has(name)) continue; // «peperoncino» is also the fresh one
      for (const n of ["2", "5", "23", "65", "½", "1,5"]) {
        const l = parseIngredientLine(`${name} ${n}`);
        if (l.quantityKind !== "unspecified" || l.unit !== null) wrong.push(l.rawText);
      }
    }
    expect(wrong).toEqual([]);
  });

  it("knows sizes, colours and places, not other products", () => {
    for (const n of ["cipolle di tropea", "peperoni gialli grandi", "uova medie", "patate viola", "tuorli di uovo"]) expect(isCountableFood(n), n).toBe(true);
    for (const n of ["cipolla in polvere", "pomodori secchi", "succo di limone", "burro", "aglio in polvere", ""]) expect(isCountableFood(n), n).toBe(false);
  });
});
