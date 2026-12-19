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

  it("'senza glutine' is declared, never trusted: the words only add (alimenti.md §7.1)", () => {
    const r = allergensInName("pasta senza glutine");
    expect(r.contains).toEqual(["glutine"]);
    expect(r.declaredFree).toEqual(["glutine"]);
    expect(allergensInName("250 g di spaghetti gluten free").contains).toEqual(["glutine"]);
    // «Senza uova» names eggs: a word that adds, as every other.
    expect(allergensInName("biscotti senza glutine e senza uova").contains).toEqual(["glutine", "uova"]);
  });

  it("no false alarms from look-alike words (alimenti.md §7.1, corpus step 6)", () => {
    for (const line of [
      "1 panetto di burro",
      "1 panetto di lievito di birra",
      "2 noci di burro",
      "4 pesche noci",
      "100 g di farina di nocciole",
      "sale grosso q.b. per l'acqua della pasta",
      "un mestolo di acqua di cottura della pasta",
    ]) {
      const r = allergensInName(line);
      expect(r.contains.filter((a) => a !== "latte"), line).toEqual(line.includes("nocciole") ? ["frutta_a_guscio"] : []);
    }
    // Bread is still bread.
    for (const line of ["4 fette di pane casereccio", "2 panini", "pane raffermo", "1 fetta di panettone"]) expect(has(line), line).toEqual(["glutine"]);
  });

  it("reads composite foods and long words with one typo", () => {
    expect(has("1 rotolo di pasta sfoglia")).toEqual(["glutine", "latte"]);
    expect(has("1 rotolo di pasta frolla")).toEqual(["glutine", "latte", "uova"]);
    expect(has("1 vasetto di pesto alla genovese")).toEqual(["latte", "frutta_a_guscio"]);
    expect(has("200 g di parmiggiano")).toEqual(["latte"]);
    expect(has("100 g di mozzarela")).toEqual(["latte"]);
    expect(has("latte di avena")).toEqual(["glutine"]);
    // Short words get no typo tolerance: «sedanini» are pasta, not celery.
    expect(has("200 g di sedanini")).toEqual(["glutine"]);
  });

  it("words of traces mirror the catalogue's «può contenere», apart from what is certain", () => {
    const may = (line: string) => allergensInName(line).mayContain;
    expect(may("1 l di olio di semi")).toEqual(["arachidi", "soia"]);
    expect(may("320 g di spaghetti")).toEqual(["uova"]);
    expect(has("320 g di spaghetti")).toEqual(["glutine"]);
    expect(may("2 cucchiai di maionese")).toEqual(["senape"]);
    expect(has("2 cucchiai di maionese")).toEqual(["uova"]);
    expect(may("100 g di cioccolato bianco")).toEqual(["latte", "frutta_a_guscio", "soia"]);
    expect(may("100 g di prosciuto cotto")).toEqual(["latte"]);
    expect(may("1 dado da brodo")).toEqual(["glutine", "soia", "sedano"]);
    // Never both: a certain allergen is not repeated as a trace.
    expect(may("100 g di cioccolato al latte")).toEqual(["frutta_a_guscio", "soia"]);
    expect(has("100 g di cioccolato al latte")).toEqual(["latte"]);
  });

  it("nameMentions matches whole words", () => {
    expect(nameMentions("coriandolo fresco tritato", "coriandolo")).toBe(true);
    expect(nameMentions("Coriandolo", "coriandolo")).toBe(true);
    expect(nameMentions("cipollotto", "cipolla")).toBe(false);
  });
});
