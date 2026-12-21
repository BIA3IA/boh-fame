import { CALENDAR_LIMITS, type MealKind, type MealOptionStatus } from "@boh/contracts";

/**
 * The rules of a meal still to be decided (docs/algoritmi/calendario-proposte.md §3, §4, §7),
 * step 4a: when one may propose, what counts as the same option twice, what a decision and its
 * «Annulla» do to the options. The API asks these functions under the calendar's lock and writes
 * what they answer. No React, ORM or HTTP here.
 */

/**
 * A free text as a key (§4.4, A.1): «Pizza fuori», «pizza  fuori» and «pizza fuori!» are the same.
 * A text made only of punctuation keeps it, so it still has a key of its own.
 */
export function normalizeOptionText(text: string): string {
  const plain = text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLocaleLowerCase("it")
    .replace(/\s+/gu, " ")
    .trim();
  return plain.replace(/^[\s\p{P}]+|[\s\p{P}]+$/gu, "") || plain;
}

/**
 * Two open options of a meal never share a key: `r:` a recipe, `t:` a free text, so a recipe and
 * a text with the same name stay different. `r:gone` is the meal's own recipe, deleted before
 * someone proposed an alternative: at most one per round.
 */
export const recipeOptionKey = (recipeId: string | null): string => `r:${recipeId ?? "gone"}`;
export const textOptionKey = (text: string): string => `t:${normalizeOptionText(text)}`;

/** Open options one person may have in a meal (§4.1): 4 in a house, all 6 in one's own calendar. */
export const optionsPerPerson = (inHouse: boolean): number => (inHouse ? CALENDAR_LIMITS.openOptionsPerPerson : CALENDAR_LIMITS.openOptionsPerMeal);

export interface OpenOption {
  id: string;
  key: string;
  /** null: the account is gone. */
  proposer: string | null;
}

/** One proposes until the end of the meal's day in Rome (§5.6); after that the meal is only decided. */
export const proposalsOpenOn = (mealDate: string, today: string): boolean => mealDate >= today;

export type Proposal = { kind: "add" } | { kind: "duplicate"; id: string } | { kind: "refused"; why: "past" | "meal_full" | "person_full" };

/**
 * What proposing does, the meal being undecided. A duplicate comes before the limits: proposing
 * what is already there adds nothing, even with six options.
 */
export function proposeOption(open: readonly OpenOption[], incoming: { key: string; proposer: string }, ctx: { mealDate: string; today: string; inHouse: boolean }): Proposal {
  if (!proposalsOpenOn(ctx.mealDate, ctx.today)) return { kind: "refused", why: "past" };
  const same = open.find((o) => o.key === incoming.key);
  if (same) return { kind: "duplicate", id: same.id };
  if (open.length >= CALENDAR_LIMITS.openOptionsPerMeal) return { kind: "refused", why: "meal_full" };
  if (open.filter((o) => o.proposer === incoming.proposer).length >= optionsPerPerson(ctx.inHouse)) return { kind: "refused", why: "person_full" };
  return { kind: "add" };
}

export type AlternativeRefusal = "undecided" | "leftovers" | "past" | "round_limit";

/** Whether «Proponi un'alternativa» can open a new round on a meal (§3.4). */
export function alternativeRefusal(meal: { kind: MealKind; date: string; round: number }, today: string): AlternativeRefusal | null {
  if (meal.kind === "undecided") return "undecided";
  if (meal.kind === "leftovers") return "leftovers";
  if (!proposalsOpenOn(meal.date, today)) return "past";
  if (meal.round >= CALENDAR_LIMITS.voteRoundsPerMeal) return "round_limit";
  return null;
}

export interface RoundOption {
  id: string;
  round: number;
  status: MealOptionStatus;
}
export type StatusChange = { id: string; status: MealOptionStatus };

/** Deciding (§3.3): the winner is chosen, the other open options of the round are discarded; nothing else moves. */
export function closeRound(options: readonly RoundOption[], round: number, winnerId: string): StatusChange[] | null {
  const open = options.filter((o) => o.round === round && o.status === "open");
  if (!open.some((o) => o.id === winnerId)) return null;
  return open.map((o) => ({ id: o.id, status: o.id === winnerId ? "chosen" : "discarded" }));
}

/** «Annulla» of a decision (§3.3, §7.2): only what that decision closed opens again; withdrawn options stay withdrawn. */
export const reopenRound = (options: readonly RoundOption[], round: number): StatusChange[] =>
  options.filter((o) => o.round === round && (o.status === "chosen" || o.status === "discarded")).map((o) => ({ id: o.id, status: "open" }));

export type UndoRefusal = "other_decision" | "expired" | "changed";

/**
 * Whether a decision can still be taken back (§3.3, A.9). The caller names the decision it saw,
 * by round and by the meal's version right after it: a late «Annulla» of an old decision never
 * undoes a newer one in the same round.
 */
export function undoRefusal(
  meal: { round: number; version: number; decidedVersion: number | null; decidedAt: Date | null },
  seen: { round: number; decidedVersion: number },
  now: Date,
): UndoRefusal | null {
  if (meal.decidedAt === null || meal.round !== seen.round || meal.decidedVersion !== seen.decidedVersion) return "other_decision";
  if (now.getTime() - meal.decidedAt.getTime() > CALENDAR_LIMITS.decisionUndoMinutes * 60_000) return "expired";
  if (meal.version !== meal.decidedVersion) return "changed";
  return null;
}
