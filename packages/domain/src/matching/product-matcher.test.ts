import type { Unit } from "@boh/contracts";
import { describe, expect, it } from "vitest";
import seedFile from "../../../db/seed-data/ingredients.json" with { type: "json" };
import corpusFile from "./products.corpus.it.json" with { type: "json" };
import { buildProductIndex, matchProduct, PRODUCT_NAMES, type ProductCatalog, type ProductFood, type ProductInput } from "./product-matcher.ts";

/**
 * The labelled products of docs/algoritmi/prodotti.md §6, on the catalogue of the seed file. Written
 * by hand for this test, none comes from a shop: real brands are there because the rules name them,
 * the packages and the pairs are made up. `food` is the right ingredient, null when the catalogue
 * has none or the name alone cannot tell; `trap` marks the flavours, prepared foods, other uses and
 * ambiguous names; `brandTells` the traps that only their brand gives away.
 */
declare const process: { stdout: { write(text: string): unknown } };

interface SeedFood {
  key: string;
  name: string;
  dimension: ProductFood["dimension"];
  department: string;
  parent?: string;
  plural?: string;
  varieties?: string[];
  aliases?: string[];
  plurals?: string[];
  regional?: string[];
  abbreviations?: string[];
  allergens: ProductFood["allergens"];
  mayContain?: ProductFood["mayContain"];
}
interface Row {
  food: string | null;
  name: string;
  /** Null: the shop shows none. Undefined only in the tests below: nobody said. */
  brand: string | null | undefined;
  /** The package as sold; null when it is sold by weight or the shop doesn't say. */
  amount: number | null;
  unit: Unit | null;
  multipack?: number;
  variableWeight?: boolean;
  trap?: boolean;
  brandTells?: boolean;
}
const seed = seedFile as SeedFood[];
const rows = corpusFile as Row[];
const catalog: ProductCatalog = {
  ingredients: seed.map((f) => ({
    id: f.key, key: f.key, name: f.name, plural: f.plural ?? null, dimension: f.dimension, department: f.department, parentId: f.parent ?? null,
    varieties: f.varieties ?? null, allergens: f.allergens ?? null, mayContain: f.mayContain ?? [],
  })),
  aliases: seed.flatMap((f) => [...(f.aliases ?? []), ...(f.plurals ?? []), ...(f.regional ?? []), ...(f.abbreviations ?? [])].map((alias) => ({ alias: alias.toLowerCase(), ingredientId: f.key }))),
};
const index = buildProductIndex(catalog);
const input = (over: Partial<ProductInput> & { name: string }): ProductInput => ({ brand: null, amount: 500, unit: "g", multipack: null, variableWeight: false, ...over });
const read = (r: Row) => matchProduct(index, { name: r.name, brand: r.brand, amount: r.amount, unit: r.unit, multipack: r.multipack ?? null, variableWeight: r.variableWeight ?? false });

describe("the labelled products", () => {
  it("has enough rows, and only foods of the catalogue", () => {
    expect(rows.length).toBeGreaterThanOrEqual(1300);
    expect(rows.filter((r) => r.trap).length).toBeGreaterThanOrEqual(740);
    expect(rows.filter((r) => r.food && !index.foods.has(r.food))).toEqual([]);
  });

  it("no sure link is wrong; the recall is reported", () => {
    const wrong: string[] = [];
    const missed: string[] = [];
    let linked = 0;
    for (const r of rows) {
      const m = read(r);
      if (m.ingredientId && m.ingredientId !== r.food) wrong.push(`${r.name} [${r.brand ?? ""}] → ${m.ingredientId}, not ${r.food}`);
      else if (m.ingredientId) linked++;
      else if (r.food) missed.push(`${r.name} → ${m.candidates.map((c) => `${c.id} (${c.why})`).join(", ") || "nothing"}`);
    }
    const linkable = rows.filter((r) => r.food).length;
    process.stdout.write(`products: ${rows.length} rows, ${linked} sure and right, ${wrong.length} wrong, recall ${linked}/${linkable} = ${((100 * linked) / linkable).toFixed(1)}%\nmissed:\n  ${missed.join("\n  ")}\n`);
    expect(wrong).toEqual([]);
    expect(linked / linkable).toBeGreaterThanOrEqual(0.85);
  });

  it("no trap links without its brand or with a shop's own label either, unless only the brand tells", () => {
    const wrong = rows.filter((r) => r.trap && !r.brandTells).flatMap((r) => [null, "Coop"].map((brand) => ({ ...r, brand })).filter((x) => { const id = read(x).ingredientId; return id && id !== r.food; }).map((x) => `${x.name} [${x.brand ?? ""}] ${x.amount} ${x.unit}`));
    expect(wrong).toEqual([]);
  });

  it("nothing links with a brand nobody has listed", () => {
    expect(rows.filter((r) => read({ ...r, brand: "Marca Inventata" }).ingredientId)).toEqual([]);
  });

  it("nothing links when nobody said the brand: what would have linked proposes that food", () => {
    const silent = rows.map((r) => ({ r, m: read({ ...r, brand: undefined }) }));
    expect(silent.filter(({ m }) => m.ingredientId)).toEqual([]);
    for (const { r, m } of silent) {
      const shown = read({ ...r, brand: null }).ingredientId;
      if (shown) expect(m.candidates, r.name).toEqual([{ id: shown, why: "brand_missing" }]);
    }
  });
});

