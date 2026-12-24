import { describe, expect, it } from "vitest";
import { nameWithTextAfter, parseIngredientLine } from "./ingredient-line.ts";
import { parseIngredientsText, rereadLine } from "./recipe-text.ts";

/** Amounts written after the name (alimenti.md §6.1). Lines are invented; some sites write every line like this. */

/** «name | amount unit | note»; «-» when there is none. */
function reading(text: string): string {
  const l = parseIngredientLine(text);
  const amount = l.quantityMin === null ? "-" : l.quantityMin === l.quantityMax ? l.quantityMin : `${l.quantityMin}-${l.quantityMax}`;
  return [l.name, amount === "-" ? "-" : `${amount} ${l.unit ?? l.unitText}`, l.preparationNote ?? "-"].join(" | ");
}

describe("an amount after the name", () => {
  it.each([
    // A bare count.
    ["zucchine 3", "zucchine | 3 piece | -"],
    ["Pompelmo 1", "Pompelmo | 1 piece | -"],
    ["Chiodi di garofano 4", "Chiodi di garofano | 4 piece | -"],
    ["uova 2 (circa 110 g)", "uova | 2 piece | circa 110 g"],
    ["Scorza d'arancia ½", "arancia | 0.5 piece | scorza"],
    ["limoni 1 e 1/2", "limoni | 1.5 piece | -"],
    ["cipolle di Tropea 2", "cipolle di Tropea | 2 piece | -"],
    ["Scorza di pompelmo da grattugiare 1", "pompelmo da grattugiare | 1 piece | scorza"],
    ["Baccello di vaniglia Bourbon ½", "Baccello di vaniglia Bourbon | 0.5 piece | -"],
    ["pomodorini 8-10 maturi", "pomodorini | 8-10 piece | maturi"],
    // Words after the amount that say how the food is go to the note.
    ["latte di riso 300 ml non zuccherato", "latte di riso | 300 ml | non zuccherato"],
    ["scalogno 2 spicchi tritati", "scalogno | 2 spicchio | tritati"],
    ["radice di curcuma 20 g grattugiata", "radice di curcuma | 20 g | grattugiata"],
    ["peperoncino 2 freschi", "peperoncino | 2 piece | freschi"],
    ["arancia 1 il succo", "arancia | 1 piece | il succo"],
    // A piece word that is not a unit is never lost.
    ["ginepro 1 bacca", "ginepro | 1 piece | bacca"],
    // Two spaces, as some sites write.
    ["margarina 30  g", "margarina | 30 g | -"],
    // A colour, or «secco», says which food it is: back to the name.
    ["peperone 1 giallo", "peperone giallo | 1 piece | -"],
    ["cipolla 2 rosse", "cipolla rosse | 2 piece | -"],
    ["peperoncino 1 secco", "peperoncino secco | 1 piece | -"],
  ])("«%s»", (text, expected) => {
    expect(reading(text)).toBe(expected);
  });

  it.each([
    "Farina 00", "Farina 0", "Farina tipo 1", "Farina tipo 2", "Farina di forza W 260", "Farina 1",
    "cioccolato fondente al 55%", "spaghetti n. 5", "spaghetti 5", "sedani 2", "pane 5 cereali", "coca cola 0", "vino rosso 2019",
  ])("«%s»: the number belongs to the name, so no amount is invented", (text) => {
    expect(parseIngredientLine(text)).toMatchObject({ name: text, quantityKind: "unspecified", quantityMin: null, unit: null });
  });

  it.each([
    ["Farina 00 250 g", "Farina 00 | 250 g | -"],
    ["cioccolato al 70% 80 g", "cioccolato al 70% | 80 g | -"],
    ["farina 300 g tipo 1", "farina tipo 1 | 300 g | -"],
  ])("«%s»: the name keeps its number and the amount is read", (text, expected) => {
    expect(reading(text)).toBe(expected);
  });

  it.each([
    ["zafferano 0,3", "zafferano | - | 0,3"],
    ["patate 1,5", "patate | - | 1,5"],
    ["burro 80", "burro | - | 80"],
    ["zucchero 50", "zucchero | - | 50"],
    ["riso 320", "riso | - | 320"],
    ["cacao 22", "cacao | - | 22"],
    ["cioccolato fondente 70", "cioccolato fondente | - | 70"],
    ["latte 1,5", "latte | - | 1,5"],
    ["latte ½", "latte | - | ½"],
    ["burro 80 morbido", "burro | - | 80, morbido"],
    ["burro 80 (freddo)", "burro | - | 80, freddo"],
    // Pasta shapes: the number of the shape.
    ["farfalle 65", "farfalle | - | 65"],
    ["tortiglioni 23", "tortiglioni | - | 23"],
    ["conchiglie 5", "conchiglie | - | 5"],
    // Counted foods, but too many: grams somebody forgot to write.
    ["carote 80", "carote | - | 80"],
    ["patate 500", "patate | - | 500"],
    // The powder is not the onion.
    ["cipolla in polvere 5", "cipolla in polvere | - | 5"],
  ])("«%s»: not a count, so there is no amount and the number stays in the note", (text, expected) => {
    expect(reading(text)).toBe(expected);
    expect(parseIngredientLine(text).quantityKind).toBe("unspecified");
  });

  it.each([
    ["savoiardi 1 pacco", "savoiardi | 1 pacco | -"],
    ["biscotti secchi 2 pacchetti", "biscotti secchi | 2 pacchetti | -"],
    ["fragole 1 vaschetta", "fragole | 1 vaschetta | -"],
    ["vino bianco 1 bottiglia", "vino bianco | 1 bottiglia | -"],
    ["savoiardi 1 pacco (250 g)", "savoiardi | 1 pacco | 250 g"],
    ["savoiardi 1 pacco 250 g", "savoiardi | 250 g | 1 pacco"],
  ])("«%s»: a container is the unit, never a piece of the food", (text, expected) => {
    expect(reading(text)).toBe(expected);
    expect(parseIngredientLine(text).unit).not.toBe("piece");
  });

  it("lines without an amount stay without one, and duplicates stay two lines", () => {
    const lines = parseIngredientsText("sale grosso\npeperoncino\nmentuccia\nsale grosso");
    expect(lines.map((l) => [l.name, l.quantityKind])).toEqual([
      ["sale grosso", "unspecified"], ["peperoncino", "unspecified"], ["mentuccia", "unspecified"], ["sale grosso", "unspecified"],
    ]);
  });

  it("the words after the amount can be read back with the name, unless the name was rewritten", () => {
    expect(nameWithTextAfter(parseIngredientLine("ricotta 100 g salata"))).toBeNull(); // already in the name
    expect(nameWithTextAfter(parseIngredientLine("peperoncino 2 freschi"))).toBe("peperoncino freschi");
    expect(nameWithTextAfter(parseIngredientLine("lime 2 il succo"))).toBeNull(); // never says which food it is
    expect(nameWithTextAfter(parseIngredientLine("pomodori 300 g grandi e pelati"))).toBe("pomodori pelati");
    expect(nameWithTextAfter({ rawText: "peperoncino 2 freschi", name: "peperoncino dolce" })).toBeNull();
  });
});

