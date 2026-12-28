import { DEPARTMENT_LABELS, DEPARTMENT_ORDER, type ItemProduct, type ItemSeen, type ProposedItem, type Quantity, type ItemUncertainty, type LastLook, type ManualItemRecipe, type RestockReason, type ShoppingItem, type ShoppingList } from "@boh/contracts";
import { addBase, type BaseQuantity, D, fromBase, isAtHome, isPantryQuestion, isRemoved, toBase, unitByKey, zonedDate } from "@boh/domain";
import { cap, fold, keepUnits } from "../../lib/text.ts";
import { dayInSentence, dayLong, SLOT_IN_SENTENCE } from "../calendar/data.ts";
import { euro, ONE_PACKAGE_ESTIMATE, qtyLabel, unmeasuredLabel } from "../pricing/format.ts";
import { aboutEuro } from "../pricing/partial.ts";

/** What a row has to say about its price or its amount, in plain words. Null: said once for the whole list, not in every row. */
const UNCERTAINTY: Record<ItemUncertainty, string | null> = {
  quantity_unknown: "la ricetta non dice quanto ne serve",
  pantry_quantity_unknown: "non sappiamo se quello in dispensa basta",
  unit_not_convertible: "non sappiamo quanto pesa: decidi tu quanto prenderne",
  ingredient_unresolved: "non riconosciamo questo ingrediente",
  no_product: "non è nel listino",
  not_in_store: "non risulta in negozio",
  missing_price: "il negozio non dice il prezzo",
  unavailable: "esaurito",
  variable_weight: "peso variabile: prezzo indicativo",
  indicative_source: "prezzo indicativo: nel tuo negozio può essere diverso",
  package_assumed: "contiamo le confezioni come la ricetta: controlla il formato",
  no_store: null,
  in_other_package: "già nella confezione di un'altra riga",
};

export interface RowReason {
  text: string;
  /** `check`: something to look at before buying. `plain`: how things are, nothing to worry about. `price`: the «circa» of the price already says it. */
  kind: "check" | "plain" | "price";
}

/** Why a row has no price, or what to know about it. A q.b. with a product has the price of one package, an estimate (docs/decisions.md, «La spesa q.b.»). */
export function rowReason(item: ShoppingItem): RowReason | null {
  const u = item.content?.uncertainty;
  if (!u) return null;
  if (u === "quantity_unknown" && item.content?.product) return { text: ONE_PACKAGE_ESTIMATE, kind: "price" };
  // To buy again, or added before going out: no recipe asked for it, so none is to blame.
  if (u === "quantity_unknown" && item.origin === "restock") return null;
  // The price somebody wrote is there: why the store has none no longer matters.
  if (item.paidCents !== null && !item.content?.product && ["no_product", "not_in_store", "missing_price", "unavailable"].includes(u)) return null;
  const text = UNCERTAINTY[u];
  if (text === null) return null;
  return { text, kind: u === "package_assumed" || u === "pantry_quantity_unknown" ? "check" : u === "variable_weight" || u === "indicative_source" ? "price" : "plain" };
}

const RESTOCK_REASON: Record<RestockReason, string> = {
  finished: "è finito",
  discarded: "l'hai buttato",
  missing: "non era in dispensa",
  below_threshold: "sotto la soglia",
};

/**
 * Why a «Da ricomprare» row is in the list (docs/algoritmi/frigo.md §8.2), as it was when the list
 * was made: «da ricomprare · è finito», «da ricomprare · ne risultavano 300 ml, soglia 1 l». One
 * added from «Dai un'occhiata prima di uscire» was nobody's proposal, and says only that.
 */
export function restockText(item: ShoppingItem): string | null {
  const r = item.restock;
  if (item.origin !== "restock" || !r) return null;
  if (r.reason === "looked") return "aggiunto prima di uscire";
  const why = r.reason === "below_threshold" && r.recorded && r.threshold ? `ne risultavano ${qtyLabel(r.recorded)}, soglia ${qtyLabel(r.threshold)}` : RESTOCK_REASON[r.reason];
  return `da ricomprare · ${why}`;
}

