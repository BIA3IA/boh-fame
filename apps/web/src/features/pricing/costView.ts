import type { CostMetric, PurchaseLine, Quote, Requirement, SufficiencyConfirmation } from "@boh/contracts";
import { costGaps, packagesNeeded } from "@boh/domain";
import { euro } from "./format.ts";

/**
 * What the «Costo» box says, out of a quote (docs/design.md, «La pagina di una ricetta»): one amount,
 * what it leaves out in words, and the other two metrics as sentences only when they add something.
 * Unknown stays unknown: a missing price is a name in «senza …», never a zero or a «+ ?».
 */

/** «sesamo», «sale e pepe», «sale, pepe e origano»; past three, «5 ingredienti». */
export function namesText(names: readonly string[], max = 3): string {
  const lower = names.map((n) => (n ? n.charAt(0).toLocaleLowerCase("it-IT") + n.slice(1) : n));
  if (lower.length > max) return `${lower.length} ingredienti`;
  if (lower.length <= 1) return lower[0] ?? "";
  return `${lower.slice(0, -1).join(", ")} e ${lower.at(-1)}`;
}

/** The needs a metric has no value for, in the order of the recipe. */
export function missingIds(q: Pick<Quote, "requirements">, m: Pick<CostMetric, "unresolved">): string[] {
  const ids = new Set(m.unresolved.map((u) => u.requirementId));
  return q.requirements.filter((r) => ids.has(r.requirementId)).map((r) => r.requirementId);
}

const nameOf = (q: Pick<Quote, "requirements">, ids: readonly string[]) => {
  const names = new Map(q.requirements.map((r) => [r.requirementId, r.name]));
  return ids.map((id) => names.get(id) ?? "un ingrediente");
};

const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x) => b.includes(x));

/** A metric's amount: the total when complete, otherwise what is priced; null when nothing is. Never a zero for what we don't know. */
export function amountOf(m: CostMetric): number | null {
  const total = m.totalCents ?? m.estimatedTotalCents;
  if (total !== null) return total;
  const part = m.estimatedSubtotalCents ?? m.knownSubtotalCents;
  return part > 0 ? part : null;
}

export interface Headline {
  /** «Circa 5,68 €», «Hai già tutto», «Mancano 3 prezzi su 3». */
  main: string;
  /** The amount is a number one can compare: shown big, in tabular figures. */
  isAmount: boolean;
  /** «circa 1,42 € a persona». */
  perPerson: string | null;
  /** «senza semi di sesamo»: what the amount leaves out, said once. */
  without: string | null;
}

/** The answer to «quanto mi costa?»: what is still to buy at this store. `people`: when the recipe is for people. */
export function headline(q: Pick<Quote, "costs" | "requirements">, people: number | null): Headline {
  const m = q.costs.missingPurchase;
  const total = m.totalCents ?? m.estimatedTotalCents;
  if (m.totalGroups === 0 || total === 0) return { main: "Hai già tutto", isAmount: false, perPerson: null, without: null };
  const cents = amountOf(m);
  const missing = missingIds(q, m);
  const without = total === null && missing.length > 0 ? `senza ${namesText(nameOf(q, missing))}` : null;
  if (cents === null) {
    const gaps = costGaps(m);
    // Nothing has a price yet: how many are missing, or that the choice below is the person's.
    const main = gaps.prices > 0 ? (gaps.prices === 1 ? `Manca 1 prezzo su ${m.totalGroups}` : `Mancano ${gaps.prices} prezzi su ${m.totalGroups}`) : "Scegli sotto cosa compri";
    return { main, isAmount: false, perPerson: null, without: null };
  }
  const perPerson = people && people > 1 ? `circa ${euro(Math.round(cents / people))} a persona` : null;
  return { main: `Circa ${euro(cents)}`, isAmount: true, perPerson, without };
}

/**
 * The other two metrics, as small sentences, only when they say something the amount doesn't:
 * what ends up in the dish, and what one would spend without the pantry when a pantry is counted.
 */
export function sideNotes(q: Pick<Quote, "costs" | "requirements" | "pantry">): string[] {
  const main = q.costs.missingPurchase;
  const mainMissing = missingIds(q, main);
  const mainCents = amountOf(main);
  const notes: string[] = [];
  const tail = (m: CostMetric) => {
    if ((m.totalCents ?? m.estimatedTotalCents) !== null) return "";
    const ids = missingIds(q, m);
    if (ids.length === 0) return "";
    // The same gaps as the amount above: said there already.
    return sameSet(ids, mainMissing) && mainCents !== null ? "" : `, senza ${namesText(nameOf(q, ids))}`;
  };
  const full = q.costs.fullPurchase;
  const fullCents = amountOf(full);
  if (q.pantry && fullCents !== null && fullCents !== mainCents) notes.push(`Senza la dispensa spenderesti circa ${euro(fullCents)}${tail(full)}.`);
  const used = q.costs.consumption;
  const usedCents = amountOf(used);
  if (usedCents !== null && usedCents !== mainCents) notes.push(`Quello che finisce nel piatto vale circa ${euro(usedCents)}${tail(used)}.`);
  return notes;
}

/** What a person answers on a row: they have it, or they buy it. */
export type HaveOrBuy = "have" | "buy";

const notConvertible = (q: Pick<Quote, "costs">, requirementId: string) =>
  [...q.costs.missingPurchase.unresolved, ...q.costs.fullPurchase.unresolved].some((u) => u.requirementId === requirementId && u.reason === "unit_not_convertible");

/**
 * Whether a row asks «Ce l'ho» / «Lo compro», and what «Lo compro» tells the engine: one package of
 * what has no amount (q.b., «1 rotolo» the shop sells loose), or «non basta» for a pantry lot of
 * unknown amount. null for «Lo compro» when only «Ce l'ho» can be said: three pieces of what is
 * sold by weight can't be counted in packages. An answer already given keeps the row asking, so it
 * can be changed or taken back.
 */
export function rowChoice(q: Pick<Quote, "costs">, r: Requirement, answered: boolean): { buy: SufficiencyConfirmation["kind"] | null } | null {
  if (r.ingredient === null) return null;
  const uncountable = notConvertible(q, r.requirementId);
  const asks = r.status === "to_confirm" || (r.confirmation !== null && !r.confirmation.valid) || (r.status === "to_buy" && uncountable) || answered;
  if (!asks) return null;
  const buy = r.hasUnknownPart && (packagesNeeded(r) === null || uncountable) ? "one_package" : r.presenceUnknownLotIds.length > 0 ? "not_enough" : null;
  return { buy };
}

export const answerOf = (c: SufficiencyConfirmation | undefined): HaveOrBuy | null => (c ? (c.kind === "sufficient" ? "have" : "buy") : null);

const linesOf = (lines: PurchaseLine[] | undefined, requirementId: string) => (lines ?? []).filter((l) => l.requirementIds.includes(requirementId));

/**
 * What to show for a need: the lines in the amount, or, when there is none, what one would buy for
 * it, which is in no total. `counted` says which.
 */
export function linesFor(q: Pick<Quote, "purchaseLines" | "possibleLines">, requirementId: string): { lines: PurchaseLine[]; counted: boolean } {
  const all = linesOf(q.purchaseLines, requirementId);
  const missing = all.filter((l) => l.metric === "missing_purchase");
  if (missing.length > 0) return { lines: missing, counted: true };
  if (all.length > 0) return { lines: all, counted: false };
  return { lines: linesOf(q.possibleLines, requirementId), counted: false };
}
