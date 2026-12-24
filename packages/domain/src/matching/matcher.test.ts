import { describe, expect, it } from "vitest";
import seedJson from "../../../db/seed-data/ingredients.json" with { type: "json" };
import { parseIngredientLine } from "../ingredient-line.ts";
import { buildMatcherIndex, canLearnPrivateAlias, type CatalogIngredient, matchKey, matchLine, matchName, type MatcherCatalog } from "./matcher.ts";

interface SeedFood { key: string; name: string; aliases: string[]; plurals?: string[]; plural?: string; parent?: string; varieties?: string[]; allergens?: string[]; mayContain?: string[] }
const seedFile = seedJson as SeedFood[];

/** A small synthetic catalogue: ids are keys, so the expectations read plainly. */
const ingredients: CatalogIngredient[] = [
  { id: "uovo", name: "uovo", plural: "uova", allergens: ["uova"] },
  { id: "tuorlo", name: "tuorlo", allergens: ["uova"] },
  { id: "burro", name: "burro", allergens: ["latte"] },
  { id: "burro-arachidi", name: "burro di arachidi", allergens: ["arachidi"] },
  { id: "olio-evo", name: "olio extravergine d'oliva", allergens: [] },
  { id: "olio-semi", name: "olio di semi", allergens: [], mayContain: ["arachidi", "soia"] },
  { id: "panna-fresca", name: "panna fresca", allergens: ["latte"] },
  { id: "panna-cucina", name: "panna da cucina", allergens: ["latte"] },
  { id: "pomodoro", name: "pomodoro", allergens: [], varieties: ["cuore di bue", "San Marzano"] },
  { id: "cipolla", name: "cipolla", allergens: [] },
  { id: "cipolla-rossa", name: "cipolla rossa", parentId: "cipolla", allergens: [], varieties: ["di Tropea"] },
  { id: "zucchina", name: "zucchina", allergens: [] },
  { id: "sale", name: "sale fino", allergens: [] },
  { id: "pepe", name: "pepe nero", allergens: [] },
  { id: "ceci-cotti", name: "ceci cotti", allergens: [] },
  { id: "cocco", name: "cocco", allergens: [] },
  { id: "acciughe", name: "acciughe sott'olio", allergens: ["pesce"] },
  { id: "cozze", name: "cozze", allergens: ["molluschi"] },
  { id: "vongole", name: "vongole", allergens: ["molluschi"] },
  { id: "acqua", name: "acqua", allergens: [] },
  { id: "riso", name: "riso carnaroli", allergens: null },
  { id: "zucchero", name: "zucchero semolato", allergens: [] },
  { id: "zenzero", name: "zenzero fresco", allergens: [] },
  { id: "parmigiano", name: "parmigiano", allergens: ["latte"] },
];
const catalog: MatcherCatalog = {
  ingredients,
  aliases: [
    { alias: "uova medie", ingredientId: "uovo" },
    { alias: "tuorli", ingredientId: "tuorlo" },
    { alias: "olio", ingredientId: "olio-evo" },
    { alias: "olio per friggere", ingredientId: "olio-semi" },
    { alias: "panna", ingredientId: "panna-fresca" },
    { alias: "panna", ingredientId: "panna-cucina" },
    { alias: "pomodori", ingredientId: "pomodoro" },
    { alias: "zucchine", ingredientId: "zucchina" },
    { alias: "sale", ingredientId: "sale" },
    { alias: "pepe", ingredientId: "pepe" },
    { alias: "ceci in scatola", ingredientId: "ceci-cotti" },
    { alias: "noce di cocco", ingredientId: "cocco" },
    { alias: "filetti di acciuga", ingredientId: "acciughe" },
    { alias: "fior di latte", ingredientId: "burro" },
    { alias: "riso", ingredientId: "riso" },
    { alias: "zucchero", ingredientId: "zucchero" },
    { alias: "zenzero", ingredientId: "zenzero" },
    // An alias of an ingredient the person cannot see is ignored.
    { alias: "fantasma", ingredientId: "nessuno" },
  ],
};
const index = buildMatcherIndex(catalog);
const line = (text: string) => matchLine(index, parseIngredientLine(text));
const one = (text: string) => {
  const m = line(text);
  expect(m.items, text).toHaveLength(1);
  return m.items[0]!;
};

