import type { ItemSeen, ShoppingItem, ShoppingList } from "@boh/contracts";
import { describe, expect, it } from "vitest";
import { amountChangedText, asksPantry, departmentCost, goneText, groupByDepartment, groupByRecipe, listAsText, listRecipes, listTotal, needText, productText, recipesText, reservedText, restockText, rowQtyLabel, rowReason, spanLabel, withListRecipes, withTicks } from "./text.ts";

const ts = "2026-12-17T10:00:00.000Z";
const item = (over: Partial<ShoppingItem>): ShoppingItem => ({
  id: crypto.randomUUID(),
  origin: "manual",
  content: null,
  restock: null,
  name: "x",
  quantityText: null,
  department: "altro",
  note: null,
  checked: false,
  checkedAt: null,
  checkVersion: 0,
  checkedBy: null,
  addedBy: null,
  state: "needed",
  topUp: null,
  paidCents: null,
  addedToPantry: null,
  version: 0,
  createdAt: ts,
  updatedAt: ts,
  ...over,
});

const spaghetti = item({
  origin: "recipe",
  name: "Spaghetti",
  department: "dispensa",
  content: {
    key: "k",
    requirementIds: ["k"],
    ingredientId: null,
    name: "Spaghetti",
    department: "dispensa",
    required: { value: "540", unit: "g" },
    missing: { value: "490", unit: "g" },
    hasUnknownPart: false,
    product: {
      productId: "11111111-1111-4111-8111-111111111111",
      name: "Spaghetti",
      brand: null,
      packageLabel: "500 g",
      packages: 1,
      purchased: { value: "500", unit: "g" },
      leftover: { value: "10", unit: "g" },
      costCents: 119,
      estimatedCostCents: 119,
      observedAt: ts,
      sourceType: "demo",
      fresh: true,
    },
    uncertainty: null,
    recipes: [],
  },
});

