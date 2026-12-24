import { DEPARTMENT_LABELS, DEPARTMENT_ORDER, type ItemProduct, type ItemSeen, type ProposedItem, type Quantity, type ItemUncertainty, type RestockReason, type ShoppingItem, type ShoppingList } from "@boh/contracts";
import { addBase, type BaseQuantity, D, fromBase, isAtHome, isPantryQuestion, toBase, unitByKey, zonedDate } from "@boh/domain";
import { cap, keepUnits } from "../../lib/text.ts";
import { dayInSentence, dayLong, SLOT_IN_SENTENCE } from "../calendar/data.ts";
import { euro, ONE_PACKAGE_ESTIMATE, qtyLabel, unmeasuredLabel } from "../pricing/format.ts";

export const UNCERTAINTY: Record<ItemUncertainty, string> = {
  quantity_unknown: "quantità da completare",
  pantry_quantity_unknown: "non sappiamo se quello in dispensa basta",
  unit_not_convertible: "non sappiamo quanto pesa: decidi tu quanto prenderne",
  ingredient_unresolved: "ingrediente da riconoscere",
  no_product: "nessun prodotto in questo negozio",
  not_in_store: "questo negozio non risulta averlo",
  missing_price: "prezzo mancante",
  unavailable: "esaurito in questo negozio",
  variable_weight: "peso variabile: prezzo indicativo",
  indicative_source: "prezzo indicativo: nel tuo negozio può essere diverso",
  package_assumed: "contiamo le confezioni come la ricetta: controlla il formato",
  no_store: "nessun negozio scelto",
  in_other_package: "già nella confezione di un'altra riga",
};

/** The warning of a row. A q.b. with a product has the price of one package, an estimate (docs/decisions.md, «La spesa q.b.»). */
export function uncertaintyText(item: ShoppingItem): string | null {
  const u = item.content?.uncertainty;
  if (!u) return null;
  if (u === "quantity_unknown" && item.content?.product) return `quantità da completare: ${ONE_PACKAGE_ESTIMATE}`;
  return UNCERTAINTY[u];
}

const RESTOCK_REASON: Record<RestockReason, string> = {
  finished: "è finito",
  discarded: "l'hai buttato",
  missing: "non era in dispensa",
  below_threshold: "sotto la soglia",
};

/**
 * Why a «Da ricomprare» row is in the list (docs/algoritmi/frigo.md §8.2), as it was when the list
 * was made: «da ricomprare · è finito», «da ricomprare · ne risultavano 300 ml, soglia 1 l».
 */
