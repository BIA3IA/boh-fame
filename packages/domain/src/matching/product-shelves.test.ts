import { describe, expect, it } from "vitest";
import seedFile from "../../../db/seed-data/ingredients.json" with { type: "json" };
import { buildProductIndex, matchProduct, type ProductCatalog, type ProductFood, type ProductInput } from "./product-matcher.ts";
import { SHELVES, shelfOf } from "./product-shelves.ts";

/** Products made up for this test: the shelf decides, never the name of a real article. */
type SeedFood = Pick<ProductFood, "key" | "name" | "dimension" | "department" | "allergens"> & Record<"parent" | "plural", string | undefined> & Record<"varieties" | "aliases" | "plurals" | "regional" | "abbreviations", string[] | undefined> & { mayContain?: ProductFood["mayContain"] };
const seed = seedFile as unknown as SeedFood[];
const catalog: ProductCatalog = {
  ingredients: seed.map((f) => ({
    id: f.key, key: f.key, name: f.name, plural: f.plural ?? null, dimension: f.dimension, department: f.department, parentId: f.parent ?? null,
    varieties: f.varieties ?? null, allergens: f.allergens ?? null, mayContain: f.mayContain ?? [],
  })),
  aliases: seed.flatMap((f) => [...(f.aliases ?? []), ...(f.plurals ?? []), ...(f.regional ?? []), ...(f.abbreviations ?? [])].map((alias) => ({ alias: alias.toLowerCase(), ingredientId: f.key }))),
};
const index = buildProductIndex(catalog);
const food = (category: string | null, name: string, over: Partial<ProductInput> = {}) =>
  matchProduct(index, { name, brand: "Marca Inventata", amount: 500, unit: "g", multipack: null, variableWeight: false, category, ...over }).ingredientId;

it("every food on a shelf is in the catalogue", () => {
  const keys = new Set(seed.map((f) => f.key));
  expect(SHELVES.flatMap((x) => x.foods).filter((k) => !keys.has(k))).toEqual([]);
});

describe("the shelf says what the name leaves out", () => {
  it("dry or tinned pulses", () => {
    expect(food("Legumi in scatola", "Fagioli borlotti 400 g")).toBe("borlotti-cotti");
    expect(food("Legumi e cereali secchi", "Fagioli borlotti 400 g")).toBe("borlotti-secchi");
    expect(food(null, "Fagioli borlotti 400 g")).toBeNull();
  });
  it("an unknown maker is fine where only that food is sold", () => {
    expect(food("Formaggi > Mozzarelle", "Mozzarella 125 g", { amount: 125 })).toBe("mozzarella");
    expect(food(null, "Mozzarella 125 g", { amount: 125 })).toBeNull();
  });
  it("sliced foreign cheeses on the cheese shelf link to their own food", () => {
    expect(food("Formaggi", "Cheddar a fette 200 g", { amount: 200 })).toBe("cheddar");
    expect(food("Formaggi", "Maasdam a fette 150 g", { amount: 150 })).toBe("maasdam");
    expect(food("Formaggi", "Gouda olandese 250 g", { amount: 250 })).toBe("gouda");
  });
});

describe("the shelf never turns one food into another", () => {
  it.each([
    ["Formaggi e affettati vegetali", "Mozzarella 125 g"],
    ["Piatti pronti", "Lasagne 500 g"],
    ["Biscotti dolci", "Biscotti al burro 300 g"],
  ])("%s: %s", (category, name) => expect(food(category, name)).toBeNull());

  it("a shelf's kind word doesn't hide the word that names another food", () => {
    expect(food("Tonno e pesce in scatola", "Pasta di acciughe 60 g", { amount: 60 })).toBe("pasta-acciughe");
    expect(food("Farine", "Farina di castagne 500 g")).toBe("farina-castagne");
    expect(food("Tonno e pesce in scatola", "Insalata di tonno 160 g", { amount: 160 })).toBeNull();
  });

  it("a brand of stand-ins never links", () => {
    expect(food("Pasta di semola", "Spaghetti 500 g")).not.toBeNull();
    expect(food("Pasta di semola", "Spaghetti 500 g", { brand: "Schär" })).toBeNull();
  });
});