/** How long ago a day was, in the words one would say: «ieri», «5 giorni fa», «3 settimane fa», «2 mesi fa». */
export function agoText(day: string, now = new Date()): string {
  const days = Math.round((Date.parse(zonedDate(now)) - Date.parse(day)) / 86_400_000);
  if (days <= 0) return "oggi";
  if (days === 1) return "ieri";
  if (days < 14) return `${days} giorni fa`;
  if (days < 60) return `${Math.floor(days / 7)} settimane fa`;
  if (days < 365) return `${Math.floor(days / 30)} mesi fa`;
  return "più di un anno fa";
}

/** «comprato 3 settimane fa»; put in the pantry by hand, only that is known. */
export function lastArrivalText(last: LastLook["items"][number]["last"], now = new Date()): string {
  if (!last) return "non sappiamo quando l'hai comprato";
  return `${last.as === "bought" ? "comprato" : "messo in dispensa"} ${agoText(last.on, now)}`;
}

/**
 * How much of a row, for the eye: pieces are bought whole, so «7 spicchi» or «3 pz», rounded up, never
 * «0,7 pz» of garlic counted in heads (docs/decisions.md, «Lista: dosi scritte e pezzi interi»). The
 * exact amount stays in the row, for the costs.
 */
export function rowQtyLabel(q: Quantity, countUnit?: ProposedItem["countUnit"]): string {
  if (q.unit !== "piece") return qtyLabel(q);
  const word = countUnit && unitByKey(countUnit.unit);
  const n = new D(q.value).div(word ? countUnit.pieces : 1).toDecimalPlaces(6).ceil().toNumber();
  return word ? `${n}\u00a0${n === 1 ? word.singular : word.plural}` : `${n}\u00a0pz`;
}

/** "servono 540 g · ne mancano 490 g" — unknown stays unknown. */
export function needText(item: ShoppingItem): string | null {
  const c = item.content;
  if (!c) return item.quantityText;
  // A restock row is not a recipe's need: how much to buy, if anything says it.
  if (item.origin === "restock") return c.required ? `da comprare: ${rowQtyLabel(c.required)}` : null;
  const parts: string[] = [];
  const label = (q: Quantity) => rowQtyLabel(q, c.countUnit);
  if (c.required) parts.push(`servono ${label(c.required)}${c.hasUnknownPart ? ` + ${unmeasuredLabel(c.unmeasured)}` : ""}`);
  else if (c.hasUnknownPart) parts.push(unmeasuredLabel(c.unmeasured));
  // «servono 1 pz · ne mancano 1 pz» says nothing: only when the whole numbers differ.
  if (c.missing && c.required && c.missing.value !== c.required.value && label(c.missing) !== label(c.required)) parts.push(`ne mancano ${label(c.missing)}`);
  return parts.join(" · ") || null;
}

/**
 * What is at home and already for a meal before the shopping, so not in this list's count
 * (docs/algoritmi/spesa.md §4.4). Only the meals the calendar still has: the others wait for the next count.
 */
export function reservedText(item: ShoppingItem, meals: NonNullable<ShoppingList["calendar"]>["reserved"]): string | null {
  const live = new Map((meals ?? []).filter((m) => !m.released).map((m) => [m.id, m]));
  const kept = (item.content?.reserved ?? []).filter((r) => live.has(r.mealId));
  if (kept.length === 0) return null;
  const amounts = new Map<string, BaseQuantity>();
  for (const q of kept.map((r) => toBase(r.quantity))) amounts.set(q.dimension, amounts.has(q.dimension) ? addBase(amounts.get(q.dimension)!, q) : q);
  const of = [...new Set(kept.map((r) => r.mealId))].map((id) => live.get(id)!);
  const what = [...amounts.values()].map((q) => qtyLabel(fromBase(q))).join(" e ");
  return `${what} in dispensa già per ${of.length === 1 ? `${dayInSentence(of[0]!.date)} ${SLOT_IN_SENTENCE[of[0]!.slot]}` : `${of.length} pasti prima della spesa`}`;
}

