import { parseIngredientsText } from "@boh/domain";
import { describe, expect, it } from "vitest";
import { readingToNotice, saysTheSame } from "./lineReading.ts";

const notice = (line: string) => readingToNotice(parseIngredientsText(line)[0]!);

describe("the amount read, said only when it is not plainly the written one", () => {
  it.each(["320 g di spaghetti", "1 kg di farina 00", "1,5 l di brodo", "2 dl di latte", "1/2 cipolla", "½ limone", "2-3 carote", "200–250 g di riso", "1.000 g di patate", "due uova", "un limone", "sale q.b.", "pepe", "farina 00", "2 cucchiai di olio"])(
    "says nothing for «%s»",
    (line) => expect(notice(line)).toBeNull(),
  );

  it.each([
    ["2 scatole di pelati (400 g)", "letto 800 g"],
    ["2/3 uova", "letto 2–3"],
  ])("«%s»: %s", (line, says) => expect(notice(line)).toBe(says));

  it("says when a number was left out", () => {
    expect(readingToNotice({ rawText: "farina 200", quantityKind: "unspecified", quantityMin: null, quantityMax: null, unit: null, unitText: null })).toBe("quantità non letta");
    expect(readingToNotice({ rawText: "5 g di sale q.b.", quantityKind: "to_taste", quantityMin: null, quantityMax: null, unit: null, unitText: null })).toBe("letto q.b.");
  });

  it("a tick is enough when the food is the written one", () => {
    expect(saysTheSame("2 uova", "uovo")).toBe(true);
    expect(saysTheSame("4 tuorli", "tuorlo")).toBe(true);
    expect(saysTheSame("olio evo", "olio extravergine di oliva")).toBe(false);
    expect(saysTheSame("200 ml di panna", "panna acida")).toBe(false);
  });
});
