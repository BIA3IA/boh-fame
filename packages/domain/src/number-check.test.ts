import { describe, expect, it } from "vitest";
import { checkedIngredientLine, numbersInText, unknownNumber } from "./number-check.ts";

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

  it("finds the number to name in a step", () => {
    const known = numbersInText("cuocere 20 minuti", "it");
    expect(unknownNumber("Cuoci per 20 minuti.", known)).toBeNull();
    expect(unknownNumber("Cuoci a 180 °C per 20 minuti.", known)).toBe("180");
  });
});