describe("matchKey", () => {
  it("meets «di» before a vowel with its elision, only for comparing", () => {
    expect(matchKey("Olio di oliva")).toBe("olio d'oliva");
    expect(matchKey("spicchio di aglio")).toBe("spicchio d'aglio");
    expect(matchKey("farina di mais")).toBe("farina di mais");
  });
});

describe("matchName: the steps of §6", () => {
  it("an alias, a name or a plural is «alta», inferred without asking", () => {
    for (const [name, id] of [["uova", "uovo"], ["Le uova medie", "uovo"], ["burro", "burro"], ["tuorli", "tuorlo"]] as const) {
      expect(matchName(index, name), name).toMatchObject({ ingredientId: id, status: "inferred", confidence: "alta", method: "alias", ask: false });
    }
  });

  it("finds spelling variants of an alias: elision and spaces", () => {
    expect(matchName(index, "olio extravergine di oliva")).toMatchObject({ ingredientId: "olio-evo", method: "alias" });
    expect(matchName(index, "olio extra vergine d'oliva")).toMatchObject({ ingredientId: "olio-evo", method: "alias" });
    expect(matchName(index, "fiordilatte")).toMatchObject({ ingredientId: "burro" });
  });

  it("drops neutral words into the note, never a word that changes the ingredient", () => {
    expect(matchName(index, "uovo grande")).toMatchObject({ ingredientId: "uovo", notes: ["grande"] });
    expect(matchName(index, "zucchine piccole bio")).toMatchObject({ ingredientId: "zucchina", notes: ["piccole", "bio"] });
    expect(matchName(index, "pomodori maturi")).toMatchObject({ ingredientId: "pomodoro", notes: ["maturi"] });
    // «A dadi» is a cut, like «a dadini»: not a stock cube.
    expect(matchName(index, "zucchina a dadi")).toMatchObject({ ingredientId: "zucchina", notes: ["a dadi"] });
    // «Secco», «fresco», «tritato» change what you buy: no match, and nothing to propose here.
    expect(matchName(index, "zucchine secche").ingredientId).toBeNull();
  });

  it("moves a purpose to the note, unless the whole phrase is an alias", () => {
    expect(matchName(index, "olio per friggere")).toMatchObject({ ingredientId: "olio-semi", notes: [] });
    expect(matchName(index, "sale per l'acqua della pasta")).toMatchObject({ ingredientId: "sale", notes: ["per l'acqua della pasta"] });
    expect(matchName(index, "burro per la teglia")).toMatchObject({ ingredientId: "burro", ask: false, notes: ["per la teglia"] });
    expect(matchName(index, "Per servire parmigiano")).toMatchObject({ ingredientId: "parmigiano", ask: false, notes: ["per servire"] });
  });

  it("a purpose that may change the product only proposes: «zucchero per decorare» may be icing sugar", () => {
    expect(matchName(index, "zucchero per decorare")).toMatchObject({
      ingredientId: null, status: "unresolved", confidence: "media", method: "alias", ask: true, proposed: "zucchero", notes: ["per decorare"],
    });
  });

  it("a declared variety or provenance, the parent's included; never a generic «di X»", () => {
    expect(matchName(index, "pomodori cuore di bue")).toMatchObject({ ingredientId: "pomodoro", method: "variety", notes: ["cuore di bue"] });
    expect(matchName(index, "pomodori san marzano")).toMatchObject({ ingredientId: "pomodoro", method: "variety" });
    expect(matchName(index, "cipolla di Tropea")).toMatchObject({ ingredientId: "cipolla-rossa", method: "variety", notes: ["di tropea"] });
    expect(matchName(index, "pomodori di Sorrento").ingredientId).toBeNull();
    expect(matchName(index, "burro di cacao").ingredientId).toBeNull();
  });

  it("one alias with several ingredients asks, with every candidate and none selected", () => {
    expect(matchName(index, "panna")).toMatchObject({
      ingredientId: null, status: "unresolved", confidence: "nessuna", ask: true, proposed: null,
      candidates: [{ id: "panna-cucina", score: 1 }, { id: "panna-fresca", score: 1 }],
    });
  });

  it("the approximate search only proposes: «media», asked, the candidate selected", () => {
    expect(matchName(index, "zuchine")).toMatchObject({ ingredientId: null, status: "unresolved", confidence: "media", method: "fuzzy", ask: true, proposed: "zucchina" });
    // «pesche» is not «pepe»; nothing close enough is nothing.
    expect(matchName(index, "pesche")).toMatchObject({ ingredientId: null, ask: false, candidates: [], confidence: "nessuna" });
    // Words of five letters or fewer get no typo: «penna» is not «panna».
    expect(matchName(index, "penna").candidates).toEqual([]);
  });

  it("asks for an optional line only when the words warn about an allergen (§6.5)", () => {
    expect(matchName(index, "panna", { optional: true })).toMatchObject({ ask: false, status: "unresolved" });
    expect(matchName(index, "burro", { text: "burro di arachidi (facoltativo)", optional: true })).toMatchObject({ ask: true, ingredientId: null });
    expect(matchName(index, "pasta senza glutine", { optional: true })).toMatchObject({ ask: true, ingredientId: null });
  });
});