describe("a shelf that sells one thing", () => {
  it("is that food even when the name doesn't say it", () => {
    expect(food("Vini e spumanti > Vini rossi", "Barbera d'Asti DOCG 75 cl", { amount: 75, unit: "cl" })).toBe("vino-rosso");
    expect(food("Vini e spumanti > Vini bianchi", "Falanghina del Sannio 75 cl", { amount: 75, unit: "cl" })).toBe("vino-bianco");
    expect(food("Grappa", "Riserva del Nonno 700 ml", { amount: 700, unit: "ml" })).toBe("grappa");
  });
  it("keeps a grape that makes wine of both colours where the shop puts it", () => {
    for (const name of ["Pinot nero della valle 75 cl", "Cabernet sauvignon 75 cl"]) expect(food("Vini e spumanti > Vini rossi", name, { amount: 75, unit: "cl" })).toBe("vino-rosso");
    expect(food("Birra", "Birra bionda doppio malto 33 cl", { amount: 33, unit: "cl" })).toBe("birra");
  });
  it.each([
    ["Vini e spumanti > Vini rossi", "Chiaretto del lago 75 cl", 75, "cl"],
    ["Vini e spumanti > Vini bianchi", "Bollicine dealcolate 75 cl", 75, "cl"],
    ["Vini e spumanti > Vini rossi", "8001234567890", 75, "cl"],
    ["Vini e spumanti > Vini rossi", "Articolo generico", 75, "cl"],
    ["Vini e spumanti > Vini rossi", "Pinot grigio del colle 75 cl", 75, "cl"],
    ["Vini e spumanti > Vini bianchi", "Merlot del colle 75 cl", 75, "cl"],
    ["Birra", "Birra artigianale alla pesca 33 cl", 33, "cl"],
    ["Birra", "Tripla d'abbazia 75 cl + 2 bicchieri", 75, "cl"],
    ["Grappa", "Grappa al pino mugo 700 ml", 700, "ml"],
    ["Grappa", "Liquore al mirtillo 500 ml", 500, "ml"],
    ["Caffè macinato", "Miscela decaffeinata 250 g", 250, "g"],
  ] as const)("not what only stands next to it: %s, %s", (category, name, amount, unit) => expect(food(category, name, { amount, unit })).toBeNull());

  it("plant drinks are the drink they name, whoever makes them", () => {
    const l = { amount: 1, unit: "l" } as const;
    expect(food("Bevande vegetali > Avena", "Bevanda avena senza zuccheri aggiunti 1 l", { ...l, brand: "Alpro" })).toBe("bevanda-avena");
    expect(food("Bevande vegetali > Avena", "Avena matcha 1 l", l)).toBeNull();
    expect(food("Latte fresco", "Bevanda avena 1 l", l)).toBeNull();
  });
});

describe("other shops' words for the same shelves", () => {
  it.each([
    ["Latte UHT", "Latte P.S. lunga conservazione 1 l", 1, "l", "latte-parzialmente-scremato"],
    ["Latte UHT", "Latte alta digeribilità senza lattosio scremato 1 l", 1, "l", "latte-senza-lattosio"],
    ["Farina", "Farina Oo Mulino Inventato 1 kg", 1, "kg", "farina-00"],
    ["Zucchero", "Zucchero di canna demerara in bustine 500 g", 500, "g", "zucchero-canna"],
    ["Pasta fresca e basi > Sfoglie e semilavorati", "Pasta sfoglia rettangolare rotolo 230 g", 230, "g", "pasta-sfoglia"],
    ["Carne > Pollo e tacchino", "Sovracosce di pollo lenta crescita 600 g", 600, "g", "cosce-pollo"],
    ["Carne > Pollo e tacchino", "Filetto intero di pollo 600 g", 600, "g", "petto-pollo"],
    ["Cracker, grissini, gallette", "Cracker non salati in superficie 500 g", 500, "g", "crackers"],
  ] as const)("%s: %s", (category, name, amount, unit, key) => expect(food(category, name, { amount, unit })).toBe(key));

  it.each([
    ["Yogurt magro", "Yogurt greco magro pesca 150 g", 150, "g"],
    ["Latte fresco", "Latte e cacao 1 l", 1, "l"],
    ["Latte UHT", "Latte di capra 1 l", 1, "l"],
    ["Farina", "Farina tipo 1 macinata a pietra 1 kg", 1, "kg"],
    ["Farina", "Farina d'avena 1 kg", 1, "kg"],
    ["Altra farina", "Farina per polenta taragna 500 g", 500, "g"],
    ["Surgelati > Vegetali surgelati", "Spinaci filanti 450 g", 450, "g"],
    ["Zucchero", "Zucchero e stevia 400 g", 400, "g"],
    ["Miele", "Miele e zenzero 250 g", 250, "g"],
    ["Conserve carne > Carne in scatola", "Trippa al sugo 420 g", 420, "g"],
    ["Altra carne", "Hamburger di pollo 200 g", 200, "g"],
    ["Carne > Pollo e tacchino", "Alette di pollo piccanti 400 g", 400, "g"],
    ["Pasta fresca ripiena", "Tortellini panna e prosciutto 220 g", 220, "g"],
    ["Pasta fresca non ripiena", "Gnocchi alla romana 500 g", 500, "g"],
    ["Besciamella", "Besciamella vegetale di soia 500 ml", 500, "ml"],
    ["Fette biscottate", "Fette biscottate integrali 300 g", 300, "g"],
  ] as const)("still no link: %s, %s", (category, name, amount, unit) => expect(food(category, name, { amount, unit })).toBeNull());
});