describe("list text", () => {
  it("shows needed and missing apart", () => {
    expect(needText(spaghetti)).toBe("servono 540\u00a0g · ne mancano 490\u00a0g");
  });

  it("an amount without a weight is said in the recipe's words", () => {
    const rolls = { ...spaghetti.content!, required: null, missing: null, hasUnknownPart: true, unmeasured: { amounts: [{ unit: "rotolo", value: "2" }], toTaste: false } };
    expect(needText(item({ origin: "recipe", content: rolls }))).toBe("2\u00a0rotoli");
    expect(needText(item({ origin: "recipe", content: { ...rolls, unmeasured: undefined } }))).toBe("q.b.");
  });

  it("counts pieces in the recipe's own word, rounded up to whole ones (docs/decisions.md, «Lista: dosi scritte e pezzi interi»)", () => {
    const garlic = { unit: "spicchio", pieces: "0.1" };
    expect(rowQtyLabel({ value: "0.7", unit: "piece" }, garlic)).toBe("7\u00a0spicchi");
    expect(rowQtyLabel({ value: "0.1", unit: "piece" }, garlic)).toBe("1\u00a0spicchio");
    expect(rowQtyLabel({ value: "0.65", unit: "piece" }, garlic)).toBe("7\u00a0spicchi");
    expect(rowQtyLabel({ value: "6.75", unit: "piece" }, { unit: "foglia", pieces: "1" })).toBe("7\u00a0foglie");
    expect(rowQtyLabel({ value: "2.5", unit: "piece" })).toBe("3\u00a0pz");
    expect(rowQtyLabel({ value: "3", unit: "piece" })).toBe("3\u00a0pz");
    expect(rowQtyLabel({ value: "540", unit: "g" }, garlic)).toBe("540\u00a0g");
    const leaves = item({ origin: "recipe", content: { ...spaghetti.content!, required: { value: "6.75", unit: "piece" }, missing: { value: "6.5", unit: "piece" }, countUnit: { unit: "foglia", pieces: "1" } } });
    // 6,75 and 6,5 are both 7 leaves to buy: one number is enough.
    expect(needText(leaves)).toBe("servono 7\u00a0foglie");
  });

  it("keeps a number with its unit, in a package label too", () => {
    expect(productText(spaghetti)).toBe("1 × 500\u00a0g");
  });

  it("does not say the food's name twice, and keeps the product's when it is another", () => {
    const of = (over: Partial<NonNullable<NonNullable<ShoppingItem["content"]>["product"]>>) =>
      productText({ ...spaghetti, content: { ...spaghetti.content!, product: { ...spaghetti.content!.product!, ...over } } });
    expect(of({ brand: "Marca Demo" })).toBe("1 × Marca Demo · 500\u00a0g");
    expect(of({ name: "SPAGHETTI", brand: "Marca Demo" })).toBe("1 × Marca Demo · 500\u00a0g");
    expect(of({ name: "Spaghetti n. 5", brand: "Marca Demo" })).toBe("1 × Spaghetti n. 5 (Marca Demo) · 500\u00a0g");
    expect(of({ packageLabel: "1 pezzo" })!.replaceAll("\u00a0", " ")).toBe("1 × Spaghetti · 1 pezzo");
    // «1 × 2 x 125 g» would read as a sum.
    expect(of({ packageLabel: "2 x 125 g" })!.replaceAll("\u00a0", " ")).toBe("1 × Spaghetti · 2 x 125 g");
  });

  it("names all the recipes of a row in full", () => {
    const forRecipes = (...titles: string[]) => item({ origin: "recipe", content: { ...spaghetti.content!, recipes: titles.map((title, n) => ({ recipeId: `r${n}`, title })) } });
    const long = "Polpette al sugo della nonna, la ricetta originale con il pane";
    expect(recipesText(forRecipes(long, "Carbonara", "Riso"))).toBe(`per ${long}, Carbonara, Riso`);
    expect(recipesText(item({ name: "Tovaglioli" }))).toBeNull();
    expect(recipesText(forRecipes())).toBeNull();
  });

  it("groups by department in the editorial order", () => {
    const groups = groupByDepartment([item({ name: "Tovaglioli" }), spaghetti, item({ name: "Mele", department: "ortofrutta" })]);
    expect(groups.map((g) => g.label)).toEqual(["Ortofrutta", "Dispensa", "Altro"]);
  });

  it("names the three new departments in Italian, in shop order", () => {
    const groups = groupByDepartment([
      item({ name: "Vino bianco", department: "bevande" }),
      item({ name: "Pepe nero", department: "spezie_condimenti" }),
      spaghetti,
      item({ name: "Pane casereccio", department: "pane_forno" }),
    ]);
    expect(groups.map((g) => g.label)).toEqual(["Pane e forno", "Dispensa", "Spezie e condimenti", "Bevande"]);
  });

  it("puts a department it does not know under «Altro» instead of losing the row", () => {
    const future = item({ name: "Detersivo", department: "casa" as ShoppingItem["department"] });
    const groups = groupByDepartment([future, item({ name: "Tovaglioli" })]);
    expect(groups.map((g) => [g.label, g.items.map((i) => i.name)])).toEqual([["Altro", ["Detersivo", "Tovaglioli"]]]);
  });

  it("copies only what is needed, with ticks and totals", () => {
    const list = {
      name: "Spesa",
      context: { storeName: "Bottega Demo Alfa" },
      items: [spaghetti, item({ name: "Tovaglioli", checked: true, quantityText: "1 pacco" }), item({ name: "Vecchio", state: "not_needed" })],
      totals: { knownCents: 119, undeterminedRows: 0, complete: true },
    } as unknown as ShoppingList;
    const text = listAsText(list);
    // Plain spaces: pasted elsewhere, «500 g» is found again by who searches it.
    expect(text).not.toContain("\u00a0");
    expect(text).toContain("[ ] Spaghetti — 1 × 500 g");
    const forCarbonara = { ...spaghetti, content: { ...spaghetti.content!, recipes: [{ recipeId: "r1", title: "Carbonara" }] } };
    expect(listAsText({ ...list, items: [forCarbonara] })).not.toContain("per Carbonara");
    expect(listAsText({ ...list, items: [forCarbonara], recipeTitles: ["Carbonara", "Torta salata"] })).toContain("[ ] Spaghetti — 1 × 500 g · per Carbonara");
    expect(text).toContain("[x] Tovaglioli — 1 pacco");
    expect(text).not.toContain("Vecchio");
    expect(text).toContain("Da spendere: 1,19 €");
  });

  it("keeps the source and licence of provider prices in the copied text (ODbL)", () => {
    const priced = { ...spaghetti, content: { ...spaghetti.content!, product: { ...spaghetti.content!.product!, sourceType: "provider" as const, attribution: { providerKey: "open-prices", label: "Open Prices (Open Food Facts)", licence: "ODbL", url: "https://prices.openfoodfacts.org" } } } };
    const list = { name: "Spesa", context: { storeName: "Negozio" }, items: [priced], totals: { knownCents: 119, undeterminedRows: 0, complete: true } } as unknown as ShoppingList;
    expect(listAsText(list)).toContain("Prezzi: Open Prices (Open Food Facts), licenza ODbL (https://prices.openfoodfacts.org)");
    expect(listAsText({ ...list, items: [spaghetti] })).not.toContain("Prezzi:");
  });
});

