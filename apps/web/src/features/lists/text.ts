import { DEPARTMENT_LABELS, DEPARTMENT_ORDER, type ItemSeen, type ItemUncertainty, type RestockReason, type ShoppingItem, type ShoppingList } from "@boh/contracts";
import { cap, keepUnits } from "../../lib/text.ts";
import { euro, qtyLabel } from "../pricing/format.ts";

export const UNCERTAINTY: Record<ItemUncertainty, string> = {
  quantity_unknown: "quantità da completare",
  pantry_quantity_unknown: "non sappiamo se quello in dispensa basta",
  unit_not_convertible: "unità non convertibile",
  ingredient_unresolved: "ingrediente da riconoscere",
  no_product: "nessun prodotto in questo negozio",
  missing_price: "prezzo mancante",
  unavailable: "esaurito in questo negozio",
  variable_weight: "peso variabile: prezzo indicativo",
  no_store: "nessun negozio scelto",
};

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

/** "servono 540 g · ne mancano 490 g" — unknown stays unknown. */
export function needText(item: ShoppingItem): string | null {
  const c = item.content;
  if (!c) return item.quantityText;
  // A restock row is not a recipe's need: how much to buy, if anything says it.
  if (item.origin === "restock") return c.required ? `da comprare: ${qtyLabel(c.required)}` : null;
  const parts: string[] = [];
  if (c.required) parts.push(`servono ${qtyLabel(c.required)}${c.hasUnknownPart ? " + q.b." : ""}`);
  else if (c.hasUnknownPart) parts.push("q.b.");
  if (c.missing && c.required && c.missing.value !== c.required.value) parts.push(`ne mancano ${qtyLabel(c.missing)}`);
  return parts.join(" · ") || null;
}

/** "490 g", "490 g + q.b.", "2 pacchi": how much to buy. Null when the row doesn't say. */
function amountText(s: ItemSeen): string | null {
  if (s.quantityText) return s.quantityText;
  const q = s.missing ?? s.required;
  return q ? `${qtyLabel(q)}${s.hasUnknownPart ? " + q.b." : ""}` : s.hasUnknownPart ? "q.b." : null;
}

/** A tick that was not saved, because the row asks for another amount than the one it was put on. */
export function amountChangedText(name: string, seen: ItemSeen, now: ItemSeen): string {
  const [before, after] = [amountText(seen), amountText(now)];
  const what = before && after && before !== after ? `: era ${before}, adesso è ${after}` : "";
  return `La quantità di «${cap(name)}» è cambiata${what}. La spunta non è stata salvata: controlla quanto ne hai, poi spunta di nuovo.`;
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

/** Plain text for "Copia testo" (spec §15.2): what to buy, by department. */
export function listAsText(list: ShoppingList): string {
  const needed = list.items.filter((i) => i.state === "needed");
  const lines = [list.name];
  if (list.context.storeName) lines.push(`Negozio: ${list.context.storeName}`);
  for (const g of groupByDepartment(needed)) {
    lines.push("", g.label.toUpperCase());
    for (const i of g.items) {
      const detail = productText(i) ?? needText(i);
      const top = `${i.toCheck ? " (controlla se basta)" : ""}${i.topUp ? ` (da integrare: +${qtyLabel(i.topUp)})` : ""}`;
      lines.push(`${i.checked ? "[x]" : "[ ]"} ${cap(i.name)}${detail ? ` — ${detail}` : ""}${top}${i.note ? ` · ${i.note}` : ""}`);
    }
  }
  if (list.totals.knownCents !== null) {
    lines.push("", `Da spendere: ${euro(list.totals.knownCents)}${list.totals.complete ? "" : ` + ${list.totals.undeterminedRows} righe senza prezzo`}`);
  }
  // Prices from a real provider keep their credit in the copied text too (ODbL).
  const credits = new Map(needed.flatMap((i) => (i.content?.product?.attribution ? [[i.content.product.attribution.providerKey, i.content.product.attribution] as const] : [])));
  for (const a of credits.values()) lines.push(`Prezzi: ${a.label}${a.licence ? `, licenza ${a.licence}` : ""}${a.url ? ` (${a.url})` : ""}`);
  // Plain spaces: this text is pasted and searched elsewhere.
  return lines.join("\n").replaceAll("\u00a0", " ");
}

/** Departments as select options, in shop order. */
export const DEPARTMENT_OPTIONS = DEPARTMENT_ORDER.map((d) => ({ value: d, label: DEPARTMENT_LABELS[d] }));