it("every reviewed product name is of a food in the catalogue", () => {
  const keys = new Set(seed.map((f) => f.key));
  expect(Object.keys(PRODUCT_NAMES).filter((k) => !keys.has(k))).toEqual([]);
});

const why = (over: Partial<ProductInput> & { name: string }) => matchProduct(index, input(over)).candidates.map((c) => `${c.id}: ${c.why}`);
const sure = (over: Partial<ProductInput> & { name: string }) => matchProduct(index, input(over)).ingredientId;

describe("what a doubtful product proposes", () => {
  it("the food its name starts with, never the flavour", () => {
    expect(why({ name: "Biscotti al burro 300 g" })).toEqual(["biscotti-secchi: extra_words"]);
    expect(why({ name: "Mozzarella light 125 g" })).toEqual(["mozzarella: extra_words"]);
  });

  it("both foods, when the name belongs to two", () => {
    expect(why({ name: "Panna 200 ml", unit: "ml" })).toEqual(["panna-fresca: several_foods", "panna-cucina: several_foods"]);
  });

  it("nothing for what is not food", () => {
    expect(matchProduct(index, input({ name: "Shampoo al miele 250 ml", unit: "ml" }))).toEqual({ ingredientId: null, candidates: [] });
  });

  it("the reason that stops a name the catalogue knows", () => {
    expect(why({ name: "Limone 1 l", amount: 1, unit: "l" })).toEqual(["limone: unit"]);
    expect(why({ name: "Burro 200 g", brand: "Prova Vegan" })).toEqual(["burro: brand_unknown"]);
    expect(why({ name: "Melanzane 280 g", brand: "Orto Finto" })).toEqual(["melanzana: form_unknown"]);
    expect(why({ name: "Noci 500 g" })).toEqual(["noci: form_unknown"]);
    expect(why({ name: "Acqua 1,5 l", unit: "l" })).toEqual(["acqua: generic_name"]);
    expect(why({ name: "Latte in polvere 800 g", amount: 800 })).toEqual(["latte-polvere: generic_name"]);
  });
});

describe("what is taken off the name", () => {
  it("a brand, only when it is a proper name", () => {
    expect(sure({ name: "Granarolo Burro 250 g", brand: "Granarolo" })).toBe("burro");
    expect(why({ name: "Latteria Prova Burro 250 g", brand: "Latteria Prova" })).toEqual(["burro: brand_unknown"]);
    expect(sure({ name: "Latteria Prova Burro 250 g" })).toBeNull();
    expect(sure({ name: "Frutta Viva Yogurt fragole fresche 125 g", brand: "Frutta Viva Yogurt" })).toBeNull();
  });

  it("formats, but not the zeros of the flour", () => {
    expect(sure({ name: "FARINA 00 KG 1", amount: 1, unit: "kg" })).toBe("farina-00");
    expect(sure({ name: "FARINA 0 KG 1", amount: 1, unit: "kg" })).toBe("farina-0");
  });

  it("words that hold for one food only", () => {
    expect(sure({ name: "Uova fresche medie 6 pz", amount: 6, unit: "piece" })).toBe("uovo");
    expect(sure({ name: "Pasta sfoglia fresca 230 g" })).toBeNull();
    expect(sure({ name: "Spaghetti freschi 250 g" })).toBeNull();
  });
});