describe("the allergen check (§6.5)", () => {
  it("words naming an allergen the candidate lacks: ask, nothing selected, the reason kept", () => {
    const m = matchName(index, "burro", { text: "2 cucchiai di burro di arachidi" });
    // The whole phrase is not looked up here (only the name «burro»): the words still say peanuts.
    expect(m).toMatchObject({ ingredientId: null, status: "unresolved", ask: true, proposed: null, warning: { ingredientId: "burro", allergens: ["arachidi"] } });
    expect(m.wordAllergens).toContain("arachidi");
  });

  it("«può contenere» of the candidate is enough: olio di semi may contain peanuts", () => {
    expect(matchName(index, "olio per friggere", { text: "olio di arachidi per friggere" }).warning).toBeNull();
  });

  it("trace words stay on the line but do not warn: the cooking water of pasta", () => {
    const m = matchName(index, "sale per l'acqua della pasta");
    expect(m).toMatchObject({ ingredientId: "sale", ask: false, warning: null });
    expect(m.wordAllergens).toEqual(["glutine"]);
  });

  it("a candidate whose allergens were never reviewed vouches for none", () => {
    expect(matchName(index, "riso", { text: "riso con frutti di mare" }).warning).toMatchObject({ ingredientId: "riso" });
  });

  it("«senza glutine» asks even with nothing to propose, and the gluten stays (§7.1)", () => {
    expect(matchName(index, "pasta senza glutine", { text: "250 g di pasta senza glutine" })).toMatchObject({ ask: true, ingredientId: null, wordAllergens: ["glutine", "uova"] });
  });
});

