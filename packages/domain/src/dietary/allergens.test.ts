import { describe, expect, it } from "vitest";
import type { Allergen } from "@boh/contracts";
import seedFile from "../../../db/seed-data/ingredients.json" with { type: "json" };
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
    // Beans one letter from a pasta, peanuts named like hazelnuts, a cut named like a stock cube.
    expect(has("400 g di fagioli cannellini")).toEqual([]);
    expect(allergensInName("400 g di fagioli cannellini").mayContain).toEqual([]);
    // One letter from «insalata russa», but it is radicchio.
    expect(has("insalata rossa di Chioggia 1 cespo")).toEqual([]);
    expect(allergensInName("insalata rossa 200 g").mayContain).toEqual([]);
    expect(has("insalata russa 200 g")).toContain("uova");
    for (const line of ["polvere di aglio 2 g", "polvere d'aglio 2 g", "polvere di cipolla 2 g"])
      expect(allergensInName(line).mayContain).toEqual(expect.arrayContaining(["sedano", "senape"]));
    expect(has("50 g di noccioline")).toEqual(["arachidi"]);
    for (const line of ["2 carote a dadi", "3 patate (tagliate a dadi)", "1 zucchina a dadini"]) {
      expect(allergensInName(line), line).toEqual({ contains: [], mayContain: [], declaredFree: [] });
    }
    // Bread is still bread.
    for (const line of ["4 fette di pane casereccio", "2 panini", "pane raffermo"]) expect(has(line), line).toEqual(["glutine"]);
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
    expect(may("2 dadi")).toEqual(["glutine", "soia", "sedano"]);
    // The cooking water of pasta carries some gluten: a trace, not pasta.
    expect(allergensInName("un mestolo di acqua di cottura della pasta")).toMatchObject({ contains: [], mayContain: ["glutine"] });
    // Doughs called «pasta» are not dry pasta: no egg trace from the word.
    expect(may("1 rotolo di pasta sfoglia")).toEqual([]);
    expect(may("500 g di pasta per pizza")).toEqual([]);
    // Never both: a certain allergen is not repeated as a trace.
    expect(may("100 g di cioccolato al latte")).toEqual(["frutta_a_guscio", "soia"]);
    expect(has("100 g di cioccolato al latte")).toEqual(["latte"]);
  });

  it("no catalogue name or alias names an allergen its ingredient does not have (the warning of §6.5)", () => {
    type SeedFood = {
      key: string; name: string; plural?: string; aliases?: string[]; plurals?: string[]; regional?: string[]; abbreviations?: string[];
      allergens?: Allergen[]; mayContain?: Allergen[];
    };
    const wrong: string[] = [];
    for (const f of seedFile as SeedFood[]) {
      const has = new Set([...(f.allergens ?? []), ...(f.mayContain ?? [])]);
      const names = [f.name, f.plural, ...(f.aliases ?? []), ...(f.plurals ?? []), ...(f.regional ?? []), ...(f.abbreviations ?? [])];
      for (const name of names.filter((n): n is string => !!n)) {
        const extra = allergensInName(name).contains.filter((a) => !has.has(a));
        if (extra.length) wrong.push(`${f.key}: «${name}» ${extra.join(", ")}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  it("names the allergens of the foods added on 23/12/2026, also when the line is not recognised", () => {
    const all = (line: string) => { const r = allergensInName(line); return [r.contains, r.mayContain]; };
    expect(has("80 g di mollica")).toEqual(["glutine"]);
    expect(has("300 g di conchiglioni")).toEqual(["glutine"]);
    expect(has("400 g di garganelli")).toEqual(["glutine"]);
    expect(has("150 g di comté")).toEqual(["latte"]);
    expect(has("80 g di edamer")).toEqual(["latte"]);
    expect(has("6 capasante")).toEqual(["molluschi"]);
    expect(all("1 cucchiaino di garam masala")).toEqual([[], ["sedano", "senape"]]);
    for (const nut of ["pistacchi salati", "pistacchio in polvere", "crema di pistacchio"]) expect(has(nut), nut).toContain("frutta_a_guscio");
  });

  it("«burro 1 noce»: the unit after a fat is not a nut, every other word still counts", () => {
    for (const line of ["burro 1 noce", "burro 2 noci", "burro salato 1 noce", "burro ½ noce", "margarina 1 noce abbondante"]) expect(has(line), line).not.toContain("frutta_a_guscio");
    for (const line of ["insalata 3 noci", "burro e 2 noci", "burro, 2 noci", "burro 1 noce, 4 noci tritate", "burro 1 noce e noci", "burro 50 g, 1 noce", "burro 1 noce pecan"]) {
      expect(has(line), line).toContain("frutta_a_guscio");
    }
    expect(has("burro 1 noce")).toEqual(["latte"]);
  });

  it("names the allergens of the foods added on 24/12/2026, also when the line is not recognised", () => {
    const may = (name: string) => allergensInName(name).mayContain;
    expect(has("pane mollica grattugiata")).toEqual(["glutine"]);
    expect(may("aglio in polvere")).toEqual(expect.arrayContaining(["sedano", "senape"]));
    expect(may("aglio")).toEqual([]);
    expect(has("nutella")).toEqual(expect.arrayContaining(["frutta_a_guscio", "latte", "soia"]));
    expect(has("panettone")).toEqual(expect.arrayContaining(["glutine", "uova", "latte"]));
    expect(has("farina di senape")).toEqual(["senape"]);
    expect(has("noce di vitello")).toEqual([]);
    expect(has("noce")).toEqual(["frutta_a_guscio"]);
    expect(has("mozzarella per pizza")).toEqual(["latte"]);
    expect(has("sale grosso per le vongole")).toEqual([]);
    expect(has("vongole")).toEqual(["molluschi"]);
  });

  it("nameMentions matches whole words", () => {
    expect(nameMentions("coriandolo fresco tritato", "coriandolo")).toBe(true);
    expect(nameMentions("Coriandolo", "coriandolo")).toBe(true);
    expect(nameMentions("cipollotto", "cipolla")).toBe(false);
  });
});