describe("the brand", () => {
  it("none, a shop's own label or a producer known for that food are fine, sent apart or in the name", () => {
    expect(sure({ name: "Mozzarella 125 g" })).toBe("mozzarella");
    expect(sure({ name: "Mozzarella 125 g", brand: "CONAD" })).toBe("mozzarella");
    expect(sure({ name: "Mozzarella 125 g", brand: "Vallelata" })).toBe("mozzarella");
    expect(sure({ name: "Vallelata mozzarella 125 g" })).toBe("mozzarella");
    expect(sure({ name: "Riso Gallo riso Carnaroli 1 kg", brand: "Riso Gallo" })).toBe("riso-carnaroli");
    expect(sure({ name: "Marmellata 340 g", brand: "Rigoni di Asiago" })).toBeNull();
    expect(sure({ name: "Miele 500 g", brand: "Rigoni di Asiago" })).toBe("miele");
  });

  it("any other one leaves it in doubt, with the food proposed first", () => {
    for (const brand of ["Naturli'", "Simply V", "Marca Mai Vista", "Barilla"]) expect(why({ name: "Mozzarella 125 g", brand })).toEqual(["mozzarella: brand_unknown"]);
    expect(why({ name: "Barilla mozzarella 125 g" })).toEqual(["mozzarella: brand_unknown"]);
    expect(why({ name: "Zuegg pesche 1 kg", brand: "Coop", amount: 1, unit: "kg" })).toEqual(["pesca: brand_unknown"]);
    expect(sure({ name: "Fragole", brand: "Müller", variableWeight: true })).toBeNull();
  });

  it("none on the shelf is an answer, silence is not, even with a brand we know in the name", () => {
    expect(sure({ name: "Mozzarella 125 g", brand: null })).toBe("mozzarella");
    for (const brand of [undefined, ""]) {
      expect(why({ name: "Mozzarella 125 g", brand })).toEqual(["mozzarella: brand_missing"]);
      expect(why({ name: "Vallelata mozzarella 125 g", brand })).toEqual(["mozzarella: brand_missing"]);
    }
  });

  it("a word that stands for no brand is a brand we don't know", () => {
    for (const brand of ["Senza marca", "SENZA MARCA", "Generico", "N/D", "n.d.", "-", "--", "?"]) expect(why({ name: "Mozzarella 125 g", brand })).toEqual(["mozzarella: brand_unknown"]);
  });

  it("is the last objection: the others say more", () => {
    expect(why({ name: "Melanzane 280 g", brand: undefined, amount: 280 })).toEqual(["melanzana: form_unknown"]);
    expect(why({ name: "Barilla mozzarella 125 g", brand: undefined })).toEqual(["mozzarella: brand_unknown"]);
    expect(why({ name: "Melanzane 280 g", brand: "Ponti", amount: 280 })).toEqual(["melanzana: form_unknown"]);
  });
});

