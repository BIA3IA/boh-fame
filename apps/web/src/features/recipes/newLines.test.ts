import { describe, expect, it } from "vitest";
import { newLines } from "./RecipeFormPage.tsx";

describe("newLines: what a copied caption adds to a field", () => {
  it("skips lines the field has, ignoring case, spaces and punctuation", () => {
    expect(newLines("200 g spaghetti\nOlio.", ["200g Spaghetti", "olio", "3 spicchi d'aglio"])).toEqual(["3 spicchi d'aglio"]);
  });

  it("keeps quantities that only differ in their punctuation, and accents", () => {
    const field = "1,5 l di latte\n1/2 cucchiaino di sale\n2-3 patate\npesca";
    expect(newLines(field, ["15 l di latte", "12 cucchiaino di sale", "23 patate", "pèsca"])).toEqual(["15 l di latte", "12 cucchiaino di sale", "23 patate", "pèsca"]);
    expect(newLines(field, ["1.5 l di latte", "1 / 2 cucchiaino di sale"])).toEqual([]);
  });

  it("keeps repeats inside what comes in, and section headers, so lines stay in their section", () => {
    const field = "Per la base:\n200 g biscotti\nPer la crema:\n250 g mascarpone";
    expect(newLines(field, ["Per la base:", "100 g zucchero", "Per la crema:", "100 g zucchero"])).toEqual(["Per la base:", "100 g zucchero", "Per la crema:", "100 g zucchero"]);
    expect(newLines("", ["Mescola bene.", "Aggiungi le uova.", "Mescola bene."], true)).toHaveLength(3);
  });

  it("adds nothing when only headers would be new", () => {
    expect(newLines("Per la base:\n200 g biscotti", ["Per la base:", "200 g biscotti"])).toEqual([]);
  });

  it("ignores step numbering for steps only", () => {
    expect(newLines("Cuoci la pasta", ["2. Cuoci la pasta"], true)).toEqual([]);
    expect(newLines("200 g farina", ["3. 200 g farina"])).toEqual(["3. 200 g farina"]);
  });
});