/** "490 g", "490 g + q.b.", "3 confezioni", "2 pacchi": how much to buy. Null when the row doesn't say. */
function amountText(s: ItemSeen): string | null {
  if (s.quantityText) return s.quantityText;
  const q = s.missing ?? s.required;
  if (!q && s.packages) {
    // One buys whole ones.
    const n = Math.ceil(Number(s.packages));
    return `${n} ${n === 1 ? "confezione" : "confezioni"}`;
  }
  return q ? `${rowQtyLabel(q)}${s.hasUnknownPart ? " + q.b." : ""}` : s.hasUnknownPart ? "q.b." : null;
}

/**
 * A tick that was not saved, because the row asks for another amount than the one it was put on.
 * Said in the row, under its name: «Era 200 g, adesso sono 600 g: spunta non salvata.»
 */
export function amountChangedText(seen: ItemSeen, now: ItemSeen): string {
  const [before, after] = [amountText(seen), amountText(now)];
  // Words written by hand are quoted as they are; «1 pz», «1,5 kg» and «q.b.» are one thing, «600 g» many.
  const said = (s: ItemSeen, text: string) => (s.quantityText ? `«${text}»` : text);
  const what =
    after === null || after === before
      ? "La quantità è cambiata"
      : `${before === null ? "La quantità è cambiata" : `Era ${said(seen, before)}`}, adesso ${now.quantityText || /^([01]\b|q)/.test(after) ? "è" : "sono"} ${said(now, after)}`;
  return `${what}: spunta non salvata.`;
}

/** A row that was ticked here and is no longer in the list. `covered`: «in dispensa», or what the page calls it. */
export function goneText(name: string | null, coveredByPantry: string[], covered: string): string {
  if (name === null) return "Una riga che avevi cambiato non è più nella lista.";
  const inPantry = coveredByPantry.some((n) => cap(n) === cap(name));
  return `«${cap(name)}» non è più nella lista${inPantry ? `: è già ${covered}` : ""}.`;
}

/**
 * «1 × Rummo · 500 g»: a product called like the food says only what the name above it does not. With
 * another name it keeps it, and so it does when «1 × 2 x 125 g» or «1 × 1 pezzo» would be all that is left.
 */
export function productText(item: ShoppingItem): string | null {
  const parts = productParts(item);
  return parts && parts.name + parts.pack;
}

/** The same in two: on a phone the name is cut where the line ends, the pack never. */
export function productParts(item: ShoppingItem): { name: string; pack: string } | null {
  const p = item.content?.product;
  if (!p) return null;
  const label = keepUnits(p.packageLabel);
  const sameName = fold(p.name.trim()) === fold(item.name.trim());
  if (sameName && p.brand) return { name: `${p.packages} × ${p.brand}`, pack: ` · ${label}` };
  if (sameName && /^\d+([.,]\d+)?\s(g|kg|ml|cl|l)$/iu.test(p.packageLabel)) return { name: "", pack: `${p.packages} × ${label}` };
  return { name: `${p.packages} × ${p.name}${p.brand ? ` (${p.brand})` : ""}`, pack: ` · ${label}` };
}

/** About what a line of a phone holds, under the name of a row. */
export const ONE_LINE = 36;

/** The recipes a row is for: those that ask for it, or the one it was added to by hand. */
export const recipesOf = (item: ShoppingItem): ManualItemRecipe[] => (item.forRecipe ? [item.forRecipe] : (item.content?.recipes ?? []));

/**
 * The recipes something can be added to, in the list's order. In a copy, one the reader can't open is left
 * only in the rows. A row bought for a recipe that is gone still names it: that one is not in the list.
 */
export function listRecipes(list: Pick<ShoppingList, "items" | "selections">): ManualItemRecipe[] {
  const found = new Map<string, ManualItemRecipe>();
  for (const s of list.selections) {
    const recipeId = s.recipeId ?? list.items.flatMap((i) => i.content?.recipes ?? []).find((r) => r.title === s.title)?.recipeId;
    if (recipeId && !found.has(recipeId)) found.set(recipeId, { recipeId, title: s.title });
  }
  return [...found.values()];
}

