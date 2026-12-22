import { parseIngredientsText } from "@boh/domain";
import { describe, expect, it } from "vitest";
import { readingToNotice, saysTheSame } from "./lineReading.ts";

const notice = (line: string) => readingToNotice(parseIngredientsText(line)[0]!);

describe("the amount read, said only when it is not plainly the written one", () => {
  it.each(["320 g di spaghetti", "1 kg di farina 00", "1,5 l di brodo", "2 dl di latte", "1/2 cipolla", "½ limone", "2-3 carote", "200–250 g di riso", "1.000 g di patate", "due uova", "un limone", "sale q.b.", "pepe", "farina 00", "2 cucchiai di olio", "200 g di cioccolato al 70%", "cioccolato al 70%", "2 paioli di polenta"])(
    "says nothing for «%s»",
    (line) => expect(notice(line)).toBeNull(),
  );

  it.each([
    ["2 scatole di pelati (400 g)", "letto 800 g"],
    ["2/3 uova", "letto 2–3 pezzi"],
    ["5 dag di burro", "letto 5 pezzi"],
    ["1 lb di carne", "letto 1 pezzo"],
    ["2 tbsp olive oil", "letto 2 pezzi"],
    ["1 cup di riso", "letto 1 pezzo"],
    ["2 dozzine di uova", "letto 2 pezzi"],
    ["un paio di uova", "letto 1 pezzo"],
  ])("«%s»: %s", (line, says) => expect(notice(line)).toBe(says));

  it("says when a number was left out", () => {
    expect(readingToNotice({ rawText: "farina 200", name: "farina 200", quantityKind: "unspecified", quantityMin: null, quantityMax: null, unit: null, unitText: null })).toBe("quantità non letta");
    expect(readingToNotice({ rawText: "5 g di sale q.b.", name: "sale", quantityKind: "to_taste", quantityMin: null, quantityMax: null, unit: null, unitText: null })).toBe("letto q.b.");
  });

  it("a tick is enough when the food is the written one", () => {
    expect(saysTheSame("2 uova", "uovo")).toBe(true);
    expect(saysTheSame("4 tuorli", "tuorlo")).toBe(true);
    expect(saysTheSame("olio evo", "olio extravergine di oliva")).toBe(false);
    expect(saysTheSame("200 ml di panna", "panna acida")).toBe(false);
  });
});