export function restockText(item: ShoppingItem): string | null {
  const r = item.restock;
  if (item.origin !== "restock" || !r) return null;
  const why = r.reason === "below_threshold" && r.recorded && r.threshold ? `ne risultavano ${qtyLabel(r.recorded)}, soglia ${qtyLabel(r.threshold)}` : RESTOCK_REASON[r.reason];
  return `da ricomprare · ${why}`;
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

export function productText(item: ShoppingItem): string | null {
  const p = item.content?.product;
  if (!p) return null;
  return `${p.packages} × ${p.name}${p.brand ? ` (${p.brand})` : ""} · ${keepUnits(p.packageLabel)}`;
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

/**
 * The price of an aisle, in its header: the sum of the prices its rows show, with «circa» when one is
 * indicative and « + ?» when a row has none. Null when none has a price: never a zero.
 */
export function departmentCost(items: ShoppingItem[]): string | null {
  const products = items.flatMap((i) => (i.content?.product ? [i.content.product] : []));
  if (products.length === 0) return null;
  // A row bought in another row's package costs nothing of its own.
  const unpriced = items.some((i) => !i.content?.product && i.content?.uncertainty !== "in_other_package");
  const estimated = products.some((p) => p.costCents === null);
  const cents = products.reduce((sum, p) => sum + (p.costCents ?? p.estimatedCostCents), 0);
  return `${estimated ? "circa " : ""}${euro(cents)}${unpriced ? " + ?" : ""}`;
}

/** A row that waits for «C'è» or «Da comprare». One in the cart, or bought before, was decided already. */
export const asksPantry = (item: ShoppingItem, checked: boolean): boolean =>
  isPantryQuestion(item) && !checked && !item.topUp && !item.toCheck && !item.addedToPantry;

/** A row somebody said is at home, with a tick here still to send: it was bought, as the server will say too. */
export const withTicks = (items: ShoppingItem[], isChecked: (i: ShoppingItem) => boolean): ShoppingItem[] =>
  items.map((i) => (isAtHome(i) && isChecked(i) ? { ...i, state: "needed" } : i));

/**
 * «Da spendere»: the certain prices, with «circa» when indicative ones are in it too. `open` when some
 * rows have no price at all; without any price there is no amount, never a zero.
 */
export function listTotal(t: ShoppingList["totals"]): { amount: string | null; open: boolean } {
  if (t.knownCents === null) return { amount: null, open: false };
  if (t.complete) return { amount: euro(t.knownCents), open: false };
  const cents = t.estimatedCents ?? t.knownCents;
  const unpriced = t.unpricedRows ?? t.undeterminedRows;
  if (unpriced > 0 && cents === 0) return { amount: null, open: true };
  return { amount: `${unpriced < t.undeterminedRows ? "circa " : ""}${euro(cents)}`, open: unpriced > 0 };
}

/** The line under it. */
export function listTotalNote(list: ShoppingList): string {
  if (list.totals.knownCents === null) return "Scegli un negozio per vedere i prezzi.";
  if (list.totals.complete) return "Confezioni intere, solo quello che manca.";
  return listTotal(list.totals).open ? `${openRowsText(list)}: il totale non è completo.` : "Alcuni prezzi sono indicativi.";
}

/** What the total leaves out: «1 riga da controllare e 2 senza prezzo». */
export function openRowsText(list: ShoppingList): string {
  const rows = (n: number) => (n === 1 ? "1 riga" : `${n} righe`);
  const open = list.totals.unpricedRows ?? list.totals.undeterminedRows;
  const toCheck = Math.min(list.items.filter((i) => asksPantry(i, i.checked) && !i.content?.product).length, open);
  const unpriced = open - toCheck;
  if (toCheck === 0) return `${rows(unpriced)} senza prezzo`;
  return `${rows(toCheck)} da controllare${unpriced > 0 ? ` e ${unpriced} senza prezzo` : ""}`;
}

/** Plain text for "Copia testo" (spec §15.2): what to buy, by department. */
export function listAsText(list: ShoppingList): string {
  const needed = list.items.filter((i) => i.state === "needed");
  const lines = [list.name];
  if (list.context.storeName) lines.push(`Negozio: ${list.context.storeName}`);
  for (const g of groupByDepartment(needed)) {
    lines.push("", g.label.toUpperCase());
    for (const i of g.items) {
      const detail = productText(i) ?? needText(i);
      const top = `${asksPantry(i, i.checked) ? " (controlla in dispensa)" : ""}${i.toCheck ? " (controlla se basta)" : ""}${i.topUp ? ` (da integrare: +${qtyLabel(i.topUp)})` : ""}`;
      lines.push(`${i.checked ? "[x]" : "[ ]"} ${cap(i.name)}${detail ? ` — ${detail}` : ""}${top}${i.note ? ` · ${i.note}` : ""}`);
    }
  }
  if (list.totals.knownCents !== null) {
    const { amount, open } = listTotal(list.totals);
    lines.push("", `Da spendere: ${[amount, open ? openRowsText(list) : null].filter(Boolean).join(" + ")}`);
  }
  // Prices from a real provider keep their credit in the copied text too (ODbL).
  const credits = new Map(needed.flatMap((i) => (i.content?.product?.attribution ? [[i.content.product.attribution.providerKey, i.content.product.attribution] as const] : [])));
  for (const a of credits.values()) lines.push(`Prezzi: ${a.label}${a.licence ? `, licenza ${a.licence}` : ""}${a.url ? ` (${a.url})` : ""}`);
  // Plain spaces: this text is pasted and searched elsewhere.
  return lines.join("\n").replaceAll("\u00a0", " ");
}

/** Departments as select options, in shop order. */
export const DEPARTMENT_OPTIONS = DEPARTMENT_ORDER.map((d) => ({ value: d, label: DEPARTMENT_LABELS[d] }));