describe("shelves of the owner's first real list", () => {
  it.each([
    ["Uova", "Pastagialla 10 Uova", 10, "piece", "uovo"],
    ["Uova", "Sfoglia gialla 6 uova fresche", 6, "piece", "uovo"],
    ["Uova", "2 Uova", 2, "piece", "uovo"],
    ["Hamburger e polpette", "Hamburger di bovino 4 x 100 g", 400, "g", "hamburger"],
    ["Hamburger e polpette", "Hamburger di bovino 10 x 100 g", 1000, "g", "hamburger"],
    ["Hamburger e polpette", "Hamburger 200 g", 200, "g", "hamburger"],
    ["Hamburger e polpette", "Hamburger di Scottona 200 g", 200, "g", "hamburger"],
    ["Hamburger e polpette", "Hamburger di Black Angus 200 g", 200, "g", "hamburger"],
    ["Hamburger e polpette", "Hamburger di Chianina IGP 200 g", 200, "g", "hamburger"],
    ["Hamburger e polpette", "Hamburger di manzo 200 g", 200, "g", "hamburger"],
    ["Biscotti", "Digestive 400 g", 400, "g", "biscotti-digestive"],
    ["Dado e brodo", "Brodo di verdure 1 l", 1, "l", "brodo-vegetale"],
    ["Surgelati > Verdure surgelate", "Cipolla tritata surgelata 300 g", 300, "g", "cipolla"],
    ["Pane per hamburger", "4 Panini 300 g", 300, "g", "pane-hamburger"],
    ["Spezie", "Aglio in polvere 40 g", 40, "g", "aglio-polvere"],
    ["Spezie", "Cipolla in polvere 40 g", 40, "g", "cipolla-polvere"],
  ] as const)("%s: %s", (category, name, amount, unit, key) => expect(food(category, name, { amount, unit })).toBe(key));

  it.each([
    [null, "2 Uova", 2, "piece"],
    ["Cioccolato e uova di Pasqua", "2 Uova", 2, "piece"],
    ["Uova", "Uova sode 2 pezzi", 2, "piece"],
    ["Hamburger e polpette", "Hamburger di suino 200 g", 200, "g"],
    ["Hamburger e polpette", "Hamburger di bovino e suino 200 g", 200, "g"],
    ["Hamburger e polpette", "Hamburger di tacchino 200 g", 200, "g"],
    ["Hamburger e polpette", "Hamburger di salmone 200 g", 200, "g"],
    ["Hamburger e polpette", "Hamburger di soia 200 g", 200, "g"],
    ["Hamburger e polpette", "Hamburger di lenticchie 200 g", 200, "g"],
    ["Hamburger e polpette", "Hamburger veg 200 g", 200, "g"],
    ["Hamburger e polpette", "Veggie hamburger 200 g", 200, "g"],
    ["Hamburger e polpette", "Hamburger vegano 200 g", 200, "g"],
    ["Hamburger e polpette", "Hamburger vegetale 200 g", 200, "g"],
    ["Hamburger e polpette", "Hamburger plant based 200 g", 200, "g"],
    ["Hamburger e polpette", "Hamburger di legumi 200 g", 200, "g"],
    ["Hamburger e polpette", "Hamburger di seitan 200 g", 200, "g"],
    ["Hamburger e polpette", "Hamburger di selvaggina 200 g", 200, "g"],
    ["Hamburger e polpette", "Hamburger di fagioli neri 200 g", 200, "g"],
    ["Hamburger e polpette", "Hamburger di verdure 200 g", 200, "g"],
    ["Hamburger e polpette", "Hamburger di funghi 200 g", 200, "g"],
    ["Hamburger e polpette", "Hamburger di bufalo 200 g", 200, "g"],
    ["Hamburger e polpette", "Hamburger di bufala 200 g", 200, "g"],
    ["Hamburger e polpette", "Hamburger di struzzo 200 g", 200, "g"],
    ["Hamburger e polpette", "Hamburger di cervo 200 g", 200, "g"],
    ["Hamburger e polpette", "Hamburger di cinghiale 200 g", 200, "g"],
    ["Hamburger e polpette", "Hamburger di asino 200 g", 200, "g"],
    ["Hamburger e polpette", "Hamburger di manzo e bacon 200 g", 200, "g"],
    ["Hamburger e polpette", "Hamburger di bovino con formaggio 200 g", 200, "g"],
    ["Hamburger vegetali", "Hamburger 200 g", 200, "g"],
    ["Hamburger e polpette", "Polpette di bovino 300 g", 300, "g"],
    ["Biscotti", "Digestive al cioccolato 300 g", 300, "g"],
    ["Pane per hamburger", "Panini al latte 300 g", 300, "g"],
    ["Pane per hamburger", "Panini per hot dog 250 g", 250, "g"],
    ["Dado e brodo", "Preparato granulare per brodo vegetale 150 g", 150, "g"],
    ["Spezie", "Sale all'aglio in polvere 80 g", 80, "g"],
  ] as const)("still no link: %s, %s", (category, name, amount, unit) => expect(food(category, name, { amount, unit })).toBeNull());

  it("gelatine sheets only of the makers known for them, and never a plant one", () => {
    const sheets = { amount: 25, unit: "g" } as const;
    expect(food("Preparati per dolci", "Gelatina in fogli 25 g", { ...sheets, brand: "Giacomini" })).toBe("gelatina-fogli");
    expect(food("Preparati per dolci", "Gelatina vegetale in fogli 25 g", { ...sheets, brand: "Giacomini" })).toBeNull();
  });
});