describe("«Da ricomprare» rows (frigo.md §8.2)", () => {
  const content = { key: "restock:x", requirementIds: [], ingredientId: crypto.randomUUID(), name: "olio", department: "spezie_condimenti" as const, hasUnknownPart: false, product: null, uncertainty: null, recipes: [] };
  it("say why, and how much only when something says it", () => {
    const finished = item({ origin: "restock", name: "olio", content: { ...content, required: { value: "1", unit: "l" }, missing: { value: "1", unit: "l" } }, restock: { reason: "finished", recorded: null, threshold: null } });
    expect(restockText(finished)).toBe("da ricomprare · è finito");
    expect(needText(finished)).toBe("da comprare: 1\u00a0l");
    const unknown = item({ origin: "restock", name: "olio", content: { ...content, required: null, missing: null, hasUnknownPart: true }, restock: { reason: "missing", recorded: null, threshold: null } });
    expect(restockText(unknown)).toBe("da ricomprare · non era in dispensa");
    expect(needText(unknown)).toBeNull();
    const looked = item({ origin: "restock", name: "riso", content: { ...content, required: null, missing: null }, restock: { reason: "looked", recorded: null, threshold: null } });
    expect(restockText(looked)).toBe("aggiunto prima di uscire");
    expect(restockText(item({ origin: "recipe", name: "olio" }))).toBeNull();
  });
});

describe("restockNames", () => {
  it("a short Italian list of what goes in", async () => {
    const { restockNames } = await import("./PutInList.tsx");
    expect(restockNames(["olio"])).toBe("olio");
    expect(restockNames(["olio", "latte"])).toBe("olio e latte");
    expect(restockNames(["olio", "latte", "uova"])).toBe("olio, latte e uova");
    expect(restockNames(["olio", "latte", "uova", "sale"])).toBe("olio, latte, uova e un'altra");
    expect(restockNames(["olio", "latte", "uova", "sale", "pane"])).toBe("olio, latte, uova e altre 2");
  });
});

describe("amountChangedText: a tick on an amount that changed (issue #130)", () => {
  const g = (value: string, over: Partial<ItemSeen> = {}): ItemSeen => ({ required: { value, unit: "g" }, missing: { value, unit: "g" }, hasUnknownPart: false, quantityText: null, ...over });
  const pieces = (value: string): ItemSeen => ({ ...g(value), required: { value, unit: "piece" }, missing: { value, unit: "piece" } });
  const none: ItemSeen = { required: null, missing: null, hasUnknownPart: false, quantityText: null };
  const words = (quantityText: string): ItemSeen => ({ ...none, quantityText });
  const said = (seen: ItemSeen, now: ItemSeen) => amountChangedText(seen, now).replaceAll("\u00a0", " ");
  it("says before and now, one or many", () => {
    expect(said(g("200"), g("600"))).toBe("Era 200 g, adesso sono 600 g: spunta non salvata.");
    expect(said(pieces("3"), pieces("1"))).toBe("Era 3 pz, adesso è 1 pz: spunta non salvata.");
    expect(said(pieces("1"), pieces("10"))).toBe("Era 1 pz, adesso sono 10 pz: spunta non salvata.");
    expect(said({ ...none, hasUnknownPart: true }, g("200", { hasUnknownPart: true }))).toBe("Era q.b., adesso sono 200 g + q.b.: spunta non salvata.");
    expect(said(g("200"), { ...none, hasUnknownPart: true })).toBe("Era 200 g, adesso è q.b.: spunta non salvata.");
  });
  it("quotes the words written by hand", () => {
    expect(said(words("2 bottiglie"), words("una cassa"))).toBe("Era «2 bottiglie», adesso è «una cassa»: spunta non salvata.");
  });
  it("says only what it knows: no «era niente»", () => {
    expect(said(words("2 bottiglie"), none)).toBe("La quantità è cambiata: spunta non salvata.");
    expect(said(none, words("6 bottiglie"))).toBe("La quantità è cambiata, adesso è «6 bottiglie»: spunta non salvata.");
  });
});