describe("the package", () => {
  it("fruit by the kilo or loose is fruit, in a small pack it may be a jar, dried or a flavour", () => {
    expect(sure({ name: "Pesche 1 kg", amount: 1, unit: "kg" })).toBe("pesca");
    expect(sure({ name: "Pesche 1000 g", amount: 1000 })).toBe("pesca");
    expect(sure({ name: "Pesche", amount: null, unit: "kg", variableWeight: true })).toBe("pesca");
    expect(sure({ name: "Banana 200 g", amount: 200 })).toBeNull();
    expect(sure({ name: "Pesche 3x400 g", amount: 1.2, unit: "kg", multipack: 3 })).toBeNull();
    expect(sure({ name: "Pesche", amount: null, unit: "kg" })).toBeNull();
  });

  it("the same package reads the same in any unit", () => {
    for (const [name, g] of [["Pesche", 820], ["Melanzane", 280], ["Albicocche", 200], ["Pesche", 1500], ["Rucola", 100], ["Rucola", 5], ["Curry", 30], ["Curry", 350]] as const) {
      const inG = matchProduct(index, input({ name: `${name} ${g} g`, amount: g }));
      expect(matchProduct(index, input({ name: `${name} ${g} g`, amount: g / 1000, unit: "kg" }))).toEqual(inG);
    }
    expect(sure({ name: "Pesche 820 g", amount: 0.82, unit: "kg" })).toBeNull();
  });

  it("«omogeneizzato» is harmless for milk only", () => {
    expect(sure({ name: "Latte intero omogeneizzato 1 l", amount: 1, unit: "l" })).toBe("latte-intero");
    expect(sure({ name: "Omogeneizzato prosciutto cotto 80 g", amount: 80 })).toBeNull();
    expect(sure({ name: "Omogeneizzato mele 1 kg", amount: 1, unit: "kg" })).toBeNull();
  });

  it("«vaschetta» doesn't make fruit fresh, and isn't taken off in front", () => {
    for (const name of ["Vaschetta limone 500 g", "Vaschetta cocco 1 kg", "Vaschetta cioccolato fondente 300 g", "Limone vaschetta 500 g"]) expect(sure({ name, amount: 1000 })).toBeNull();
    expect(sure({ name: "Prosciutto cotto in vaschetta 100 g", amount: 100 })).toBe("prosciutto-cotto");
  });

  it("a few pieces are fruit, many are tea bags or capsules", () => {
    expect(sure({ name: "Limoni 4 pz", amount: 4, unit: "piece" })).toBe("limone");
    expect(sure({ name: "Limone 1 pz", amount: 1, unit: "piece" })).toBe("limone");
    expect(sure({ name: "Limone 3 pz", amount: 3, unit: "piece" })).toBeNull();
    expect(sure({ name: "Limone 20 pz", amount: 20, unit: "piece" })).toBeNull();
    expect(sure({ name: "Finocchi 20 pz", amount: 20, unit: "piece" })).toBeNull();
    expect(why({ name: "Miele 4 pz", amount: 4, unit: "piece" })).toEqual(["miele: unit"]);
  });

  it("eggs come by the box, chocolate ones by weight or in threes", () => {
    expect(sure({ name: "Uova 6 pz", amount: 6, unit: "piece" })).toBe("uovo");
    expect(why({ name: "Uova 3 pz", amount: 3, unit: "piece" })).toEqual(["uovo: pack_size"]);
    expect(why({ name: "Uovo 150 g", amount: 150 })).toEqual(["uovo: unit"]);
    expect(why({ name: "Uovo 6 pz", amount: 6, unit: "piece" })).toEqual(["uovo: pack_size"]);
  });

  it("a size or a unit nobody sells that food in is a flavour or something else", () => {
    expect(why({ name: "Curry 150 g", amount: 150 })).toEqual(["curry: pack_size"]);
    expect(why({ name: "Curry 250 ml", amount: 250, unit: "ml" })).toEqual(["curry: unit"]);
    expect(why({ name: "Rum 100 g", amount: 100 })).toEqual(["rum: unit"]);
    expect(why({ name: "Rum 10 ml", amount: 10, unit: "ml" })).toEqual(["rum: pack_size"]);
    expect(sure({ name: "Rum 70 cl", amount: 70, unit: "cl" })).toBe("rum");
    expect(why({ name: "Vino rosso 250 g", amount: 250 })).toEqual(["vino-rosso: unit"]);
    expect(why({ name: "Petto di tacchino 120 g", amount: 120 })).toEqual(["petto-tacchino: pack_size"]);
    expect(sure({ name: "Petto di tacchino 400 g", amount: 400 })).toBe("petto-tacchino");
    expect(why({ name: "Curry 30 g", amount: null })).toEqual(["curry: pack_size"]);
  });

  it("by weight too, a little meat or fish is sliced or smoked, and a pinch of a vegetable is something else", () => {
    const loose = (name: string, kg: number | null) => why({ name, amount: kg, unit: "kg", variableWeight: true });
    for (const [name, kg, id] of [["Petto di pollo", 0.1, "petto-pollo"], ["Petto di tacchino", 0.39, "petto-tacchino"], ["Roast beef", 0.3, "roastbeef"], ["Salmone", 0.1, "salmone"], ["Zucca", 0.02, "zucca"]] as const) {
      expect(loose(name, kg)).toEqual([`${id}: pack_size`]);
      expect(sure({ name, amount: kg * 1000, unit: "g", variableWeight: true })).toBeNull();
      expect(sure({ name, amount: 0.4, unit: "kg", variableWeight: true })).toBe(id);
    }
    expect(loose("Petto di pollo", null)).toEqual(["petto-pollo: pack_size"]);
    expect(sure({ name: "Petto di pollo", amount: 0.2, unit: "kg", variableWeight: true })).toBe("petto-pollo");
    // Cold cuts are sold in slices, so they have no minimum.
    expect(sure({ name: "Prosciutto cotto", amount: 0.1, unit: "kg", variableWeight: true })).toBe("prosciutto-cotto");
    expect(sure({ name: "Zucca", amount: 1, unit: "piece", variableWeight: true })).toBe("zucca");
  });

  it("beans that are dry or cooked under one name need the word", () => {
    expect(why({ name: "Fagioli neri 400 g", amount: 400 })).toEqual(["fagioli-neri: form_unknown"]);
    expect(sure({ name: "Fagioli neri in scatola 400 g", amount: 400 })).toBe("fagioli-neri");
  });
});
