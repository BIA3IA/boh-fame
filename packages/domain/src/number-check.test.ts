import { describe, expect, it } from "vitest";
import { parseIngredientLine } from "./ingredient-line.ts";
import { checkedIngredientLine, hoursInText, numbersInText, unknownNumber } from "./number-check.ts";

const check = (line: string, source: string, language: "it" | "en" | "ro" | null = "it") => checkedIngredientLine(line, numbersInText(source, language));

describe("numbers an AI writes must be in its source (import.md §5.3)", () => {
  it.each([
    ["180 g di farina", "centottanta grammi di farina"],
    ["250 g di zucchero", "duecentocinquanta grammi di zucchero"],
    ["1,5 l di latte", "un litro e mezzo, cioè 1.5 l di latte"],
    ["1/2 limone", "½ limone"],
    ["mezzo limone", "1/2 limone"],
    ["1 1/2 tazze di riso", "1½ tazze di riso"],
    ["1000 g di patate", "1.000 g di patate"],
    ["2-3 cucchiai di olio", "olio 2/3 cucchiai"],
    ["200 g di burro", "burro200g"],
    ["un pizzico di sale", "sale"],
    ["farina 00", "farina"],
  ])("keeps %s from «%s»", (line, source) => {
    expect(check(line, source)).toEqual({ line, dropped: false });
  });

  it("reads English and Romanian words", () => {
    expect(check("2 tazze di farina", "two cups of flour", "en").dropped).toBe(false);
    expect(check("250 g di burro", "two hundred and fifty grams butter", "en").dropped).toBe(false);
    expect(check("1 cipolla", "an onion", "en").dropped).toBe(false);
    expect(check("300 g di farina", "trei sute de grame de făină", "ro").dropped).toBe(false);
    expect(check("6 uova", "șase ouă", "ro").dropped).toBe(false);
  });

  it("drops a dose that is not in the source and keeps the food", () => {
    expect(check("200 g di farina", "farina, 3 uova")).toEqual({ line: "farina", dropped: true });
    expect(check("2 uova", "farina e uova")).toEqual({ line: "uova", dropped: true });
    expect(check("un uovo", "farina e uova")).toMatchObject({ dropped: true });
    // Converting is inventing: 1 kg is not 1000 g for whoever checks the line against the video.
    expect(check("0,5 kg di pane", "500 g di pane").dropped).toBe(true);
    expect(check("due cucchiai di olio", "olio q.b.")).toEqual({ line: "olio", dropped: true });
  });

  it.each<[string, string, "it" | "en" | "ro", string | null]>([
    ["2 1/2 tazze di farina", "two and a half cups of flour", "en", "2.5"],
    ["2 1/2 tazze di farina", "2 and 1/2 cups of flour", "en", "2.5"],
    ["2 e 1/2 tazze di farina", "2½ cups of flour", "en", "2.5"],
    ["1 e 1/2 tazza di riso", "one cup and a half of rice", "en", "1.5"],
    ["1,5 l di latte", "un litro e mezzo di latte", "it", "1.5"],
    ["un litro e mezzo di latte", "1,5 l di latte", "it", "1.5"],
    ["1,5 kg di patate", "un kilogram și jumătate de cartofi", "ro", "1.5"],
    ["1,25 l di brodo", "un litro e un quarto di brodo", "it", "1.25"],
    ["2 uova", "un paio di uova", "it", "2"],
    ["2 uova", "a couple of eggs", "en", "2"],
    ["6 uova", "mezza dozzina di uova", "it", "6"],
    ["24 biscotti", "two dozen cookies", "en", "24"],
    ["3/4 di litro di latte", "tre quarti di litro di latte", "it", "0.75"],
    ["2/3 di tazza di zucchero", "two thirds of a cup of sugar", "en", "0.666667"],
  ])("keeps %s from «%s», and the draft reads that dose", (line, source, language, quantity) => {
    expect(check(line, source, language)).toEqual({ line, dropped: false });
    const read = parseIngredientLine(line).quantityMin;
    expect(read === null ? null : String(Number(read))).toBe(quantity);
  });

  it.each(["2 1/2 tazze di farina", "2 e 1/2 tazze di farina", "2 e mezzo tazze di farina", "3,5 tazze di farina", "½ tazza di farina", "farina 250 g"])(
    "leaves no piece of a dropped dose: %s",
    (line) => {
      const { line: left, dropped } = check(line, "farina e 4 uova");
      expect(dropped).toBe(true);
      expect(parseIngredientLine(left)).toMatchObject({ name: "farina", quantityMin: null, unitText: null });
    },
  );

  it("does not take the start of a passage for a dose", () => {
    const known = numbersInText("pasta, sale, 3 uova", "it");
    for (const step of ["Una volta cotta, scola la pasta.", "Uno alla volta, unisci i tuorli.", "Un pizzico di sale e mescola."]) expect(unknownNumber(step, known)).toBeNull();
    expect(unknownNumber("un uovo", known, { dose: true })).toBe("un");
  });

  it.each<[string, "it" | "en" | "ro", number]>([
    ["pronta in mezz'ora", "it", 0.5],
    ["ready in 1.5 hours", "en", 1.5],
    ["un'ora e mezza di cottura", "it", 1.5],
    ["tre quarti d'ora in forno", "it", 0.75],
    ["bake for half an hour", "en", 0.5],
    ["1h30 di riposo", "it", 1],
    ["o oră și jumătate", "ro", 1.5],
    ["1 1/2 hours", "en", 1.5],
    ["Arrosto in forno per 1,5 ore", "it", 1.5],
    ["0,5 h", "it", 0.5],
    ["2,5 ore", "it", 2.5],
    ["2 ore e 1/2", "it", 2.5],
    ["2 ore e ½", "it", 2.5],
    ["due ore e tre quarti", "it", 2.75],
    ["three quarters of an hour", "en", 0.75],
    ["one and a quarter hours", "en", 1.25],
    ["about two and a half hours", "en", 2.5],
    ["trei sferturi de oră", "ro", 0.75],
  ])("reads the hours of «%s»", (source, language, hours) => {
    expect(hoursInText(source, language).has(hours)).toBe(true);
  });

  it.each<[string, "it" | "en" | "ro", number[]]>([
    ["Arrosto in forno per 1,5 ore", "it", [1.5]],
    ["0,5 h", "it", [0.5]],
    ["2,5 ore", "it", [2.5]],
    ["three quarters of an hour", "en", [0.75]],
    ["tre quarti d'ora", "it", [0.75]],
    ["a quarter of an hour", "en", [0.25]],
    // Two digits are minutes, one is a decimal.
    ["riposo 1.30 h", "it", [1.5]],
    ["in forno per 1,30 ore", "it", [1.5]],
    ["cottura: 1:30 h", "it", [1.5]],
    ["2.05h", "it", [2.083]],
    ["1.30-2 ore", "it", [1.5, 2]],
    ["1.3 ore", "it", [1.3]],
    ["1.75 hours", "en", [1.75]],
    ["0,3 h", "it", [0.3]],
    // A quarter or a half as often as 25 or 50 minutes: both.
    ["1.25 hours", "en", [1.417, 1.25]],
    ["1,50 ore", "it", [1.833, 1.5]],
    ["pronta in mezz'oretta", "it", [0.5]],
    ["un'oretta di forno", "it", [1]],
    ["due orette", "it", [2]],
    // A list or a decimal, a label or minutes: both.
    ["uova 3,1 ora", "it", [3.1, 1]],
    ["uova 3,2 ore", "it", [3.2, 2]],
    ["nel forno per 1,2 ore", "it", [1.2, 2]],
    ["giorno 1:12 ore di lievitazione", "it", [1.2, 12]],
    ["passo 3:24 ore in frigo", "it", [3.4, 24]],
  ])("reads only those of «%s»", (source, language, hours) => {
    expect([...hoursInText(source, language)]).toEqual(hours);
  });

  it("does not read hours where nobody said them", () => {
    expect(hoursInText("200 g di riso,5 uova, un'ora", "it").has(5)).toBe(false);
    expect([...hoursInText("3 uova, 2 cipolle. Cuoci 20 minuti", "it")]).toEqual([]);
    expect(hoursInText("3 uova, un'ora di forno", "it").has(3)).toBe(false);
    expect(hoursInText("alle 12:30 1 ora di forno", "it").has(12)).toBe(false);
  });

  it("reads both numbers of a list without spaces before the hours", () => {
    expect(check("3 uova", "uova 3,1 ora").dropped).toBe(false);
    // Copied as it was, it is still in the source.
    expect(unknownNumber("Cuoci per 1,3 ore.", numbersInText("cuoci per 1,3 ore", "it"))).toBeNull();
    expect(check("5 l di latte", "1,5 l di latte").dropped).toBe(true);
  });

  it("finds the number to name in a step", () => {
    const known = numbersInText("cuocere 20 minuti", "it");
    expect(unknownNumber("Cuoci per 20 minuti.", known)).toBeNull();
    expect(unknownNumber("Cuoci a 180 °C per 20 minuti.", known)).toBe("180");
  });
});