describe("rereadLine: the amount of a line saved without it", () => {
  /** As the reader before this change saved the line. */
  const saved = (rawText: string, name = rawText, preparationNote: string | null = null) => ({
    rawText, name, preparationNote, quantityKind: "unspecified" as const, quantityMin: null, quantityMax: null, unit: null, unitText: null, scaling: "to_taste" as const,
  });

  it("reads amount, name and note, and the line scales again; a second run finds nothing", () => {
    const now = rereadLine(saved("zucchine 3"));
    expect(now).toEqual({ name: "zucchine", quantityKind: "exact", quantityMin: "3", quantityMax: "3", unit: "piece", unitText: null, preparationNote: null, scaling: "linear" });
    expect(rereadLine({ rawText: "zucchine 3", ...now! })).toBeNull();
    const stray = rereadLine(saved("zafferano 0,3", "zafferano 0", "3"));
    expect(stray).toMatchObject({ name: "zafferano", preparationNote: "0,3", quantityKind: "unspecified", quantityMin: null });
    expect(rereadLine({ rawText: "zafferano 0,3", ...stray! })).toBeNull();
  });

  it("knows the older reading of a citrus part, saved whole as the name", () => {
    expect(rereadLine(saved("Scorza di pompelmo 2"))).toMatchObject({ name: "pompelmo", quantityMin: "2", unit: "piece", preparationNote: "scorza" });
    expect(rereadLine(saved("Scorza di pompelmo (non trattata) ½", "Scorza di pompelmo ½", "non trattata"))).toMatchObject({ name: "pompelmo", quantityMin: "0.5", preparationNote: "scorza, non trattata" });
    expect(rereadLine(saved("Scorza di pompelmo 2", "pompelmo 2", "scorza"))).toMatchObject({ name: "pompelmo", quantityMin: "2" });
  });

  it("a number that is not a count leaves the name, without an amount", () => {
    const now = rereadLine(saved("burro 80"));
    expect(now).toMatchObject({ name: "burro", preparationNote: "80", quantityKind: "unspecified", quantityMin: null, unit: null, scaling: "to_taste" });
    expect(rereadLine({ rawText: "burro 80", ...now! })).toBeNull();
    for (const text of ["farfalle 65", "zucchero 50", "latte 1,5"]) expect(rereadLine(saved(text))?.quantityMin ?? null, text).toBeNull();
    expect(rereadLine(saved("savoiardi 1 pacco"))).toMatchObject({ name: "savoiardi", quantityMin: "1", unit: null, unitText: "pacco" });
  });

  it("leaves a line that says the same today", () => {
    for (const text of ["sale grosso", "Farina 00", "pane 5 cereali"]) expect(rereadLine(saved(text)), text).toBeNull();
  });

  it("leaves a line somebody changed: any value the old reader would not have written", () => {
    const line = saved("zucchine 3");
    expect(rereadLine({ ...line, name: "zucchine" })).toBeNull();
    expect(rereadLine({ ...line, preparationNote: "a dadini" })).toBeNull();
    expect(rereadLine({ ...line, scaling: "fixed" })).toBeNull();
    expect(rereadLine({ ...line, quantityKind: "to_taste" })).toBeNull();
    expect(rereadLine({ ...line, quantityKind: "exact", quantityMin: "2", quantityMax: "2", unit: "piece", scaling: "linear" })).toBeNull();
  });

  it("corrects «qualche foglia di…» and the weight of each piece left in the name (24/12/2026)", () => {
    expect(rereadLine(saved("qualche foglia di basilico"))).toMatchObject({ name: "basilico", quantityKind: "to_taste", quantityMin: null });
    const pieces = (rawText: string, name: string, n: string) => ({ rawText, name, preparationNote: null, quantityKind: "exact" as const, quantityMin: n, quantityMax: n, unit: "piece" as const, unitText: null, scaling: "linear" as const });
    const now = rereadLine(pieces("1 cotechino da 500 g", "cotechino da 500 g", "1"));
    expect(now).toMatchObject({ name: "cotechino", quantityMin: "500", unit: "g" });
    expect(rereadLine({ rawText: "1 cotechino da 500 g", ...now! })).toBeNull();
    expect(rereadLine(pieces("4 uova da 60 g", "uova da 60 g", "4"))).toMatchObject({ name: "uova", quantityMin: "4", unit: "piece" });
    // Somebody wrote another amount, or the name: it stays
    expect(rereadLine(pieces("1 cotechino da 500 g", "cotechino da 500 g", "2"))).toBeNull();
    expect(rereadLine(pieces("1 cotechino da 500 g", "cotechino", "1"))).toBeNull();
  });
});