describe("goneText: a ticked row that is no longer in the list", () => {
  it("says where it went only when the list says so", () => {
    expect(goneText("spaghetti", [], "in dispensa")).toBe("«Spaghetti» non è più nella lista.");
    expect(goneText("spaghetti", ["sale", "Spaghetti"], "in dispensa")).toBe("«Spaghetti» non è più nella lista: è già in dispensa.");
    expect(goneText(null, ["sale"], "in dispensa")).toBe("Una riga che avevi cambiato non è più nella lista.");
  });
});

describe("what the pantry may have (spesa.md §4.3)", () => {
  const { content } = spaghetti;
  const asked = item({ ...spaghetti, content: { ...content!, missing: null, product: null, uncertainty: "pantry_quantity_unknown", pantryCheck: { reason: "unknown_quantity", ifBought: { missing: content!.missing, product: null, uncertainty: "no_store" } } } });
  const listOf = (items: ShoppingItem[], undeterminedRows: number) => ({ items, totals: { knownCents: 250, undeterminedRows, complete: false } }) as unknown as ShoppingList;

  const noPrice = (over: Partial<NonNullable<ShoppingItem["content"]>> = {}, paidCents: number | null = null) =>
    item({ ...spaghetti, id: crypto.randomUUID(), paidCents, content: { ...content!, product: null, uncertainty: "no_product", ...over } });

  it("is a question until answered or put in the cart", () => {
    expect(asksPantry(asked, false)).toBe(true);
    expect(asksPantry(asked, true)).toBe(false);
    expect(asksPantry(item({ ...asked, content: { ...asked.content!, pantryCheck: { ...asked.content!.pantryCheck!, answer: "buy" } } }), false)).toBe(false);
    expect(asksPantry(spaghetti, false)).toBe(false);
  });

  it("the total says apart what is to check and what has no price", () => {
    const counts = (items: ShoppingItem[]) => {
      const { unpriced, toCheck } = listTotal(listOf(items, items.length));
      return [unpriced, toCheck];
    };
    const [a, b] = [noPrice(), noPrice()];
    expect(counts([asked])).toEqual([[], 1]);
    expect(counts([asked, a, b])).toEqual([[a.id, b.id], 1]);
    // A row written by hand never had a price to look for, and one in another row's package costs nothing of its own.
    expect(counts([item({}), noPrice({ uncertainty: "in_other_package" }), item({ ...a, state: "not_needed" })])).toEqual([[], 0]);
  });

  it("the total says «circa» or «almeno» when it is not the whole, and never 0 € for what it does not know", () => {
    const totals = (knownCents: number | null, undeterminedRows: number, estimatedCents?: number | null, unpricedRows?: number) => ({ knownCents, undeterminedRows, estimatedCents, unpricedRows, complete: knownCents !== null && undeterminedRows === 0 });
    const list = (t: ReturnType<typeof totals>, items: ShoppingItem[] = []) => ({ name: "Spesa", context: { storeName: null }, items, totals: t }) as unknown as ShoppingList;
    const show = (t: ReturnType<typeof totals>, items?: ShoppingItem[]) => listTotal(list(t, items)).amount?.replace("\u00a0", " ") ?? null;
    expect(show(totals(250, 0, 250, 0))).toBe("2,50 €");
    expect(show(totals(0, 2, 250, 0))).toBe("circa 2,50 €");
    expect(show(totals(15_000, 9, 15_580, 1), [noPrice()])).toBe("circa 156 €");
    expect(show(totals(100, 1, 100, 1), [noPrice()])).toBe("almeno 1,00 €");
    expect(show(totals(0, 2, 0, 2), [noPrice(), noPrice()])).toBeNull();
    expect(show(totals(null, 2, null, 2), [noPrice()])).toBeNull();
    // A price written by hand is in the sum, and its row is no longer missing one.
    expect(show(totals(100, 1, 100, 1), [noPrice({}, 250)])).toBe("3,50 €");
    // From an older server.
    expect(show(totals(100, 1), [noPrice()])).toBe("almeno 1,00 €");

    expect(listAsText(list(totals(0, 2, 250, 0)))).toMatch(/Da spendere: circa 2,50 €$/);
    expect(listAsText(list(totals(100, 2, 250, 1), [noPrice()]))).toMatch(/Da spendere: circa 2,50 €, senza contare 1 prodotto senza prezzo$/);
    expect(listAsText(list(totals(0, 2, 0, 2), [noPrice(), noPrice()]))).toMatch(/Da spendere: 2 prodotti senza prezzo$/);
  });

  it("a tick still to send on a row said to be at home shows it as bought", () => {
    const home = item({ ...asked, state: "not_needed", content: { ...asked.content!, pantryCheck: { ...asked.content!.pantryCheck!, answer: "have" } } });
    expect(withTicks([home], () => true)[0]!.state).toBe("needed");
    expect(withTicks([home], () => false)[0]).toBe(home);
  });

  it("the copied text says to look in the pantry", () => {
    expect(listAsText({ ...listOf([asked], 1), name: "Spesa", context: { storeName: null } } as unknown as ShoppingList)).toContain("(controlla in dispensa)");
  });
});