describe("matchLine: reading with the catalogue (§6.1)", () => {
  it("keeps the quantity the reader found", () => {
    expect(one("3 uova medie")).toMatchObject({ ingredientId: "uovo", quantityKind: "exact", quantityMin: "3", unit: "piece" });
    expect(one("2/3 uova")).toMatchObject({ ingredientId: "uovo", quantityKind: "range", quantityMin: "2", quantityMax: "3" });
  });

  it("splits «e» and commas only with q.b. or no quantity, and only when every part is found", () => {
    expect(line("sale e pepe q.b.").items.map((i) => [i.ingredientId, i.quantityKind])).toEqual([["sale", "to_taste"], ["pepe", "to_taste"]]);
    expect(line("olio, sale e pepe").items.map((i) => i.ingredientId)).toEqual(["olio-evo", "sale", "pepe"]);
    // One part unknown: one line, not recognised.
    expect(line("sale e cannella q.b.").items).toHaveLength(1);
  });

  it("splits «+» only when every part has its quantity", () => {
    expect(line("2 uova + 1 tuorlo").items.map((i) => [i.ingredientId, i.quantityMin])).toEqual([["uovo", "2"], ["tuorlo", "1"]]);
    expect(line("2 uova + tuorli").items).toHaveLength(1);
  });

  it("two foods with one quantity: not split, asked, both as candidates", () => {
    const m = one("1 kg di cozze e vongole");
    expect(m).toMatchObject({ ingredientId: null, ask: true, proposed: null, quantityMin: "1", unit: "kg" });
    expect(m.candidates.map((c) => c.id).sort()).toEqual(["cozze", "vongole"]);
  });

  it("cans and jars hold cooked legumes (§5.3)", () => {
    expect(one("1 barattolo da 400 g di ceci")).toMatchObject({ ingredientId: "ceci-cotti", quantityMin: "400", unit: "g" });
    expect(one("200 g di ceci").ingredientId).toBeNull();
  });

  it("a unit word that is also a food wins when the whole phrase is an alias (§5.1)", () => {
    expect(one("1 noce di cocco")).toMatchObject({ ingredientId: "cocco", unit: "piece", unitText: null, quantityMin: "1" });
    expect(one("1 noce di burro")).toMatchObject({ ingredientId: "burro", unitText: "noce" });
  });

  it("«2 filetti di acciuga» counts fillets of the ingredient the alias names", () => {
    expect(one("2 filetti di acciuga")).toMatchObject({ ingredientId: "acciughe", unit: null, unitText: "filetto", quantityMin: "2" });
  });

  it("puts the matcher's notes after the reader's", () => {
    expect(one("2 zucchine piccole, a rondelle").preparationNote).toBe("a rondelle, piccole");
  });

  it("headings, tools and serving notes are not food", () => {
    for (const text of ["Ingredienti per 4 persone", "Per la base", "1 teglia da 24 cm", "carta forno", "Note: si prepara prima", "* * *", "Dosi per 2 persone"]) {
      expect(line(text), text).toEqual({ kind: "not-food", items: [] });
    }
    expect(line("Olio per friggere").kind).toBe("food");
    // A tool or a measure inside a food line does not make it a tool.
    expect(one("burro per la teglia")).toMatchObject({ ingredientId: "burro" });
    expect(one("2 cm di zenzero")).toMatchObject({ ingredientId: "zenzero", name: "zenzero", unit: null, unitText: "cm" });
    expect(one("1 pezzo di zenzero (3 cm)")).toMatchObject({ ingredientId: "zenzero" });
    expect(one("Per servire parmigiano")).toMatchObject({ ingredientId: "parmigiano" });
  });

  it("canLearnPrivateAlias blocks learning after an allergen warning or declared-free phrase (§3.4, §6.5)", () => {
    expect(canLearnPrivateAlias("200 g di zuchine", { allergens: [], mayContain: [] })).toBe(true);
    expect(canLearnPrivateAlias("2 cucchiai di burro di arachidi", { allergens: ["latte"], mayContain: [] })).toBe(false);
    expect(canLearnPrivateAlias("2 cucchiai di burro di arachidi", { allergens: ["arachidi"], mayContain: [] })).toBe(true);
    expect(canLearnPrivateAlias("200 g di pasta senza glutine", { allergens: ["glutine"], mayContain: [] })).toBe(false);
  });
});