it("a category nobody has listed leaves the name to decide, as without one", () => {
  expect(shelfOf("Reparto inventato")).toBeNull();
  for (const brand of [null, "Marca Inventata"]) expect(food("Reparto inventato", "Farina 00 1 kg", { brand, amount: 1000 })).toBe(food(null, "Farina 00 1 kg", { brand, amount: 1000 }));
});

describe("a store's price list, family by family", () => {
  const essel = (category: string, name: string, amount: number, unit: ProductInput["unit"] = "g", brand = "Esselunga") => food(category, name, { amount, unit, brand });
  it("herbs: dried ones among the spices, fresh ones among fruit and vegetables", () => {
    expect(essel("Dispensa > Spezie", "Alloro foglie 8 g", 8, "g", "Cannamela")).toBe("alloro");
    expect(essel("Dispensa > Sale, spezie e aromi", "Alloro in foglie 10 g", 10)).toBe("alloro");
    expect(essel("Dispensa > Spezie ed erbe aromatiche", "Rosmarino 20 g", 20)).toBe("rosmarino-secco");
    expect(essel("Spezie", "Salvia tritata 15 g", 15)).toBe("salvia-secca");
    expect(essel("Spezie", "Basilico 10 g", 10)).toBe("basilico-secco");
    expect(essel("Spezie", "Timo essiccato 15 g", 15)).toBe("timo-secco");
    for (const category of ["Frutta e verdura > Aromi", "Frutta e verdura > Erbe aromatiche", "Verdura > Aromi freschi"]) {
      expect(essel(category, "Basilico 40 g", 40)).toBe("basilico");
      expect(essel(category, "Rosmarino 20 g", 20)).toBe("rosmarino");
      expect(essel(category, "Alloro 15 g", 15)).toBe("alloro");
    }
  });
  it("spices", () => {
    expect(essel("Spezie", "Zafferano 3 bustine 0,3 g", 0.3)).toBe("zafferano");
    expect(essel("Spezie", "Peperoncino macinato 40 g", 40)).toBe("peperoncino-secco");
    expect(essel("Spezie", "Noce moscata 30 g", 30)).toBe("noce-moscata");
    expect(essel("Spezie", "Pepe nero macinato 50 g", 50)).toBe("pepe-nero");
  });
  it("broth and stock", () => {
    expect(essel("Dispensa > Dado e brodo", "Brodo vegetale 1 l", 1, "l")).toBe("brodo-vegetale");
    expect(essel("Dispensa > Dado e brodo", "Dado classico 10 cubetti 100 g", 100)).toBe("dado");
  });
  it("flour, oil and vinegar", () => {
    expect(essel("Farine", "Farina di grano tenero tipo 00 1 kg", 1, "kg")).toBe("farina-00");
    expect(essel("Olio", "Olio extravergine di oliva 1 l", 1, "l")).toBe("olio-evo");
    expect(essel("Aceto", "Aceto di vino bianco 1 l", 1, "l")).toBe("aceto-vino");
  });
  it("what is not that food stays unknown", () => {
    expect(essel("Spezie", "Insaporitore per arrosti 80 g", 80)).toBeNull();
    expect(essel("Spezie", "Spezie miste per vin brulè 30 g", 30)).toBeNull();
    expect(essel("Frutta e verdura > Aromi", "Zenzero 200 g", 200)).toBeNull();
  });
});

