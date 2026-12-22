import type { MealSlot, OptionVoter, VoteCloseRule } from "@boh/contracts";
import { recipeVisibleInHouse, schema as s, type Database, type Tx } from "@boh/db";
import { deadlineFor, defaultDeadline, movedDeadline, rankOptions, splitTable, zonedDate, type Deadline, type RankedOption } from "@boh/domain";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { AppError } from "../http/errors.ts";

/**
 * «Mi va» and the deadline of the house meals to be decided (docs/algoritmi/calendario-proposte.md
 * §5, A.4, step 4b): the rows. Who counts, who is ahead and when it closes come from @boh/domain.
 * Rule and time are on the round, and a decision never clears them: the version of before decides
 * and undoes without knowing they exist (A.9). Writers hold the calendar's lock.
 */

type Db = Database | Tx;
type MealRow = typeof s.meals.$inferSelect;
type Place = { date: string; slot: MealSlot };

export const VOTE_CLOSE_JOB = "meal_vote_close";

/** Twice changes nothing (§5.2). */
export async function addVote(tx: Tx, optionId: string, memberId: string): Promise<void> {
  await tx.insert(s.mealOptionVotes).values({ optionId, houseMemberId: memberId }).onConflictDoNothing();
}

export async function removeVote(tx: Tx, optionId: string, memberId: string): Promise<void> {
  await tx.delete(s.mealOptionVotes).where(and(eq(s.mealOptionVotes.optionId, optionId), eq(s.mealOptionVotes.houseMemberId, memberId)));
}

export type VoteRow = { memberId: string; principalId: string; name: string; inHouse: boolean };

/** Who said «Mi va» on each option, the first first. */
export async function votesOf(db: Db, optionIds: readonly string[]): Promise<Map<string, VoteRow[]>> {
  const out = new Map<string, VoteRow[]>();
  if (optionIds.length === 0) return out;
  const rows = await db
    .select({ optionId: s.mealOptionVotes.optionId, memberId: s.houseMembers.id, principalId: s.houseMembers.principalId, name: s.houseMembers.displayName, state: s.houseMembers.state })
    .from(s.mealOptionVotes)
    .innerJoin(s.houseMembers, eq(s.houseMembers.id, s.mealOptionVotes.houseMemberId))
    .where(inArray(s.mealOptionVotes.optionId, [...optionIds]))
    .orderBy(asc(s.mealOptionVotes.createdAt), asc(s.houseMembers.id));
  for (const { optionId, state, ...r } of rows) out.set(optionId, [...(out.get(optionId) ?? []), { ...r, inHouse: state === "active" }]);
  return out;
}

export const toVoter = (v: VoteRow, principalId: string, proposerId: string | null, seated: ReadonlySet<string>): OptionVoter => ({
  name: v.name,
  inHouse: v.inHouse,
  me: v.principalId === principalId,
  proposer: v.principalId === proposerId,
  counts: seated.has(v.memberId),
});

/** The members whose votes count (§5.4): in the house now, and at the table of that meal. */
async function seatedAt(db: Db, houseId: string, meal: Pick<MealRow, "id" | "date">): Promise<Set<string>> {
  const members = await db
    .select({ id: s.houseMembers.id, joinedAt: s.houseMembers.joinedAt })
    .from(s.houseMembers)
    .where(and(eq(s.houseMembers.houseId, houseId), eq(s.houseMembers.state, "active")));
  const absent = await db.select({ id: s.mealAbsences.houseMemberId }).from(s.mealAbsences).where(eq(s.mealAbsences.mealId, meal.id));
  const { present } = splitTable(
    members.map((m) => ({ id: m.id, joinedOn: zonedDate(m.joinedAt), leftOn: null })),
    new Set(absent.map((a) => a.id)),
    meal.date,
  );
  return new Set(present.map((m) => m.id));
}

/** `titles`: of the options that can be chosen, and only of those. */
export type Standings = { ranked: RankedOption[]; titles: ReadonlyMap<string, string>; tableMembers: number };

/**
 * The vote as it stands, to decide on it: the open options ranked, and how many are at the table.
 * What can be chosen and its title come from one query: sharing a recipe, or not any more, takes no
 * lock of the calendar, so a second one could say otherwise.
 */
