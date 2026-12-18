import { describe, expect, it } from "vitest";
import { categoryFromTitle, inferCategory, inferDifficulty, workMinutes } from "./tags.ts";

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
    // Short words only whole: «babaganoush» is not a babà, «purea» is not a purè.
    expect(categoryFromTitle("Babaganoush")).toBeNull();
    expect(categoryFromTitle("Babà al rum")).toBe("dolci");
  });

  it("says nothing for a base preparation, and lets the words after it decide", () => {
    expect(categoryFromTitle("Pasta sfoglia fatta in casa")).toBeNull();
    expect(categoryFromTitle("Pasta brisée")).toBeNull();
    expect(categoryFromTitle("Pasta madre")).toBeNull();
    expect(categoryFromTitle("Pasta di zucchero")).toBeNull();
    expect(categoryFromTitle("Pasta frolla")).toBe("dolci");
    expect(categoryFromTitle("Pasta sfoglia dolce alle mele")).toBe("dolci");
    expect(categoryFromTitle("Pasta e fagioli")).toBe("primi");
  });

  it("lets a savoury or sweet word win over a dish that can be either", () => {
    expect(categoryFromTitle("Frittelle di zucchine")).toBe("aperitivi_snack");
    expect(categoryFromTitle("Torta pasqualina")).toBe("piatti_unici");
    expect(categoryFromTitle("Torta di patate")).toBe("piatti_unici");
    expect(categoryFromTitle("Crostata salata")).toBe("piatti_unici");
    expect(categoryFromTitle("Muffin salati al prosciutto")).toBe("aperitivi_snack");
    expect(categoryFromTitle("Uovo di Pasqua al cioccolato")).toBe("dolci");
    // Meat and fish are savoury signals too («carne» only as a whole word: not «carnevale»).
    expect(categoryFromTitle("Frittelle di baccalà")).toBe("aperitivi_snack");
    expect(categoryFromTitle("Frittelle di alici")).toBe("aperitivi_snack");
    expect(categoryFromTitle("Torta di pollo")).toBe("piatti_unici");
    expect(categoryFromTitle("Torta di carne")).toBe("piatti_unici");
    // Without a signal the dish word keeps its course.
    expect(categoryFromTitle("Torta di mele")).toBe("dolci");
    expect(categoryFromTitle("Frittelle di carnevale")).toBe("dolci");
    expect(categoryFromTitle("Uova in purgatorio")).toBe("secondi");
  });

  it("never calls «salato» a dessert", () => {
    expect(categoryFromTitle("Biscotti salati al parmigiano")).toBe("aperitivi_snack");
    expect(categoryFromTitle("Cheesecake salata")).toBeNull();
    expect(categoryFromTitle("Torta di Pasqua salata")).toBe("piatti_unici");
  });

  it("knows a dip from a dessert, and lasagne from lasagne", () => {
    expect(categoryFromTitle("Baba ganoush")).toBe("aperitivi_snack");
    expect(categoryFromTitle("Lasagne vegetali")).toBe("primi");
    expect(categoryFromTitle("Lasagna vegetale")).toBe("primi");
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

  it("uses the longest phase, never their sum", () => {
    // 20 + 20 would be 40 (easy): the longest phase is 20 (very easy).
    expect(d(null, 0, 20, 20)).toBe("very_easy");
    expect(d(null, 0, 30, 100)).toBe("hard");
  });

  it("goes by the work, not the waiting: the phases or the active time before the total", () => {
    // Overnight oats: 480 minutes in all, 5 of them work, 2 steps.
    expect(d(480, 2, 5, null)).toBe("very_easy");
    expect(d(480, 2)).toBe("very_easy");
    // A 12-hour bread with a few steps: 30 minutes of kneading, 45 in the oven.
    expect(d(720, 5, 30, 45)).toBe("easy");
    expect(d(720, 4)).toBe("easy");
    // Declared active time comes first.
    expect(inferDifficulty({ totalMinutes: 600, prepMinutes: 120, cookMinutes: null, activeMinutes: 15, stepCount: 3 })).toBe("very_easy");
    // A long total that is work counts in full.
    expect(d(150, 0)).toBe("hard");
  });

  it("works out the minutes of work", () => {
    expect(workMinutes({ totalMinutes: 480, prepMinutes: 10, cookMinutes: null })).toBe(10);
    expect(workMinutes({ totalMinutes: 60, prepMinutes: null, cookMinutes: null })).toBe(60);
    expect(workMinutes({ totalMinutes: 720, prepMinutes: null, cookMinutes: null })).toBeNull();
    expect(workMinutes({ totalMinutes: null, prepMinutes: null, cookMinutes: null, activeMinutes: 25 })).toBe(25);
  });
});