describe("what is at home for the meals before the shopping (spesa.md §4.4)", () => {
  const meal = (id: string, date: string, released = false) => ({ id, date, slot: "dinner" as const, title: "Pasta", released });
  const kept = (...reserved: Array<{ mealId: string; quantity: { value: string; unit: "g" | "piece" } }>) => ({ ...spaghetti, content: { ...spaghetti.content!, reserved } });
  const g = (mealId: string, value: string) => ({ mealId, quantity: { value, unit: "g" as const } });

  it("says how much and for which meal, or for how many", () => {
    expect(reservedText(kept(g("a", "200")), [meal("a", "2026-12-23")])).toBe("200\u00a0g in dispensa già per mercoledì 23 a cena");
    expect(reservedText(kept(g("a", "200"), g("b", "100")), [meal("a", "2026-12-23"), meal("b", "2026-12-24")])).toBe("300\u00a0g in dispensa già per 2 pasti prima della spesa");
  });

  it("nothing for a meal no longer there, released, or a list from an older server", () => {
    expect(reservedText(kept(g("a", "200")), [])).toBeNull();
    expect(reservedText(kept(g("a", "200")), [meal("a", "2026-12-23", true)])).toBeNull();
    expect(reservedText(spaghetti, undefined)).toBeNull();
  });
});

describe("departmentCost", () => {
  const priced = (costCents: number | null, estimatedCostCents = 100) =>
    item({ ...spaghetti, content: { ...spaghetti.content!, product: { ...spaghetti.content!.product!, costCents, estimatedCostCents } } });
  const plain = (s: string | null) => s?.replaceAll("\u00a0", " ") ?? null;

  it("sums the aisle; «circa» when a price is indicative, «almeno» when a row has none", () => {
    expect(plain(departmentCost([priced(119), priced(200)]))).toBe("3,19 €");
    expect(plain(departmentCost([priced(119), priced(null, 80)]))).toBe("circa 1,99 €");
    const none = item({ ...spaghetti, content: { ...spaghetti.content!, product: null, uncertainty: "missing_price" } });
    expect(plain(departmentCost([priced(119), none]))).toBe("almeno 1,19 €");
    expect(plain(departmentCost([priced(119), priced(null, 80), none]))).toBe("almeno circa 1,99 €");
    expect(plain(departmentCost([priced(119), { ...none, paidCents: 81 }]))).toBe("2,00 €");
    // Added by hand: there was never a price to look for.
    expect(plain(departmentCost([priced(119), item({})]))).toBe("1,19 €");
  });

  it("a row in another row's package costs nothing of its own; no price at all is no amount, never zero", () => {
    const inOther = item({ ...spaghetti, content: { ...spaghetti.content!, product: null, uncertainty: "in_other_package" } });
    expect(plain(departmentCost([priced(119), inOther]))).toBe("1,19 €");
    expect(departmentCost([item({}), inOther])).toBeNull();
  });
});

