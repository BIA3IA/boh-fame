import { describe, expect, it } from "vitest";
import { allergensInName, nameMentions } from "./allergens.ts";

const has = (name: string) => allergensInName(name).contains;

describe("allergensInName (lines with no catalogue ingredient)", () => {
  it("reads common Italian ingredient words", () => {
    expect(has("200 g di spaghetti")).toContain("glutine");
    expect(has("pecorino romano grattugiato")).toEqual(["latte"]);
    expect(has("2 uova medie")).toEqual(["uova"]);
    expect(has("gamberi sgusciati")).toEqual(["crostacei"]);
    expect(has("cozze")).toEqual(["molluschi"]);
    expect(has("granella di nocciole")).toEqual(["frutta_a_guscio"]);
    expect(has("salsa di soia")).toEqual(["soia"]);
    expect(has("semi di sesamo")).toEqual(["sesamo"]);
    expect(has("vino bianco secco")).toEqual(["solfiti"]);
  });

  it("knows the exceptions: not milk, not a nut, not wheat", () => {
    expect(has("latte di cocco")).toEqual([]);
    expect(has("noce moscata")).toEqual([]);
    expect(has("una noce di burro")).toEqual(["latte"]);
    expect(has("farina di riso")).toEqual([]);
    expect(has("polpa di pomodoro")).toEqual([]);
    expect(has("pasta di mandorle")).toEqual(["frutta_a_guscio"]);
    expect(has("nuova ricetta")).toEqual([]);
  });

  it("does not mistake common recipe words for allergens", () => {
    for (const line of ["zucchero semolato", "patate a pasta gialla", "lievito di birra", "calamarata", "lumachine", "farina di granoturco", "panelle", "funghi portobello", "acetosella"]) {
      expect(has(line), line).toEqual([]);
    }
  });

  it("an exception does not hide a second, real mention", () => {
    expect(has("latte di cocco e latte intero")).toEqual(["latte"]);
  });

  it("«senza lattosio» and «delattosato» are still milk: lactose-free dairy keeps the proteins", () => {
    for (const line of ["latte senza lattosio", "mozzarella senza lattosio", "yogurt delattosato", "panna senza lattosio", "lattosio"]) {
      const r = allergensInName(line);
      expect(r.contains, line).toEqual(["latte"]);
      expect(r.declaredFree, line).toEqual([]);
    }
    // A milk-free product is declared, never trusted: at most «da controllare».
    expect(allergensInName("cioccolato fondente senza latte").declaredFree).toEqual(["latte"]);
  });

  it("'senza glutine' is declared, never trusted as a contains", () => {
    const r = allergensInName("pasta senza glutine");
    expect(r.contains).not.toContain("glutine");
    expect(r.declaredFree).toEqual(["glutine"]);
  });

  it("nameMentions matches whole words", () => {
    expect(nameMentions("coriandolo fresco tritato", "coriandolo")).toBe(true);
    expect(nameMentions("Coriandolo", "coriandolo")).toBe(true);
    expect(nameMentions("cipollotto", "cipolla")).toBe(false);
  });
});
