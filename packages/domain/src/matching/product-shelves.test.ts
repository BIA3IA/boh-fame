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

it("a category nobody has listed leaves the name to decide, as without one", () => {
  expect(shelfOf("Reparto inventato")).toBeNull();
  for (const brand of [null, "Marca Inventata"]) expect(food("Reparto inventato", "Farina 00 1 kg", { brand, amount: 1000 })).toBe(food(null, "Farina 00 1 kg", { brand, amount: 1000 }));
});