/** A row added to a recipe the list no longer has is on its own again, as if no recipe had been said. */
export const withListRecipes = (items: ShoppingItem[], recipes: readonly ManualItemRecipe[]): ShoppingItem[] =>
  items.map((i) => (i.forRecipe ? { ...i, forRecipe: recipes.find((r) => r.recipeId === i.forRecipe!.recipeId) ?? null } : i));

/** «Per quale ricetta»: none is an answer too. */
export const recipeOptions = (recipes: readonly ManualItemRecipe[]) => [{ value: "", label: "Nessuna in particolare" }, ...recipes.map((r) => ({ value: r.recipeId, label: r.title }))];

/** «per Carbonara, Torta salata»: which recipes a row is for. Null for what no recipe asked for. */
export function recipesText(item: ShoppingItem): string | null {
  const recipes = recipesOf(item);
  return recipes.length > 0 ? `per ${recipes.map((r) => r.title).join(", ")}` : null;
}

export function costText(item: ShoppingItem): string | null {
  const p = item.content?.product;
  if (!p) return null;
  return p.costCents !== null ? euro(p.costCents) : `circa ${euro(p.estimatedCostCents)}`;
}

/**
 * What the choice remembered for this food did here (docs/algoritmi/spesa.md A.4):
 * «La tua scelta: +0,40 € rispetto al più economico». Null when nothing was chosen.
 */
export function choiceText(item: ShoppingItem, house: boolean): string | null {
  const c = item.content?.product?.choice;
  if (!c) return null;
  if (c.outcome === "brand_missing") return `${house ? "La marca della casa" : "La tua marca"} qui non c'è, o non ha un prezzo`;
  if (c.outcome === "product_missing") return `Il prodotto ${house ? "scelto dalla casa" : "che avevi scelto"} qui non c'è, o non ha un prezzo`;
  const whose = c.outcome === "brand" ? (house ? "La marca della casa" : "La tua marca") : house ? "La scelta della casa" : "La tua scelta";
  return c.extraCents ? `${whose}: +${euro(c.extraCents)} rispetto al più economico` : whose;
}

/**
 * An offer whose dates leave out today or the day of the shopping (docs/algoritmi/spesa.md §6.5):
 * the price of the row is the one of that day. With the month: the end may be weeks away. Null
 * once that end or that start has come: a list opened later would say it about the past.
 */
export function offerText(p: Pick<ItemProduct, "offerDay">, today = zonedDate(new Date())): string | null {
  if (!p.offerDay) return null;
  const { kind, date } = p.offerDay;
  if (kind === "until") return date < today ? null : `In offerta solo fino a ${dayLong(date)}`;
  return date <= today ? null : `In offerta da ${dayLong(date)}`;
}

/**
 * Rows by department, in shop order. A department this page does not know (a newer server, with
 * the page not reloaded yet) goes under «Altro» instead of vanishing.
 */
export function groupByDepartment(items: ShoppingItem[]) {
  const known = new Set<string>(DEPARTMENT_ORDER);
  const departmentOf = (i: ShoppingItem) => (known.has(i.department) ? i.department : "altro");
  return DEPARTMENT_ORDER.map((d) => ({ department: d, label: DEPARTMENT_LABELS[d], items: items.filter((i) => departmentOf(i) === d) })).filter(
    (g) => g.items.length > 0,
  );
}

export type ListView = "aisle" | "recipe";

/** A card of the list: an aisle, or a recipe. `key` is the department, or the recipe's id. */
export interface ListCard {
  key: string;
  label: string;
  items: ShoppingItem[];
}

/**
 * The rows by the recipe that asks for them, in the list's order; last what no recipe asked for («patatine»).
 * A food of two recipes is under both: it is one row, ticked in both at once. In each, in shop order.
 */
