import type { ItemSeen, ShoppingItem, ShoppingList } from "@boh/contracts";
import { describe, expect, it } from "vitest";
import { amountChangedText, asksPantry, departmentCost, goneText, groupByDepartment, listAsText, listTotal, listTotalNote, needText, openRowsText, productText, reservedText, restockText, rowQtyLabel, uncertaintyText, withTicks } from "./text.ts";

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
    expect(productText(spaghetti)).toBe("1 × Spaghetti · 500\u00a0g");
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
    expect(text).toContain("[ ] Spaghetti — 1 × Spaghetti · 500 g");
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

  it("is a question until answered or put in the cart", () => {
    expect(asksPantry(asked, false)).toBe(true);
    expect(asksPantry(asked, true)).toBe(false);
    expect(asksPantry(item({ ...asked, content: { ...asked.content!, pantryCheck: { ...asked.content!.pantryCheck!, answer: "buy" } } }), false)).toBe(false);
    expect(asksPantry(spaghetti, false)).toBe(false);
  });

  it("the total says apart what is to check and what has no price", () => {
    expect(openRowsText(listOf([asked], 1))).toBe("1 riga da controllare");
    expect(openRowsText(listOf([asked, item({}), item({})], 3))).toBe("1 riga da controllare e 2 senza prezzo");
    expect(openRowsText(listOf([item({})], 1))).toBe("1 riga senza prezzo");
  });

  it("the total says «circa» with indicative prices, and never 0 € for what it does not know", () => {
    const totals = (knownCents: number | null, undeterminedRows: number, estimatedCents?: number | null, unpricedRows?: number) => ({ knownCents, undeterminedRows, estimatedCents, unpricedRows, complete: knownCents !== null && undeterminedRows === 0 });
    const show = (t: ReturnType<typeof totals>) => {
      const { amount, open } = listTotal(t);
      return `${amount?.replace("\u00a0", " ") ?? "—"}${open ? " + ?" : ""}`;
    };
    expect(show(totals(250, 0, 250, 0))).toBe("2,50 €");
    expect(show(totals(0, 2, 250, 0))).toBe("circa 2,50 €");
    expect(show(totals(100, 2, 250, 1))).toBe("circa 2,50 € + ?");
    expect(show(totals(100, 1, 100, 1))).toBe("1,00 € + ?");
    expect(show(totals(0, 2, 0, 2))).toBe("— + ?");
    expect(show(totals(null, 2, null, 2))).toBe("—");
    // From an older server.
    expect(show(totals(100, 1))).toBe("1,00 € + ?");

    const list = (t: ReturnType<typeof totals>) => ({ name: "Spesa", context: { storeName: null }, items: [item({}), item({})], totals: t }) as unknown as ShoppingList;
    expect(listTotalNote(list(totals(0, 2, 250, 0)))).toBe("Alcuni prezzi sono indicativi.");
    expect(listTotalNote(list(totals(100, 2, 250, 1)))).toBe("1 riga senza prezzo: il totale non è completo.");
    expect(listAsText(list(totals(0, 2, 250, 0)))).toMatch(/Da spendere: circa 2,50 €$/);
    expect(listAsText(list(totals(100, 2, 250, 1)))).toMatch(/Da spendere: circa 2,50 € \+ 1 riga senza prezzo$/);
    expect(listAsText(list(totals(0, 2, 0, 2)))).toMatch(/Da spendere: 2 righe senza prezzo$/);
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

  it("sums the aisle; «circa» when a price is indicative, «+ ?» when a row has none", () => {
    expect(plain(departmentCost([priced(119), priced(200)]))).toBe("3,19 €");
    expect(plain(departmentCost([priced(119), priced(null, 80)]))).toBe("circa 1,99 €");
    expect(plain(departmentCost([priced(119), item({})]))).toBe("1,19 € + ?");
  });

  it("a row in another row's package costs nothing of its own; no price at all is no amount, never zero", () => {
    const inOther = item({ ...spaghetti, content: { ...spaghetti.content!, product: null, uncertainty: "in_other_package" } });
    expect(plain(departmentCost([priced(119), inOther]))).toBe("1,19 €");
    expect(departmentCost([item({}), inOther])).toBeNull();
  });
});

describe("uncertaintyText", () => {
  it("a q.b. with a product says its price is one package, estimated; without a product, as before", () => {
    const content = spaghetti.content!;
    const qb = item({ ...spaghetti, content: { ...content, required: null, missing: null, hasUnknownPart: true, uncertainty: "quantity_unknown" } });
    expect(uncertaintyText(qb)).toBe("quantità da completare: prezzo stimato di una confezione");
    expect(uncertaintyText(item({ ...qb, content: { ...qb.content!, product: null } }))).toBe("quantità da completare");
    expect(uncertaintyText(spaghetti)).toBeNull();
  });
});
