import { CALENDAR_LIMITS, type MealKind, type MealOptionStatus, type MealSlot, type OptionStanding, type VoteCloseRule, type VoteUnresolvedReason, type WheelScope } from "@boh/contracts";
import { zonedHour } from "../cost/time.ts";
import { addDays } from "./calendar.ts";

/**
 * The rules of a meal still to be decided (docs/algoritmi/calendario-proposte.md §3–§5, §7),
 * steps 4a, 4b and 4c: when one may propose, what counts as the same option twice, what a decision and
 * its «Annulla» do to the options, which votes count and who is ahead, when the vote closes by
 * itself and with what, which options go on the wheel. The API asks these functions under the calendar's lock and writes what
 * they answer. No React, ORM or HTTP here.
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

export type AlternativeRefusal = "undecided" | "leftovers" | "cooked" | "past" | "round_limit";

/** Whether «Proponi un'alternativa» can open a new round on a meal (§3.4). */
export function alternativeRefusal(meal: { kind: MealKind; date: string; round: number; cooked?: boolean }, today: string): AlternativeRefusal | null {
  if (meal.kind === "undecided") return "undecided";
  if (meal.kind === "leftovers") return "leftovers";
  if (meal.cooked) return "cooked";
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

export interface BallotOption {
  id: string;
  /** The order of proposal: it lines up the rows, it never makes an option win (§5.4). */
  position: number;
  /** What the meal was before «Proponi un'alternativa». */
  wasMeal: boolean;
  /** Its recipe is still there: otherwise it can't win (§4.5). */
  selectable: boolean;
  /** Who pressed «Mi va», counted or not. */
  voters: readonly string[];
}
export interface RankedOption {
  id: string;
  /** Only the ones that count. */
  votes: number;
  selectable: boolean;
  standing: OptionStanding;
}

/**
 * The options in the order of §5.4: more votes of who is at the table (`seated`), then what was
 * there, then the order of proposal, only to line them up. Ahead is one option, with at least a
 * vote; without what was there among them, the ones with the most votes are tied. One that can't be
 * chosen is never ahead.
 */
export function rankOptions(options: readonly BallotOption[], seated: ReadonlySet<string>): RankedOption[] {
  const rows = options
    .map((o) => ({ o, votes: new Set(o.voters.filter((v) => seated.has(v))).size }))
    .sort((a, b) => b.votes - a.votes || Number(b.o.wasMeal) - Number(a.o.wasMeal) || a.o.position - b.o.position);
  const most = Math.max(0, ...rows.filter((r) => r.o.selectable).map((r) => r.votes));
  const top = most > 0 ? rows.filter((r) => r.o.selectable && r.votes === most) : [];
  const ahead = top.length === 1 ? top[0] : top.find((r) => r.o.wasMeal);
  return rows.map((r) => ({
    id: r.o.id,
    votes: r.votes,
    selectable: r.o.selectable,
    standing: r === ahead ? "leading" : !ahead && top.includes(r) ? "tied" : "none",
  }));
}

type WheelOption = Pick<RankedOption, "id" | "selectable" | "standing">;

/**
 * The slices of the wheel (§6.1), in the order given: the tied ones, or all that can win. Empty when
 * there are fewer than two, because then there is nothing to draw.
 */
export function wheelSlices<T extends WheelOption>(options: readonly T[], scope: WheelScope): T[] {
  const slices = options.filter((o) => o.selectable && (scope === "all" || o.standing === "tied"));
  return slices.length >= 2 ? slices : [];
}

/** What the page offers first: the tied ones when there are, otherwise all. */
export const defaultWheelScope = (options: readonly WheelOption[]): WheelScope => (wheelSlices(options, "tied").length > 0 ? "tied" : "all");

export type VoteOutcome = { kind: "winner"; id: string; votes: number } | { kind: "wheel" } | { kind: "unresolved"; reason: VoteUnresolvedReason };

/**
 * What the deadline does (§5.5): the one ahead wins; between tied ones the wheel turns, unless its
 * spins for the meal (`draws` so far) are used up; no vote that counts or nothing to choose decide
 * nothing.
 */
export function closeOutcome(ranked: readonly RankedOption[], draws: number): VoteOutcome {
  const ahead = ranked.find((r) => r.standing === "leading");
  if (ahead) return { kind: "winner", id: ahead.id, votes: ahead.votes };
  if (wheelSlices(ranked, "tied").length > 0) return draws < CALENDAR_LIMITS.wheelDrawsPerMeal ? { kind: "wheel" } : { kind: "unresolved", reason: "tie" };
  // Voted, but only what can't be chosen any more: «senza voti» would be false.
  const gone = ranked.length > 0 && (ranked.every((r) => !r.selectable) || ranked.some((r) => r.votes > 0));
  return { kind: "unresolved", reason: gone ? "unavailable" : "no_votes" };
}

/** When a rule closes the vote on a meal of that day, in Rome (§5.5); null by hand. */
export function closingTime(rule: VoteCloseRule, date: string): Date | null {
  if (rule === "evening_before") return zonedHour(addDays(date, -1), CALENDAR_LIMITS.closeEveningBeforeHour);
  if (rule === "morning_of") return zonedHour(date, CALENDAR_LIMITS.closeMorningOfHour);
  return null;
}

/** «La mattina stessa» at 10 is too late for breakfast. */
export const closeRuleFits = (rule: VoteCloseRule, slot: MealSlot): boolean => rule !== "morning_of" || slot !== "breakfast";

export type Deadline = { closeRule: VoteCloseRule; closesAt: Date | null };
const BY_HAND: Deadline = { closeRule: "manual", closesAt: null };

/** A rule on a meal of that day and place, or null when it doesn't fit there or its time is past. */
export function deadlineFor(rule: VoteCloseRule, meal: { date: string; slot: MealSlot }, now: Date): Deadline | null {
  if (!closeRuleFits(rule, meal.slot)) return null;
  const closesAt = closingTime(rule, meal.date);
  return closesAt && closesAt <= now ? null : { closeRule: rule, closesAt };
}

/** The deadline nobody chose (§5.5): the evening before, or the morning of the day, or by hand. */
export const defaultDeadline = (meal: { date: string; slot: MealSlot }, now: Date): Deadline =>
  deadlineFor("evening_before", meal, now) ?? deadlineFor("morning_of", meal, now) ?? BY_HAND;

/**
 * The same rule on another day (§5.5): its new time, or by hand when that is past. «La mattina
 * stessa» moved to a breakfast becomes the deadline a breakfast would have.
 */
export const movedDeadline = (rule: VoteCloseRule, meal: { date: string; slot: MealSlot }, now: Date): Deadline =>
  closeRuleFits(rule, meal.slot) ? (deadlineFor(rule, meal, now) ?? BY_HAND) : defaultDeadline(meal, now);