describe("rowReason", () => {
  const content = spaghetti.content!;
  const why = (uncertainty: NonNullable<ShoppingItem["content"]>["uncertainty"], over: Partial<ShoppingItem> = {}) =>
    rowReason(item({ ...spaghetti, content: { ...content, product: null, uncertainty }, ...over }))?.text ?? null;

  it("a q.b. with a product says its price is one package, estimated; without a product, that the recipe does not say", () => {
    const qb = item({ ...spaghetti, content: { ...content, required: null, missing: null, hasUnknownPart: true, uncertainty: "quantity_unknown" } });
    expect(rowReason(qb)).toEqual({ text: "prezzo stimato di una confezione", kind: "price" });
    expect(why("quantity_unknown")).toBe("la ricetta non dice quanto ne serve");
    // Something to buy again was asked for by no recipe.
    expect(why("quantity_unknown", { origin: "restock" })).toBeNull();
    expect(rowReason(spaghetti)).toBeNull();
  });

  it("a row without a price says why, a different reason in different words", () => {
    const reasons = (["quantity_unknown", "unit_not_convertible", "ingredient_unresolved", "no_product", "not_in_store", "missing_price", "unavailable", "in_other_package"] as const).map((u) => why(u));
    expect(new Set(reasons).size).toBe(reasons.length);
    for (const r of reasons) expect(r).not.toMatch(/\?/);
    // Without a store no row has one: said once, in the summary.
    expect(why("no_store")).toBeNull();
  });

  it("once somebody wrote the price, why the store has none no longer matters", () => {
    expect(why("no_product", { paidCents: 250 })).toBeNull();
    expect(why("not_in_store", { paidCents: 250 })).toBeNull();
    expect(why("ingredient_unresolved", { paidCents: 250 })).toBe("non riconosciamo questo ingrediente");
  });
});

describe("spanLabel", () => {
  const plain = (from: string, to: string) => spanLabel({ from, to }).replaceAll("\u00a0", " ");
  it("a day, days of one month, days of two", () => {
    expect(plain("2026-12-29", "2026-12-29")).toBe("29 dic");
    expect(plain("2027-01-03", "2027-01-06")).toBe("3 – 6 gen");
    expect(plain("2026-12-29", "2027-01-01")).toBe("29 dic – 1 gen");
  });
});

describe("what is taken off the list, and what is added to a recipe", () => {
  const recipe = (n: number, title: string) => ({ recipeId: `22222222-2222-4222-8222-22222222222${n}`, title });
  const [cake, rice] = [recipe(1, "Torta salata"), recipe(2, "Riso")];
  const selection = (recipeId: string | null, title: string) => ({ recipeId, title }) as ShoppingList["selections"][number];
  const forCake = item({ ...spaghetti, id: crypto.randomUUID(), content: { ...spaghetti.content!, recipes: [cake] } });
  const chips = item({ name: "Patatine", forRecipe: cake });

  it("the recipes to choose from are those of the list, once each; one that can't be opened is found by its rows", () => {
    expect(listRecipes({ items: [forCake], selections: [selection(rice.recipeId, "Riso"), selection(rice.recipeId, "Riso"), selection(null, "Torta salata"), selection(null, "Zuppa")] })).toEqual([rice, cake]);
    // A row bought for a recipe that left the list doesn't bring it back.
    expect(listRecipes({ items: [forCake], selections: [] })).toEqual([]);
  });

  it("a row added to a recipe is under it, and on its own again once the recipe is gone", () => {
    expect(recipesText(chips)).toBe("per Torta salata");
    expect(groupByRecipe([forCake, chips], ["Torta salata"]).map((c) => [c.label, c.items.length])).toEqual([["Torta salata", 2]]);
    const alone = withListRecipes([chips], [rice]);
    expect(recipesText(alone[0]!)).toBeNull();
    expect(groupByRecipe(alone, ["Riso"]).map((c) => c.label)).toEqual(["Altre cose da comprare"]);
  });

  it("a tick still to send on a row taken off the list shows it as bought", () => {
    const off = item({ ...forCake, state: "not_needed", content: { ...forCake.content!, removed: true } });
    expect(withTicks([off], () => true)[0]!.state).toBe("needed");
    expect(withTicks([off], () => false)[0]).toBe(off);
  });
});