describe("qualifiers that are neutral only for some foods (§4.1)", () => {
  const real = buildMatcherIndex({
    ingredients: seedFile.map((f) => ({
      id: f.key, name: f.name, plural: f.plural ?? null, parentId: f.parent ?? null, varieties: f.varieties ?? null,
      allergens: (f.allergens ?? null) as CatalogIngredient["allergens"], mayContain: (f.mayContain ?? []) as CatalogIngredient["mayContain"],
    })),
    aliases: seedFile.flatMap((f) => [...f.aliases, ...(f.plurals ?? [])].map((alias) => ({ alias: alias.toLowerCase(), ingredientId: f.key }))),
  });
  const read = (text: string) => matchLine(real, parseIngredientLine(text)).items[0]!;

  it.each([
    ["60 g di Pistacchi non salati", "pistacchi"],
    ["pistacchi sgusciati e non salati", "pistacchi"],
    ["40 g di granella di pistacchi non salati", "pistacchi"],
    ["pistacchi non salati sgusciati", "pistacchi"],
    ["30 g di pistacchi tostati non salati", "pistacchi"],
    ["100 g di arachidi tostate senza sale", "arachidi"],
    ["50 g di mandorle al naturale", "mandorle"],
    ["20 g di semi di zucca non salati", "semi-zucca"],
    ["80 g di burro senza sale", "burro"],
    ["80 g di burro non salato morbido", "burro"],
    ["2 cucchiai di burro di arachidi senza zuccheri aggiunti", "burro-arachidi"],
    ["150 g di ricotta non salata", "ricotta"],
    ["125 g di yogurt greco al naturale", "yogurt-bianco"],
    ["200 ml di latte di mandorla non zuccherato", "bevanda-mandorla"],
    ["1 lime non trattato", "lime"],
    ["100 g di pancetta non affumicata", "pancetta"],
    ["200 ml di acqua naturale", "acqua"],
    ["50 g di corn flakes non zuccherati", "corn-flakes"],
    ["50 g di corn flakes al naturale", "corn-flakes"],
  ])("«%s» is %s, without asking", (text, id) => {
    expect(read(text)).toMatchObject({ ingredientId: id, status: "inferred", method: "alias", ask: false });
  });

  it("keeps the qualifier in the note", () => {
    expect(read("60 g di pistacchi tostati e non salati").preparationNote).toBe("tostati, non salati");
  });

  it.each([
    ["100 g di burro salato", "burro-salato"],
    ["100 g di ricotta salata", "ricotta-salata"],
    ["2 cucchiai di crema di pistacchio", "crema-pistacchio"],
    ["160 g di tonno al naturale", "tonno-naturale"],
    ["200 ml di acqua frizzante", "acqua-frizzante"],
  ])("«%s» stays %s", (text, id) => {
    expect(read(text).ingredientId).toBe(id);
  });

  it.each([
    "50 g di pistacchi salati",
    "50 g di pistacchi tostati e salati",
    "50 g di pistacchi salati tostati",
    "200 g di lenticchie al naturale",
    "200 g di salmone al naturale",
    "200 g di ananas al naturale",
    "100 g di noci di cocco tostate",
    "200 g di latte condensato non zuccherato",
    "100 g di cioccolato fondente senza zucchero",
  ])("«%s» is not read as the plain food", (text) => {
    expect(read(text)).toMatchObject({ ingredientId: null, status: "unresolved" });
  });

  it.each([
    // The two shapes reported by the owner, with other words and amounts.
    ["petto di tacchino 600 g", "petto-tacchino"],
    ["burro 40  g", "burro"],
    ["latte di cocco 300 ml non zuccherato", "latte-cocco"],
    ["amido di mais 3 cucchiai", "amido-mais"],
    ["cipolle 2", "cipolla"],
    ["aglio 2 spicchi schiacciati", "aglio"],
    ["peperoncini 2 freschi", "peperoncino-fresco"],
    ["anice stellato 2 bacche", "anice-stellato"],
    ["zenzero fresco 20 g grattugiato", "zenzero-fresco"],
    ["lime 2 il succo", "lime"],
    ["garam masala 2 cucchiaini", "garam-masala"],
    ["olio d'oliva", "olio-oliva"],
    ["olio di oliva 2 cucchiai", "olio-oliva"],
    ["olio extravergine di oliva 3 cucchiai", "olio-evo"],
    // Qualifiers.
    ["Parmigiano Reggiano DOP 40 g da grattugiare", "parmigiano"],
    ["olive verdi denocciolate 60 g", "olive-verdi"],
    ["farina 00 W 280 400 g", "farina-00"],
    ["cioccolato fondente al 60% 90 g", "cioccolato-fondente"],
    ["pane raffermo 120 g", "pane-casereccio"],
    ["spaghetti n. 5", "spaghetti"],
    ["pasta sfoglia 1 rotolo rotondo 220 g", "pasta-sfoglia"],
    // Singulars and foods added.
    ["1 pistacchio", "pistacchi"],
    ["semolino 120 g", "semolino"],
    ["olio di semi di mais 1 cucchiaio", "olio-mais"],
  ])("«%s» is %s, without asking", (text, id) => {
    expect(read(text)).toMatchObject({ ingredientId: id, status: "inferred", ask: false });
  });

  it.each([
    ["burro 40 g salato", "burro"],
    ["pistacchi 40 g salati", "pistacchi"],
    ["ricotta 40 g salata", "ricotta"],
    ["tonno 90 g al naturale", "tonno-olio"],
    ["latte 150 ml di cocco", "latte"],
    ["latte di cocco 150 ml", "latte"],
    ["crema di pistacchio 40 g", "pistacchi"],
    ["olio di semi di mais 1 l", "olio-semi"],
    ["ricotta di pecora 90 g", "ricotta"],
    ["pasta 200 g fresca", "pasta"],
    ["olio d'oliva 2 cucchiai", "olio-evo"],
  ])("«%s» does not become %s", (text, id) => {
    expect(read(text).ingredientId).not.toBe(id);
  });

  it.each([
    ["pomodori 300 g pelati", "pomodori-pelati", "pomodoro"],
    ["cocco 40 g grattugiato", "farina-cocco", "cocco"],
  ])("«%s»: the way of preparing would change the food, so %s is proposed and the line asks", (text, proposed, other) => {
    const m = read(text);
    expect(m).toMatchObject({ ingredientId: null, status: "unresolved", proposed, ask: true });
    expect(m.candidates.map((c) => c.id)).toEqual([proposed, other]);
  });

  it.each([
    ["pasta 200 g fresca", "pasta-fresca-uovo"],
    ["peperoncino 2 fresco", "peperoncino-fresco"],
    ["parmigiano 30 g grattugiato", "parmigiano"],
    ["patate 300 g grandi e pelate", "patata"],
  ])("«%s» is %s: «fresco» says what to buy, and the rest leaves the food as it is", (text, id) => {
    expect(read(text)).toMatchObject({ ingredientId: id, ask: false });
  });

  it("«burro 1 noce» is a knob of butter, with no nut warning", () => {
    expect(read("burro 1 noce")).toMatchObject({ ingredientId: "burro", ask: false, warning: null, quantityMin: "1", unitText: "noce" });
  });

  it("«stinco» may be pork or veal: never pork without asking", () => {
    expect(read("1 stinco").ingredientId).toBeNull();
    expect(read("1 stinco di maiale").ingredientId).toBe("stinco-maiale");
  });

  it("«nocciole intere spellate di Giffoni»: qualifiers and place, no alias needed", () => {
    expect(read("80 g di nocciole intere spellate di Giffoni")).toMatchObject({ ingredientId: "nocciole", ask: false });
  });

  it("«peperoncino» alone still asks: fresh or dried is not written", () => {
    expect(read("peperoncino")).toMatchObject({ ingredientId: null, ask: true });
  });

  it.each([
    // The crumb is bread to buy; grated bread is breadcrumbs.
    ["Pane mollica grattugiata 60 g", "pane-casereccio"],
    ["pane mollica 250 g", "pane-casereccio"],
    ["mollica di pane 50 g", "pane-casereccio"],
    ["mollica 50 g", "pane-casereccio"],
    ["mollica grattugiata 50 g", "pane-casereccio"],
    ["mollica di pane raffermo 50 g", "pane-casereccio"],
    ["pane raffermo mollica 30 g", "pane-casereccio"],
    ["mollica di pane integrale 50 g", "pane-integrale"],
    ["pane grattugiato 60 g", "pangrattato"],
    ["pancarrè senza crosta 100 g", "pane-carre"],
    // Powdered and dried: foods of their own.
    ["Aglio in polvere 2 g", "aglio-polvere"],
    ["Cipolla in polvere 2 g", "cipolla-polvere"],
    ["aglio 2 g", "aglio"],
    ["cipolla 200 g", "cipolla"],
    ["zenzero in polvere 2 g", "zenzero-polvere"],
    ["cumino in polvere 2 g", "cumino"],
    ["curcuma macinata 2 g", "curcuma"],
    ["basilico secco 2 g", "basilico-secco"],
    ["basilico 10 g", "basilico"],
    ["senape gialla in polvere 5 g", "senape-polvere"],
    // Cuts and names seen unresolved on 24/12/2026.
    ["sottofesa di vitello 500 g", "fettine-vitello"],
    ["noce di vitello 600 g", "fettine-vitello"],
    ["vitello (magatello o girello) 800 g", "fettine-vitello"],
    ["ricotta di pecora 250 g", "ricotta-pecora"],
    ["ricotta di pecora (salata, siciliana) 50 g", "ricotta-salata"],
    ["mozzarella di bufala preferibilmente del giorno prima 250 g", "mozzarella-bufala"],
    ["mozzarella per pizza 300 g", "mozzarella"],
    ["pecorino romano DOP stagionatura media, da grattugiare 50 g", "pecorino-romano"],
    ["sale grosso per le vongole", "sale-grosso"],
    ["foglie di cappero in salamoia 20 g", "foglie-cappero"],
    ["lievito istantaneo per preparazioni salate 16 g", "lievito-salati"],
    ["marsala o altro vino liquoroso 50 ml", "marsala"],
    ["Nutella 200 g", "nutella"],
  ])("«%s» is %s, and has no allergen warning", (text, id) => {
    expect(read(text)).toMatchObject({ ingredientId: id, status: "inferred", warning: null });
  });

  it.each([
    "mollica di pane senza glutine 50 g",
    "pane senza crosta 100 g",
    "aglio secco 5 g",
    "cipolla secca 5 g",
    "carrè di vitello 800 g",
    "capocollo di manzo 1 kg",
    "manzo ossi 500 g",
    "vitello 500 g",
    "noce di manzo 800 g",
    "pancetta fresca 300 g",
    "pollo 1,2 kg",
    "fagioli borlotti 200 g",
    "sfoglie per involtini 8",
    "insalata russa 200 g",
    // Could be fresh, minced.
    "cipolla macinata 100 g",
    "aglio macinato 1 spicchio",
  ])("«%s» stays unresolved: a wrong food is worse than none", (text) => {
    expect(read(text)).toMatchObject({ ingredientId: null, status: "unresolved" });
  });

  it.each([
    // Cheeses, foreign ones too (24/12/2026: «Cheddar», 4 fette, was not recognised).
    ["Cheddar 4 fette", "cheddar"],
    ["4 fette di cheddar", "cheddar"],
    ["cheddar a fette 80 g", "cheddar"],
    ["cheddar rosso 4 fette", "cheddar"],
    ["gouda 100 g", "gouda"],
    ["camembert 1", "camembert"],
    ["leerdammer 4 fette", "maasdam"],
    ["fontal 4 fette", "fontal"],
    ["halloumi 200 g", "halloumi"],
    ["manchego 50 g", "manchego"],
    ["roquefort 50 g", "roquefort"],
    ["raclette 200 g", "raclette"],
    ["montasio 100 g", "montasio"],
    ["quartirolo 100 g", "quartirolo"],
    ["primo sale 200 g", "primo-sale"],
    ["fiocchi di latte 200 g", "fiocchi-latte"],
    ["4 sottilette", "formaggio-fette"],
    ["philadelphia 100 g", "formaggio-spalmabile"],
    ["gruyere 50 g", "groviera"],
    ["groviera a fette 4 fette", "groviera"],
    ["4 fette di emmental", "emmental"],
    ["edam 100 g", "edamer"],
    ["feta 200 g", "feta"],
    ["brie 100 g", "brie"],
  ])("the cheese «%s» is %s, with milk and no warning", (text, id) => {
    expect(read(text)).toMatchObject({ ingredientId: id, status: "inferred", warning: null });
    expect(seedFile.find((f) => f.key === id)?.allergens).toContain("latte");
  });

  it.each(["cheddar grattugiato 50 g", "salsa cheddar 100 g", "2 fette di formaggio"])("«%s» stays unresolved: which product is not written", (text) => {
    expect(read(text)).toMatchObject({ ingredientId: null, status: "unresolved" });
  });

  it("a job written in a parenthesis does not change the food", () => {
    expect(read("400 g di pomodori (pelati)").ingredientId).toBe("pomodoro");
    expect(read("50 g di cocco (grattugiato)").ingredientId).toBe("cocco");
  });

  // Names of the list of fifteen recipes (24/12/2026)
  it.each([
    ["8 fette di bacon", "pancetta"],
    ["panna montata q.b.", "panna-fresca"],
    ["4 burger buns", "pane-hamburger"],
    ["12 g di colla di pesce", "gelatina-fogli"],
    ["3 cucchiai di marmellata di frutti di bosco", "marmellata"],
    ["1 filetto di acciuga", "acciughe"],
    ["2 mozzarelle da 125 g", "mozzarella"],
    ["1 cotechino da 500 g", "cotechino"],
    ["qualche foglia di basilico", "basilico"],
    ["2 rotoli di pasta brisé", "pasta-brisee"],
    ["300 g di macinato di bovino", "macinato-manzo"],
    ["pepe macinato fresco q.b.", "pepe-nero"],
  ])("«%s» is %s", (text, id) => expect(read(text)).toMatchObject({ ingredientId: id, status: "inferred" }));

  it.each(["bacon vegano 100 g", "bacon di tacchino 100 g", "panna montata vegetale 100 g", "marmellata di peperoncino 50 g", "pane tostato q.b.", "1 peperoncino"])(
    "«%s» still asks", (text) => expect(read(text)).toMatchObject({ ingredientId: null, status: "unresolved" }),
  );

  it("fish gelatine is one of the leaves: a diet without fish is warned", () => {
    expect(seedFile.find((f) => f.key === "gelatina-fogli")).toMatchObject({ mayContain: ["pesce"] });
  });
});