export async function standings(tx: Tx, houseId: string, meal: MealRow): Promise<Standings> {
  const rows = await tx
    .select({ id: s.mealOptions.id, position: s.mealOptions.position, wasMeal: s.mealOptions.wasMeal, title: sql<string | null>`case when ${s.mealOptions.kind} = 'free' then ${s.mealOptions.title} else ${s.recipeVersions.title} end` })
    .from(s.mealOptions)
    .leftJoin(s.recipes, and(eq(s.recipes.id, s.mealOptions.recipeId), recipeVisibleInHouse(houseId)))
    .leftJoin(s.recipeVersions, eq(s.recipeVersions.id, s.recipes.currentVersionId))
    .where(and(eq(s.mealOptions.mealId, meal.id), eq(s.mealOptions.round, meal.voteRound), eq(s.mealOptions.status, "open")));
  const options = rows.map((o) => ({ ...o, selectable: o.title !== null }));
  const titles = new Map(rows.flatMap(({ id, title }) => (title === null ? [] : [[id, title] as const])));
  const votes = await votesOf(tx, options.map((o) => o.id));
  const seated = await seatedAt(tx, houseId, meal);
  return { titles, ranked: rankOptions(options.map((o) => ({ ...o, voters: (votes.get(o.id) ?? []).map((v) => v.memberId) })), seated), tableMembers: seated.size };
}

// ---------------------------------------------------------------------------
// The deadline
// ---------------------------------------------------------------------------

/** The rule asked for, or the default (§5.5). One that is past, or that breakfast doesn't have, is a 422. */
export function chosenDeadline(rule: VoteCloseRule | undefined, place: Place, now: Date): Deadline {
  if (rule === undefined) return defaultDeadline(place, now);
  const deadline = deadlineFor(rule, place, now);
  if (deadline) return deadline;
  const message = rule === "morning_of" && place.slot === "breakfast" ? "Per la colazione la mattina stessa è già tardi." : "Questa scadenza è già passata: sceglietene un'altra.";
  throw new AppError(422, "VALIDATION_FAILED", message, { fieldErrors: { closeRule: [message] } });
}

export const noDeadlineHere = () => {
  const message = "Nel calendario personale non c'è scadenza: decidi tu.";
  return new AppError(422, "VALIDATION_FAILED", message, { fieldErrors: { closeRule: [message] } });
};

const isoOrNull = (d: Date | null) => d?.toISOString() ?? null;

/** The job that closes the vote at that moment. An old one, after a move, finds another time and does nothing. */
export async function queueClose(db: Db, mealId: string, round: number, closesAt: Date): Promise<void> {
  const at = closesAt.toISOString();
  await db
    .insert(s.jobs)
    .values({ type: VOTE_CLOSE_JOB, payload: { mealId, round, closesAt: at }, dedupeKey: `meal-vote-close:${mealId}:${round}:${at}`, runAt: closesAt })
    .onConflictDoNothing();
}

/** Writes a deadline on the open round, with its job in the same transaction. */
export async function setDeadline(tx: Tx, meal: Pick<MealRow, "id" | "voteRound">, deadline: Deadline): Promise<void> {
  await tx
    .update(s.mealOptionRounds)
    .set({ closeRule: deadline.closeRule, closesAt: deadline.closesAt })
    .where(and(eq(s.mealOptionRounds.mealId, meal.id), eq(s.mealOptionRounds.round, meal.voteRound)));
  if (deadline.closesAt) await queueClose(tx, meal.id, meal.voteRound, deadline.closesAt);
}

type RoundDeadline = Pick<typeof s.mealOptionRounds.$inferSelect, "closeRule" | "closesAt" | "undoneAt">;

/**
 * The deadline this round should have where the meal is now, or null when it already has it. It
 * differs after a move, after «Annulla» of a decision taken when the time was already past, and
 * when the version of before did either without knowing of deadlines (A.9).
 */
export function mendedDeadline(round: RoundDeadline, place: Place, now: Date): Deadline | null {
  if (!round.closeRule || !round.closesAt) return null;
  if (round.undoneAt && round.undoneAt >= round.closesAt) return { closeRule: "manual", closesAt: null };
  // Seen from when it was set, not from now: a time that is simply past is due, not wrong.
  const same = deadlineFor(round.closeRule, place, new Date(0));
  if (same && isoOrNull(same.closesAt) === isoOrNull(round.closesAt)) return null;
  return movedDeadline(round.closeRule, place, now);
}

/** After a move: the same rule on the new day and place (§5.5). */
export async function moveDeadline(tx: Tx, meal: Pick<MealRow, "id" | "voteRound">, place: Place, now: Date): Promise<void> {
  const [round] = await tx
    .select()
    .from(s.mealOptionRounds)
    .where(and(eq(s.mealOptionRounds.mealId, meal.id), eq(s.mealOptionRounds.round, meal.voteRound)));
  const next = round && mendedDeadline(round, place, now);
  if (next) await setDeadline(tx, meal, next);
}
