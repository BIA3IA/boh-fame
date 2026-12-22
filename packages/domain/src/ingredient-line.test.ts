import { describe, expect, it } from "vitest";
import { normalizeIngredientName, parseIngredientLine } from "./ingredient-line.ts";

const q = (raw: string) => {
  const p = parseIngredientLine(raw);
  return [p.quantityKind, p.quantityMin, p.quantityMax, p.unit, p.unitText, p.name, p.preparationNote, p.optional];
};

describe("parseIngredientLine", () => {
  it.each([
    ["250 g di pomodorini datterini, lavati", ["exact", "250", "250", "g", null, "pomodorini datterini", "lavati", false]],
    ["1,5 kg di patate", ["exact", "1.5", "1.5", "kg", null, "patate", null, false]],
    ["1.000 g farina 00", ["exact", "1000", "1000", "g", null, "farina 00", null, false]],
    ["Latte intero 500 g", ["exact", "500", "500", "g", null, "Latte intero", null, false]],
    ["Zafferano in pistilli 1 cucchiaino", ["exact", "1", "1", null, "cucchiaino", "Zafferano in pistilli", null, false]],
    ["Cipolle dorate ½", ["exact", "0.5", "0.5", "piece", null, "Cipolle dorate", null, false]],
    ["Farina 00 200–250 g (setacciata)", ["range", "200", "250", "g", null, "Farina 00", "setacciata", false]],
    ["Amido di mais 20 g, maizena", ["exact", "20", "20", "g", null, "Amido di mais", "maizena", false]],
    ["Farina tipo 1", ["unspecified", null, null, null, null, "Farina tipo 1", null, false]],
    ["Panna (confezione da 250 ml)", ["unspecified", null, null, null, null, "Panna", "confezione da 250 ml", false]],
    ["200-250 g di farina", ["range", "200", "250", "g", null, "farina", null, false]],
    ["200–250 g di farina", ["range", "200", "250", "g", null, "farina", null, false]],
    ["da 200 a 250 g di farina", ["range", "200", "250", "g", null, "farina", null, false]],
    ["2 o 3 patate", ["range", "2", "3", "piece", null, "patate", null, false]],
    ["½ cipolla", ["exact", "0.5", "0.5", "piece", null, "cipolla", null, false]],
    ["1 ½ cucchiaio di zucchero", ["exact", "1.5", "1.5", null, "cucchiaio", "zucchero", null, false]],
    ["2 1/2 tazze di farina", ["exact", "2.5", "2.5", null, "tazza", "farina", null, false]],
    ["2 e 1/2 cucchiai di olio", ["exact", "2.5", "2.5", null, "cucchiaio", "olio", null, false]],
    ["due e mezzo cucchiai di olio", ["exact", "2.5", "2.5", null, "cucchiaio", "olio", null, false]],
    ["latte 1 1/2 l", ["exact", "1.5", "1.5", "l", null, "latte", null, false]],
    ["farina tipo 1 1/2 kg", ["exact", "0.5", "0.5", "kg", null, "farina tipo 1", null, false]],
    ["3/4 di litro di latte", ["exact", "0.75", "0.75", "l", null, "latte", null, false]],
    ["2 uova", ["exact", "2", "2", "piece", null, "uova", null, false]],
    ["un uovo", ["exact", "1", "1", "piece", null, "uovo", null, false]],
    ["mezzo limone", ["exact", "0.5", "0.5", "piece", null, "limone", null, false]],
    ["2 spicchi d'aglio", ["exact", "2", "2", null, "spicchio", "aglio", null, false]],
    ["3 cucchiai di olio extravergine d’oliva", ["exact", "3", "3", null, "cucchiaio", "olio extravergine d'oliva", null, false]],
    ["Sale q.b.", ["to_taste", null, null, null, null, "Sale", null, false]],
    ["q.b. di pepe nero", ["to_taste", null, null, null, null, "pepe nero", null, false]],
    ["Parmigiano quanto basta", ["to_taste", null, null, null, null, "Parmigiano", null, false]],
    ["Olio per friggere", ["unspecified", null, null, null, null, "Olio per friggere", null, false]],
    ["1 bustina di lievito (16 g)", ["exact", "16", "16", "g", null, "lievito", null, false]],
    ["1 bustina da 16 g di lievito per dolci", ["exact", "16", "16", "g", null, "lievito per dolci", null, false]],
    ["4 noci", ["exact", "4", "4", "piece", null, "noci", null, false]],
    ["1 noce di burro", ["exact", "1", "1", null, "noce", "burro", null, false]],
    ["2 dl di panna", ["exact", "200", "200", "ml", null, "panna", null, false]],
    ["50 g di pinoli (facoltativo)", ["exact", "50", "50", "g", null, "pinoli", null, true]],
    ["3 uova (medie)", ["exact", "3", "3", "piece", null, "uova", "medie", false]],
    ["- 100 gr. di burro, morbido", ["exact", "100", "100", "g", null, "burro", "morbido", false]],
  ])("%s", (raw, expected) => {
    expect(q(raw)).toEqual(expected);
  });

  it("keeps the raw text verbatim (spaces normalized)", () => {
    expect(parseIngredientLine("  2  uova ").rawText).toBe("2 uova");
  });

  it("never turns q.b. into zero", () => {
    const p = parseIngredientLine("sale q.b.");
    expect(p.quantityMin).toBeNull();
    expect(p.quantityMax).toBeNull();
  });
});

describe("normalizeIngredientName", () => {
  it("lowercases, normalizes apostrophes and drops articles", () => {
    expect(normalizeIngredientName("L’Olio  extravergine d’oliva")).toBe("olio extravergine d'oliva");
    expect(normalizeIngredientName("le uova.")).toBe("uova");
    expect(normalizeIngredientName("latte")).toBe("latte");
    expect(normalizeIngredientName("lievito")).toBe("lievito");
    expect(normalizeIngredientName("l'aglio")).toBe("aglio");
  });
});
