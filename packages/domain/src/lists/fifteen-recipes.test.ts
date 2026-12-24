import type { Department, ItemUncertainty, Unit } from "@boh/contracts";
import { describe, expect, it } from "vitest";
import conversionsFile from "../../../db/seed-data/unit-conversions.json" with { type: "json" };
import seedFile from "../../../db/seed-data/ingredients.json" with { type: "json" };
import { computeQuote, type EngineConversion, type EngineLine, type EngineProduct } from "../cost/engine.ts";
import { input, line, observation, product, recipe } from "../cost/fixtures.ts";
import { parseIngredientLine } from "../ingredient-line.ts";
import { buildMatcherIndex, matchLine } from "../matching/matcher.ts";
import { buildProductIndex, matchProduct, type ProductFood } from "../matching/product-matcher.ts";
import { dimensionOf } from "../quantity.ts";
import { defaultScaling } from "../recipe-text.ts";
import { buildListItems } from "./build.ts";
import { PRODUCTS, RECIPES } from "./fifteen-recipes.fixtures.ts";

/** The seed's foods and conversions, the reader, both matchers, the engine and the rows: as the app does, without a database. */
type SeedFood = Pick<ProductFood, "key" | "name" | "dimension" | "allergens"> & { department: Department } & Record<"parent" | "plural" | "boughtAs", string | undefined> &
  Record<"varieties" | "aliases" | "plurals" | "regional" | "abbreviations", string[] | undefined> & {
    mayContain?: ProductFood["mayContain"];
    accepted?: boolean;
    substitutes?: Array<{ key: string; ratio: string }>;
  };
type SeedConversion = { ingredient: string | null; from: string; to: Unit; factor: string; size?: string; provenance: string };

const seed = seedFile as unknown as SeedFood[];
const byKey = new Map(seed.map((f) => [f.key, f]));
const aliases = seed.flatMap((f) => [...(f.aliases ?? []), ...(f.plurals ?? []), ...(f.regional ?? []), ...(f.abbreviations ?? [])].map((alias) => ({ alias: alias.toLowerCase(), ingredientId: f.key })));
const ingredients = seed.map((f) => ({
  id: f.key, key: f.key, name: f.name, plural: f.plural ?? null, dimension: f.dimension, department: f.department, parentId: f.parent ?? null,
  varieties: f.varieties ?? null, allergens: f.allergens ?? null, mayContain: f.mayContain ?? [],
}));
const lineIndex = buildMatcherIndex({ ingredients, aliases });
const productIndex = buildProductIndex({ ingredients, aliases });

const UNITS: ReadonlySet<string> = new Set(["g", "kg", "ml", "l", "piece"]);
const own: EngineConversion[] = (conversionsFile as unknown as SeedConversion[])
  .filter((c) => !c.size)
  .map((c) => ({ ingredientId: c.ingredient, fromUnit: UNITS.has(c.from) ? (c.from as Unit) : null, fromUnitText: UNITS.has(c.from) ? null : c.from, toUnit: c.to, factor: c.factor, provenance: c.provenance }));
const isDensity = (c: EngineConversion) => c.fromUnit !== null && [dimensionOf(c.fromUnit), dimensionOf(c.toUnit)].sort().join() === "mass,volume";
/** A child without a density has its parent's, as in `loadConversions`. */
const conversions = [
  ...own,
  ...seed.flatMap((f) => (!f.parent || own.some((c) => c.ingredientId === f.key && isDensity(c)) ? [] : own.filter((c) => c.ingredientId === f.parent && isDensity(c)).map((c) => ({ ...c, ingredientId: f.key })))),
];

const shelf = PRODUCTS.map(([name, brand, amount, unit, category, food, more]) => ({
  name,
  food,
  loose: more?.loose ?? false,
  usable: { value: String(unit === "cl" ? amount * 10 : amount), unit: (unit === "cl" ? "ml" : unit) as Unit },
  found: matchProduct(productIndex, { name, brand, amount, unit, multipack: null, variableWeight: more?.loose ?? false, category }).ingredientId,
}));

