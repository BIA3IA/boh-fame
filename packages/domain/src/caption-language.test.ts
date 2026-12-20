import { describe, expect, it } from "vitest";
import { detectLanguage, localizeIngredientLine } from "./caption-language.ts";
import { parseIngredientLine } from "./ingredient-line.ts";

// Every text below is synthetic, written for these tests.

describe("detectLanguage", () => {
  it.each([
    ["Spaghetti alle zucchine: tagliate le zucchine e cuocete la pasta per 10 minuti con olio e sale", "it"],
    ["Easy garlic pasta: boil the spaghetti, fry the garlic in olive oil and toss with the cheese", "en"],
    ["Paste cu usturoi: fierbeți pastele și prăjiți usturoiul în ulei de măsline", "ro"],
    // Without diacritics, Romanian still has its own words.
    ["Clatite rapide: amestecati ouale cu laptele si faina, apoi coaceti in tigaie", "ro"],
    // English hashtags on an Italian caption do not count.
    ["Pasta con il pomodoro fresco e il basilico #food #easyrecipe #foryou #cooking #yummy", "it"],
  ])("%s → %s", (text, expected) => {
    expect(detectLanguage(text)).toBe(expected);
  });

  it.each([null, "", "🍝🍝", "#food #fyp", "Yummy!", "Receta fácil de tortilla española con patatas y huevos"])("unknown: %s", (text) => {
    expect(detectLanguage(text)).toBeNull();
  });
});

describe("localizeIngredientLine", () => {
  it.each([
    ["2 tbsp olive oil", "en", "2 cucchiai di olive oil"],
    ["1 tablespoon of honey", "en", "1 cucchiaio di honey"],
    ["1/2 tsp salt", "en", "1/2 cucchiaino di salt"],
    ["½ tsp salt", "en", "½ cucchiaino di salt"],
    ["2 cups flour", "en", "2 tazze di flour"],
    ["a pinch of salt", "en", "1 pizzico di salt"],
    ["3 cloves garlic", "en", "3 spicchi di garlic"],
    ["8 oz cream cheese", "en", "227 g cream cheese (8 oz)"],
    ["1 lb ground beef", "en", "454 g ground beef (1 lb)"],
    ["1-2 lbs potatoes", "en", "454-907 g potatoes (1-2 lb)"],
    ["4 fl oz milk", "en", "118 ml milk (4 fl oz)"],
    ["1 lb 4 oz ground beef", "en", "567 g ground beef (1 lb 4 oz)"],
    // Under half a gram nothing honest can be written: the line stays as it is.
    ["0 oz salt", "en", "0 oz salt"],
    ["0.01 oz saffron", "en", "0.01 oz saffron"],
    ["salt to taste", "en", "salt q.b."],
    ["an onion", "en", "an onion"],
    ["a little olive oil", "en", "a little olive oil"],
    ["200 g spaghetti", "en", "200 g spaghetti"],
    ["2 linguri ulei", "ro", "2 cucchiai di ulei"],
    ["o lingură de zahăr", "ro", "1 cucchiaio di zahăr"],
    ["2 lingurițe de sare", "ro", "2 cucchiaini di sare"],
    ["1 cană de lapte", "ro", "1 tazza di lapte"],
    ["2 căni făină", "ro", "2 tazze di făină"],
    ["un praf de sare", "ro", "1 pizzico di sare"],
    ["3 căței de usturoi", "ro", "3 spicchi di usturoi"],
    ["500 gr carne tocată", "ro", "500 gr carne tocată"],
    ["2 buc ouă", "ro", "2 ouă"],
    ["piper după gust", "ro", "piper q.b."],
    // Italian and unknown lines are never touched.
    ["2 tbsp olive oil", "it", "2 tbsp olive oil"],
    ["2 tbsp olive oil", null, "2 tbsp olive oil"],
  ] as const)("%s (%s) → %s", (line, language, expected) => {
    expect(localizeIngredientLine(line, language)).toBe(expected);
  });

  it("feeds the line reader units it knows, never a number it did not read", () => {
    const read = (l: string, lang: "en" | "ro") => {
      const r = parseIngredientLine(localizeIngredientLine(l, lang));
      return [r.quantityMin, r.unit, r.unitText, r.name];
    };
    expect(read("2 tbsp olive oil", "en")).toEqual(["2", null, "cucchiaio", "olive oil"]);
    expect(read("1 cup rice", "en")).toEqual(["1", null, "tazza", "rice"]);
    expect(read("8 oz cream cheese", "en")).toEqual(["227", "g", null, "cream cheese"]);
    expect(read("2 linguri ulei", "ro")).toEqual(["2", null, "cucchiaio", "ulei"]);
    expect(read("sare după gust", "ro")).toEqual([null, null, null, "sare"]);
  });
});
