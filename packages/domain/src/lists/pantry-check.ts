import type { ItemPantryCheck, ItemState, PantryAnswer, ProposedItem, Quantity, Requirement, SufficiencyConfirmation } from "@boh/contracts";

/**
 * «Forse ce l'hai»: the pantry has some of what a recipe needs, but nobody knows whether it is
 * enough (no amount, a «q.b.») or still good (past its usual life). The list neither counts on it
 * nor buys it: whoever shops says which (docs/algoritmi/spesa.md §4.3, frigo.md §8.2).
 */

/** The needs only a person can settle. One already answered in the list's own inputs is not asked again. */
export const pantryDoubts = (requirements: readonly Requirement[]): Requirement[] =>
  requirements.filter(
    (r) => r.status === "to_confirm" && r.ingredient !== null && !r.confirmation?.valid && (r.presenceUnknownLotIds.length > 0 || (r.hasUnknownPart && (r.pantry?.holds ?? "nothing") !== "nothing")),
  );

/** What to tell the engine to know what those needs would cost if bought: no amount asks for one package. */
export const asIfBought = (doubts: readonly Requirement[]): SufficiencyConfirmation[] =>
  doubts.map((r) => ({ requirementId: r.requirementId, kind: r.hasUnknownPart ? "one_package" : "not_enough", requiredQuantity: r.required, scale: r.scale }));

/**
 * The rows with their question. `bought`: the needs and the rows of the same engine run with
 * `asIfBought`. There a package may serve this need and another row too: that one is already in
 * the list with its price, so here the amount is said without a product.
 */
export function withPantryChecks(
  items: readonly ProposedItem[],
  doubts: readonly Requirement[],
  bought: { items: readonly ProposedItem[]; requirements: readonly Requirement[] },
  { pastLotIds, hasStore }: { pastLotIds: ReadonlySet<string>; hasStore: boolean },
): ProposedItem[] {
  const asked = new Map(doubts.map((r) => [r.requirementId, r]));
  return items.map((item) => {
    const r = item.requirementIds.length === 1 ? asked.get(item.requirementIds[0]!) : undefined;
    if (!r) return item;
    const own = bought.items.find((i) => i.key === item.key);
    const need = bought.requirements.find((x) => x.requirementId === r.requirementId);
    const missing = own ? own.missing : need?.missing ? { value: need.missing, unit: need.baseUnit } : null;
    const past = r.presenceUnknownLotIds.length > 0 && r.presenceUnknownLotIds.every((id) => pastLotIds.has(id));
    const pantryCheck: ItemPantryCheck = {
      reason: past ? "past_usual_life" : "unknown_quantity",
      ifBought: { missing, product: own?.product ?? null, uncertainty: own ? own.uncertainty : hasStore ? "missing_price" : "no_store" },
    };
    return { ...item, pantryCheck };
  });
}

/** The row once answered. `answeredFor`: the need the answer was given for. The other answer is still one tap away. */
export function answerPantry(item: ProposedItem, answer: PantryAnswer, answeredFor: Quantity | null = item.required): ProposedItem {
  const check = item.pantryCheck;
  if (!check) return item;
  const row = answer === "buy" ? check.ifBought : { missing: null, product: null, uncertainty: "pantry_quantity_unknown" as const };
  return { ...item, ...row, pantryCheck: { ...check, answer, answeredFor } };
}

/** «C'è» takes the row off what is to buy. */
export const stateOfItem = (item: Pick<ProposedItem, "pantryCheck">): ItemState => (item.pantryCheck?.answer === "have" ? "not_needed" : "needed");

type Row = { content: ProposedItem | null; state: ItemState };

/** Nobody has answered yet. A ticked row was bought: whoever shows it leaves those out. */
export const isPantryQuestion = (i: Row): boolean => i.state === "needed" && !!i.content?.pantryCheck && !i.content.pantryCheck.answer;

/** Somebody said it is at home. */
export const isAtHome = (i: Row): boolean => i.state === "not_needed" && i.content?.pantryCheck?.answer === "have";