export function groupByRecipe(items: ShoppingItem[], recipeTitles: readonly string[]): ListCard[] {
  const walked = groupByDepartment(items).flatMap((g) => g.items);
  const cards = new Map<string, ListCard>();
  for (const i of walked) {
    for (const r of recipesOf(i)) {
      const card = cards.get(r.recipeId) ?? { key: r.recipeId, label: r.title, items: [] };
      card.items.push(i);
      cards.set(r.recipeId, card);
    }
  }
  const place = (c: ListCard) => {
    const at = recipeTitles.indexOf(c.label);
    return at < 0 ? recipeTitles.length : at;
  };
  const others = walked.filter((i) => recipesOf(i).length === 0);
  return [...[...cards.values()].sort((a, b) => place(a) - place(b)), ...(others.length > 0 ? [{ key: "others", label: "Altre cose da comprare", items: others }] : [])];
}

/** The cards of a list, as it is being looked at. */
export const listCards = (items: ShoppingItem[], view: ListView, recipeTitles: readonly string[]): ListCard[] =>
  view === "recipe" ? groupByRecipe(items, recipeTitles) : groupByDepartment(items).map((g) => ({ key: g.department, label: g.label, items: g.items }));

/**
 * A row the total can't count: to buy, with no price from the store and none written by hand. What
 * comes from another row's package costs nothing of its own; a row added by hand never had a price to look for.
 */
const lacksPrice = (i: ShoppingItem): boolean =>
  i.state === "needed" && i.content !== null && !i.content.product && i.content.uncertainty !== "in_other_package" && i.paidCents === null;

/** What somebody wrote for the rows the store has no price for. */
const writtenCents = (items: ShoppingItem[]): number =>
  items.reduce((sum, i) => sum + (i.state === "needed" && i.content && !i.content.product ? (i.paidCents ?? 0) : 0), 0);

/**
 * A sum for a glance. «circa 156 €» when indicative prices are in it: it can be too high as well, so never
 * just «almeno». «almeno 15,20 €» when all its prices are certain but some rows have none.
 */
const sumText = (cents: number, approx: boolean, missing: boolean): string => (approx ? `circa ${aboutEuro(cents)}` : missing ? `almeno ${euro(cents)}` : euro(cents));

/** The price of an aisle, in its header. Null when none of its rows has one: never a zero. */
export function departmentCost(items: ShoppingItem[]): string | null {
  const products = items.flatMap((i) => (i.content?.product ? [i.content.product] : []));
  const written = writtenCents(items);
  if (products.length === 0 && written === 0) return null;
  const cents = products.reduce((sum, p) => sum + (p.costCents ?? p.estimatedCostCents), written);
  const missing = items.some(lacksPrice);
  // The page says beside its total how many prices it lacks; an aisle has only its own words for it.
  const about = products.some((p) => p.costCents === null);
  return `${about && missing ? "almeno " : ""}${sumText(cents, about, missing)}`;
}

/** A row that waits for «C'è» or «Da comprare». One in the cart, or bought before, was decided already. */
export const asksPantry = (item: ShoppingItem, checked: boolean): boolean =>
  isPantryQuestion(item) && !checked && !item.topUp && !item.toCheck && !item.addedToPantry;

/** A row said to be at home, or taken off the list, with a tick here still to send: it was bought, as the server will say too. */
export const withTicks = (items: ShoppingItem[], isChecked: (i: ShoppingItem) => boolean): ShoppingItem[] =>
  items.map((i) => ((isAtHome(i) || isRemoved(i)) && isChecked(i) ? { ...i, state: "needed" } : i));

export interface ListTotal {
  /** «circa 156 €», «almeno 15,20 €», «15,20 €». Null without a store or without any price: never a zero. */
  amount: string | null;
  /** The rows with no price, said beside the amount: it never passes for the whole. */
  unpriced: string[];
  /** Rows still to look for in the pantry: they may not be bought at all. */
  toCheck: number;
}