/** 24/12/2026, the list of fifteen recipes with 23 rows without a price: shelves and names that said nothing (prodotti.md §2.3). */
describe("what a discount shop writes on the shelf", () => {
  const FROZEN = "Surgelati > Patatine surgelate";
  const CHICKEN = "Carne e pesce > Pollo e tacchino";
  it.each([
    ["Frutta e verdura > Verdura", "Patate selezionate per forno 1,5 kg", "patata"],
    ["Frutta e verdura > Verdura", "Peperoni misti 500 g", "peperone"],
    ["Carne e pesce > Pollo e tacchino", "Filetti di pollo 500 g", "petto-pollo"],
    ["Carne e pesce > Pollo e tacchino", "Cosce di pollo con anca 500 g", "cosce-pollo"],
    ["Pesce", "Salmone norvegese affumicato 200 g", "salmone-affumicato"],
    ["Surgelati > Frutta surgelata", "Misto frutti di bosco 300 g", "frutti-bosco"],
    [FROZEN, "Patatine fritte stick 1 kg", "patatine-surgelate"],
    ["Salumi", "Bacon affumicato a fette 150 g", "pancetta"],
    ["Salumi", "Bacon a cubetti 150 g", "pancetta"],
    ["Pesce", "Salmone affumicato selvaggio Sockeye 100 g", "salmone-affumicato"],
    ["Pane", "Pane in cassetta integrale 400 g", "pane-integrale"],
    ["Salumi", "Guanciale stagionato al pepe 200 g", "guanciale"],
    ["Salumi", "Cotechino precotto 500 g", "cotechino"],
    ["Spezie", "Semi di sesamo 100 g", "semi-sesamo"],
    ["Spezie", "Paprika 40 g", "paprika-dolce"],
    ["Pane", "Panini per hamburger con semi di sesamo 300 g", "pane-hamburger"],
    ["Pane", "Pane pugliese 500 g", "pane-casereccio"],
    ["Creme spalmabili", "Crema spalmabile con nocciole e cacao 400 g", "crema-nocciole"],
    ["Confetture e marmellate", "Confettura extra di fragole 340 g", "marmellata"],
    ["Biscotti", "Digestive integrali 400 g", "biscotti-digestive"],
    ["Olio e aceto", "Olio extravergine di oliva 500 ml", "olio-evo"],
    ["Olio e aceto", "Aceto di vino bianco 500 ml", "aceto-vino"],
  ])("%s: %s", (category, name, key) => {
    const [, amount, unit] = /([\d,]+) (k?g|ml)$/.exec(name)!;
    expect(food(category, name, { amount: Number(amount!.replace(",", ".")), unit: unit as ProductInput["unit"] })).toBe(key);
  });

  it.each([
    // Another animal, or none, under a name of pork
    ["Salumi", "Bacon di tacchino 100 g"],
    ["Salumi", "Speck d'anatra 100 g"],
    ["Salumi", "Prosciutto cotto di tacchino 100 g"],
    ["Salumi", "Cotechino vegetale 300 g"],
    ["Salumi", "Bacon vegano 100 g"],
    // Another allergen, flavour or preparation
    ["Creme spalmabili", "Crema al pistacchio 200 g"],
    ["Creme spalmabili", "Crema spalmabile bicolore 400 g"],
    ["Creme spalmabili", "Crema di nocciole vegana 200 g"],
    ["Creme spalmabili", "Crema di nocciole senza latte 200 g"],
    ["Creme spalmabili", "Crema di arachidi 350 g"],
    ["Pane", "Panini per hamburger brioche 300 g"],
    ["Pane", "Pane per hamburger senza glutine 300 g"],
    ["Pane", "Burger buns al latte 300 g"],
    ["Pane", "Pane pugliese alle olive 400 g"],
    ["Pane", "Pane tostato 300 g"],
    ["Pesce", "Salmone affumicato alle erbe 100 g"],
    ["Pesce", "Salmone affumicato con aneto 100 g"],
    ["Pesce", "Burger di salmone 200 g"],
    [FROZEN, "Patatine speziate 600 g"],
    [FROZEN, "Patatine fritte con cheddar e bacon 600 g"],
    [FROZEN, "Patatine dolci fritte 400 g"],
    [FROZEN, "Crocchette di patate 600 g"],
    ["Spezie", "Barrette di sesamo 100 g"],
    ["Spezie", "Paprika e cipolla insaporitore 80 g"],
    ["Ingredienti per dolci", "Codette al cioccolato 100 g"],
    ["Surgelati > Frutta surgelata", "Frutti di bosco allo yogurt 300 g"],
    ["Surgelati > Frutta surgelata", "Smoothie frutti di bosco 300 g"],
    ["Olio e aceto", "Condimento all'olio di oliva 250 g"],
    ["Olio e aceto", "Spray staccante olio di semi 200 g"],
    ["Biscotti", "Digestive al cioccolato 300 g"],
    // Bacon of something else, or made into something else
    ["Salumi", "Turkey bacon 150 g"],
    ["Salumi", "Beef bacon 150 g"],
    ["Salumi", "Bacon di funghi 150 g"],
    ["Salumi", "Plant based bacon 150 g"],
    ["Salumi", "Cotechino precotto e lenticchie 500 g"],
    // Ready to cook: dressed or breaded, with allergens the name does not tell
    [CHICKEN, "Filetti di pollo teriyaki 500 g"],
    [CHICKEN, "Filetti di pollo in tempura 500 g"],
    [CHICKEN, "Filetti di pollo ai cereali 500 g"],
    [CHICKEN, "Filetti di pollo saporiti 500 g"],
    [CHICKEN, "Cosce di pollo con anca BBQ 500 g"],
    ["Pesce", "Paté di salmone affumicato 100 g"],
    ["Pesce", "Wrap salmone affumicato 150 g"],
    ["Olio e aceto", "Aceto pulizia bianco 1000 g"],
    ["Olio e aceto", "Vinaigrette olio e aceto balsamico 250 g"],
    ["Olio e aceto", "Aceto di mele capsule 60 g"],
    ["Surgelati > Frutta surgelata", "Mirtilli rossi 300 g"],
    ["Surgelati > Frutta surgelata", "Purea di mango 300 g"],
    ["Confetture e marmellate", "Confettura di bacon 200 g"],
    ["Pane", "Pangrattato paprika 400 g"],
    ["Frutta e verdura > Verdura", "Patate per forno al tartufo 500 g"],
    ["Frutta e verdura > Verdura", "Patate per gnocchi e purè 1000 g"],
    ["Frutta e verdura > Verdura", "Peperoni mix antipasto 300 g"],
  ])("%s: %s is not guessed", (category, name) => {
    const [, amount] = /(\d+) g$/.exec(name)!;
    expect(food(category, name, { amount: Number(amount) })).toBeNull();
  });
});
