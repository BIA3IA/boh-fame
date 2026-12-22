import type { Unit } from "@boh/contracts";
import { describe, expect, it } from "vitest";
import seedFile from "../../../db/seed-data/ingredients.json" with { type: "json" };
import corpusFile from "./products.corpus.it.json" with { type: "json" };
import { buildProductIndex, matchProduct, PRODUCT_NAMES, type ProductCatalog, type ProductFood, type ProductInput } from "./product-matcher.ts";

/**
 * The labelled products of docs/algoritmi/prodotti.md §5, on the catalogue of the seed file. Names
 * and brands are written by hand for this test, none comes from a shop; a few well-known «free from»
 * brands are there because the rules name them. `food` is the right ingredient, null when the catalogue has none or the name alone cannot tell; `trap` marks the
 * flavours, prepared foods, other uses and ambiguous names.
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
  brand: string | null;
  unit: Unit | null;
  variableWeight?: boolean;
  trap?: boolean;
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
const input = (over: Partial<ProductInput> & { name: string }): ProductInput => ({ brand: null, unit: "g", variableWeight: false, ...over });
const read = (r: Row) => matchProduct(index, input({ name: r.name, brand: r.brand, unit: r.unit, variableWeight: r.variableWeight ?? false }));

describe("the labelled products", () => {
  it("has enough rows, and only foods of the catalogue", () => {
    expect(rows.length).toBeGreaterThanOrEqual(850);
    expect(rows.filter((r) => r.trap).length).toBeGreaterThanOrEqual(500);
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
    expect(why({ name: "Limone 1 l", unit: "l" })).toEqual(["limone: unit"]);
    expect(why({ name: "Burro 200 g", brand: "Prova Vegan" })).toEqual(["burro: special_brand"]);
    expect(why({ name: "Melanzane 280 g", brand: "Orto Finto" })).toEqual(["melanzana: form_unknown"]);
    expect(why({ name: "Noci 500 g" })).toEqual(["noci: form_unknown"]);
    expect(why({ name: "Acqua 1,5 l", unit: "l" })).toEqual(["acqua: generic_name"]);
  });
});

describe("what is taken off the name", () => {
  it("a brand, only when it is a proper name", () => {
    expect(sure({ name: "Latteria Prova Burro 250 g", brand: "Latteria Prova" })).toBe("burro");
    expect(sure({ name: "Latteria Prova Burro 250 g" })).toBeNull();
    expect(sure({ name: "Frutta Viva Yogurt fragole fresche 125 g", brand: "Frutta Viva Yogurt" })).toBeNull();
  });

  it("formats, but not the zeros of the flour", () => {
    expect(sure({ name: "FARINA 00 KG 1", unit: "kg" })).toBe("farina-00");
    expect(sure({ name: "FARINA 0 KG 1", unit: "kg" })).toBe("farina-0");
  });

  it("words that hold for one food only", () => {
    expect(sure({ name: "Uova fresche medie 6 pz", unit: "piece" })).toBe("uovo");
    expect(sure({ name: "Pasta sfoglia fresca 230 g" })).toBeNull();
    expect(sure({ name: "Spaghetti freschi 250 g" })).toBeNull();
  });
});

it("fruit by the kilo or loose is fruit, in a small pack it may be a jar, dried or a flavour", () => {
  expect(sure({ name: "Pesche 1 kg", unit: "kg" })).toBe("pesca");
  expect(sure({ name: "Pesche", variableWeight: true })).toBe("pesca");
  expect(sure({ name: "Pesche 820 g" })).toBeNull();
  expect(sure({ name: "Banana 200 g" })).toBeNull();
});