/** «Da spendere»: the server's sum, and the prices written by hand on the rows it has none for. */
export function listTotal(list: Pick<ShoppingList, "items" | "totals">): ListTotal {
  const t = list.totals;
  if (t.knownCents === null) return { amount: null, unpriced: [], toCheck: 0 };
  const open = list.items.filter(lacksPrice);
  const unpriced = open.filter((i) => !asksPantry(i, i.checked)).map((i) => i.id);
  const cents = (t.estimatedCents ?? t.knownCents) + writtenCents(list.items);
  const approx = (t.unpricedRows ?? t.undeterminedRows) < t.undeterminedRows;
  return { amount: open.length > 0 && cents === 0 ? null : sumText(cents, approx, open.length > 0), unpriced, toCheck: open.length - unpriced.length };
}

/** «23 prodotti senza prezzo» */
export const unpricedText = (n: number) => (n === 1 ? "1 prodotto senza prezzo" : `${n} prodotti senza prezzo`);
/** «2 prodotti da cercare in dispensa» */
export const toCheckText = (n: number) => (n === 1 ? "1 prodotto da cercare in dispensa" : `${n} prodotti da cercare in dispensa`);

export const countLabel = (n: number) => (n === 1 ? "1 cosa" : `${n} cose`);

export const recipesLabel = (n: number) => (n === 0 ? "nessuna ricetta" : n === 1 ? "1 ricetta" : `${n} ricette`);

const DAY = new Intl.DateTimeFormat("it-IT", { timeZone: "UTC", day: "numeric", month: "short" });
/** «29 dic – 1 gen», «3 – 6 gen», «29 dic». */
export function spanLabel({ from, to }: { from: string; to: string }): string {
  const day = (iso: string) => DAY.format(new Date(`${iso}T00:00:00Z`)).replace(" ", "\u00a0");
  if (from === to) return day(from);
  return from.slice(0, 7) === to.slice(0, 7) ? `${Number(from.slice(8, 10))} – ${day(to)}` : `${day(from)} – ${day(to)}`;
}

/** Plain text for "Copia testo" (spec §15.2): what to buy, by department. */
export function listAsText(list: ShoppingList): string {
  const needed = list.items.filter((i) => i.state === "needed");
  // With one recipe every row would say the same.
  const manyRecipes = (list.recipeTitles?.length ?? 0) > 1;
  const lines = [list.name];
  if (list.context.storeName) lines.push(`Negozio: ${list.context.storeName}`);
  for (const g of groupByDepartment(needed)) {
    lines.push("", g.label.toUpperCase());
    for (const i of g.items) {
      const detail = productText(i) ?? needText(i);
      const recipes = manyRecipes ? recipesText(i) : null;
      const top = `${asksPantry(i, i.checked) ? " (controlla in dispensa)" : ""}${i.toCheck ? " (controlla se basta)" : ""}${i.topUp ? ` (da integrare: +${qtyLabel(i.topUp)})` : ""}`;
      lines.push(`${i.checked ? "[x]" : "[ ]"} ${cap(i.name)}${detail ? ` — ${detail}` : ""}${top}${recipes ? ` · ${recipes}` : ""}${i.note ? ` · ${i.note}` : ""}`);
    }
  }
  if (list.totals.knownCents !== null) {
    const { amount, unpriced, toCheck } = listTotal(list);
    const rest = [unpriced.length > 0 ? unpricedText(unpriced.length) : null, toCheck > 0 ? toCheckText(toCheck) : null].filter(Boolean).join(", ");
    lines.push("", `Da spendere: ${amount && rest ? `${amount}, senza contare ${rest}` : (amount ?? rest)}`);
  }
  // Prices from a real provider keep their credit in the copied text too (ODbL).
  const credits = new Map(needed.flatMap((i) => (i.content?.product?.attribution ? [[i.content.product.attribution.providerKey, i.content.product.attribution] as const] : [])));
  for (const a of credits.values()) lines.push(`Prezzi: ${a.label}${a.licence ? `, licenza ${a.licence}` : ""}${a.url ? ` (${a.url})` : ""}`);
  // Plain spaces: this text is pasted and searched elsewhere.
  return lines.join("\n").replaceAll("\u00a0", " ");
}

/** Departments as select options, in shop order. */
export const DEPARTMENT_OPTIONS = DEPARTMENT_ORDER.map((d) => ({ value: d, label: DEPARTMENT_LABELS[d] }));
