import { describe, expect, it } from "vitest";
import { categoryFromTitle, inferCategory, inferDifficulty } from "./tags.ts";

describe("category of an import (docs/decisions.md, «Tag delle ricette importate»)", () => {
  it("takes the source's recipeCategory when every label agrees", () => {
    expect(inferCategory({ categories: ["Primi piatti"], keywords: ["dolci"], title: "Torta" })).toEqual({ category: "primi", from: "recipeCategory" });
    expect(inferCategory({ categories: ["Dolci", "Dessert"], keywords: [], title: null })).toEqual({ category: "dolci", from: "recipeCategory" });
  });

  it("leaves a conflicting or unmapped recipeCategory to the importer, without guessing from elsewhere", () => {
    expect(inferCategory({ categories: ["Primi piatti", "Secondi piatti"], keywords: ["primo"], title: "Spaghetti" })).toBeNull();
    expect(inferCategory({ categories: ["Ricette della domenica"], keywords: [], title: "Spaghetti al pomodoro" })).toBeNull();
  });

  it("uses keywords or hashtags when the source has no recipeCategory, ignoring the ones that don't map", () => {
    expect(inferCategory({ categories: [], keywords: ["facile", "veloce", "Secondo piatto"], title: "Qualcosa" })).toEqual({ category: "secondi", from: "keywords" });
    expect(inferCategory({ categories: [], keywords: ["#dolce", "#ricettefacili"], title: null })).toEqual({ category: "dolci", from: "keywords" });
    // Keywords that disagree say nothing: the title decides.
    expect(inferCategory({ categories: [], keywords: ["primo", "secondo"], title: "Risotto alla milanese" })).toEqual({ category: "primi", from: "title" });
  });

  it("falls back to the dish's name; the word that comes first wins, the longer phrase at the same place", () => {
    expect(categoryFromTitle("Spaghetti al tonno")).toBe("primi");
    expect(categoryFromTitle("Pollo con patate al forno")).toBe("secondi");
    expect(categoryFromTitle("Tiramisù classico")).toBe("dolci");
    expect(categoryFromTitle("Torta salata di zucchine")).toBe("piatti_unici");
    expect(categoryFromTitle("Insalata di riso estiva")).toBe("primi");
    expect(categoryFromTitle("Insalata russa")).toBe("antipasti");
    expect(categoryFromTitle("Bruschette al pomodoro")).toBe("antipasti");
    expect(categoryFromTitle("Pastiera napoletana")).toBe("dolci");
    expect(categoryFromTitle("Pancake allo yogurt")).toBe("colazioni_merende");
    expect(categoryFromTitle("Arancini di riso")).toBe("aperitivi_snack");
  });

  it("returns nothing for a name that says nothing", () => {
    expect(categoryFromTitle("La ricetta della nonna")).toBeNull();
    expect(categoryFromTitle("")).toBeNull();
    expect(categoryFromTitle(null)).toBeNull();
    expect(inferCategory({ categories: [], keywords: [], title: "Ricetta di @qualcuno" })).toBeNull();
  });

  it("matches word starts only, never inside another word", () => {
    // «compasta» and «spollo» are not pasta or pollo.
    expect(categoryFromTitle("Compasta spollo")).toBeNull();
  });
});

describe("difficulty of an import", () => {
  const d = (totalMinutes: number | null, stepCount: number, prepMinutes: number | null = null, cookMinutes: number | null = null) =>
    inferDifficulty({ totalMinutes, prepMinutes, cookMinutes, stepCount });

  it("is unknown with neither time nor steps", () => {
    expect(d(null, 0)).toBe("unknown");
  });

  it("averages the time level and the step level, rounding up", () => {
    expect(d(15, 3)).toBe("very_easy");
    expect(d(15, 4)).toBe("easy");
    expect(d(40, 6)).toBe("easy");
    expect(d(60, 8)).toBe("medium");
    expect(d(180, 14)).toBe("hard");
    expect(d(180, 3)).toBe("medium");
  });

  it("uses whichever of the two it has", () => {
    expect(d(null, 12)).toBe("hard");
    expect(d(10, 0)).toBe("very_easy");
  });

  it("without a total uses the longest phase, never their sum", () => {
    // 20 + 20 would be 40 (easy): the longest phase is 20 (very easy).
    expect(d(null, 0, 20, 20)).toBe("very_easy");
    expect(d(null, 0, 30, 100)).toBe("hard");
  });
});