function engineLines(text: string): EngineLine[] {
  const parsed = parseIngredientLine(text);
  return matchLine(lineIndex, parsed).items.map((item) => {
    const food = item.ingredientId ? byKey.get(item.ingredientId) : undefined;
    const children = food ? seed.filter((x) => x.parent === food.key && x.accepted !== false).map((x) => x.key) : [];
    return line(item.name, item.ingredientId, parsed.quantityMax, parsed.unit, {
      unitText: parsed.unitText,
      quantityKind: parsed.quantityKind,
      quantityMin: parsed.quantityMin,
      scaling: defaultScaling(parsed.quantityKind),
      baseDimension: food?.dimension ?? null,
      ingredientName: food?.name ?? null,
      ...(food && children.length ? { acceptedIngredientIds: [food.key, ...children] } : {}),
      ...(food?.boughtAs ? { boughtAs: food.boughtAs } : {}),
      ...(food?.substitutes ? { substitutes: food.substitutes.map((x) => ({ ingredientId: x.key, name: byKey.get(x.key)!.name, ratio: x.ratio })) } : {}),
    });
  });
}

function rows(elsewhere: { products: EngineProduct[]; notStocked: string[] } = { products: [], notStocked: [] }) {
  const products = shelf.flatMap((p) => (p.found ? [product(p.found, p.usable, { name: p.name, variableWeight: p.loose })] : []));
  const result = computeQuote(
    input({
      recipes: Object.values(RECIPES).map((texts) => recipe(texts.flatMap(engineLines))),
      products: [...products, ...elsewhere.products],
      notStocked: elsewhere.notStocked,
      observations: products.map((p) => observation(p, 250)),
      conversions,
      excludedIngredients: [{ ingredientId: "acqua", reason: "tap_water" }],
    }),
  );
  return buildListItems(
    { requirements: result.requirements, purchaseLines: result.purchaseLines, possibleLines: result.possibleLines, missingUnresolved: result.costs.missingPurchase.unresolved },
    { lineRecipe: new Map(), departmentOfIngredient: (id) => (id ? byKey.get(id)!.department : "altro"), hasStore: true },
  ).items;
}

describe("a list of fifteen recipes in a discount shop (spesa.md §5.7)", () => {
  it("every product is the food it truly is, or none", () => {
    expect(shelf.filter((p) => p.found !== p.food).map((p) => [p.name, p.found])).toEqual([]);
  });

  it("only the lines that say too little ask which food they are", () => {
    const unknown = Object.values(RECIPES).flat().filter((t) => engineLines(t).some((l) => l.ingredientId === null));
    expect(unknown).toEqual(["1 peperoncino", "pane tostato q.b."]);
  });

  it("a row without a price is one the shop has nothing for, or a food nobody can tell", () => {
    const items = rows();
    const without: Partial<Record<ItemUncertainty, string[]>> = {};
    for (const i of items) if (!i.product) (without[i.uncertainty!] ??= []).push(i.name);
    for (const names of Object.values(without)) names.sort();
    expect(without).toEqual({
      no_product: ["aneto", "baccello di vaniglia", "brodo vegetale", "paprika affumicata"],
      ingredient_unresolved: ["pane tostato", "peperoncino"],
    });
    expect(items).toHaveLength(88);
  });

  it("a price is of a sensible amount: nobody buys eight packs of herbs", () => {
    const packs = Object.fromEntries(rows().flatMap((i) => (i.product && i.product.packages > 2 ? [[i.name, i.product.packages]] : [])));
    // 750 g of cheese in tubs of 200 g; the three rolls the recipes ask for.
    expect(packs).toEqual({ "formaggio fresco spalmabile": 4, "pasta sfoglia": 3 });
  });

  it("what other shops have and this one never had is «not in store»", () => {
    const smoked = product("paprika-affumicata", { value: "40", unit: "g" });
    expect(rows({ products: [smoked], notStocked: [smoked.productId] }).find((i) => i.name === "paprika affumicata")).toMatchObject({ product: null, uncertainty: "not_in_store" });
  });
});
