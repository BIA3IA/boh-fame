import { CALENDAR_LIMITS, type CalendarDays, type Meal, type MealSlot, type MealVoteEvent } from "@boh/contracts";
import { schema as s, type Database, type Tx } from "@boh/db";
import { compareMeals, unreadFloor, zonedDate } from "@boh/domain";
import { and, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";

/**
 * What the meals and the houses need to know of the comments (docs/algoritmi/calendario.md
 * §7.4, §7.6): how many a meal has, how many are new for the reader, and the lines of the
 * system written when a meal with comments moves or changes recipe, or about its options. The routes of the
 * comments themselves are in routes/meal-comments.ts.
 */

type Db = Database | Tx;

/** Comments shown with their text on a meal: written, not deleted, not taken away. */
export const commentCountSql = (): SQL<number> =>
  sql<number>`(select count(*)::int from ${s.mealComments} mc where mc.meal_id = ${s.meals.id} and mc.kind = 'text' and mc.deleted_at is null and mc.removed_at is null)`;

type LastCommentRow = { body: string; name: string | null; active: boolean; me: boolean };

/**
 * The newest of those comments, for the line under a closed thread (calendario-giornaliero.md
 * §6.1): on one line, with one character more than what is shown, so `lastComment` knows it was
 * cut. Same reach as the meal's row: whoever reads the meal reads its thread.
 */
export const lastCommentSql = (principalId: string): SQL<LastCommentRow | null> =>
  sql<LastCommentRow | null>`(select json_build_object(
      'body', left(regexp_replace(mc.body, '\\s+', ' ', 'g'), ${CALENDAR_LIMITS.commentPreview + 1}::int),
      'name', hm.display_name,
      'active', coalesce(hm.state = 'active', false),
      'me', coalesce(hm.principal_id = ${principalId}, false))
    from ${s.mealComments} mc left join ${s.houseMembers} hm on hm.id = mc.author_member_id
    where mc.meal_id = ${s.meals.id} and mc.kind = 'text' and mc.deleted_at is null and mc.removed_at is null
    order by mc.created_at desc, mc.id desc limit 1)`;

export function lastComment(row: LastCommentRow | null, houseId: string | null): NonNullable<NonNullable<Meal["comments"]>["last"]> | null {
  if (!row) return null;
  const letters = [...row.body];
  const body = letters.length > CALENDAR_LIMITS.commentPreview ? `${letters.slice(0, CALENDAR_LIMITS.commentPreview).join("").trimEnd()}…` : row.body;
  return { author: houseId ? { name: row.name, me: row.me, inHouse: row.active } : { name: "Tu", me: true, inHouse: null }, body };
}

/**
 * A meal in an answer that `withIdempotency` keeps for 24 hours: without the words of its last
 * comment, someone else's, which must go when they delete it or their account.
 */
export function withoutLastComment(meal: Meal): Meal {
  if (!meal.comments) return meal;
  const { last: _last, ...comments } = meal.comments;
  return { ...meal, comments };
}

/**
 * Comments new for the reader on a meal (§7.6, the same rule as `isUnread` in the domain):
 * live, by someone else (a line of the system by whoever moved the meal; nameless ones count),
 * after the reader last opened them and after they joined, on a meal from 7 days ago on.
 * Needs `meals` and `calendars` in the query; 0 when the reader is not in the meal's house.
 * `writtenOnly` leaves out the lines of the system: when the two differ, the page says «novità»
 * instead of «commenti».
 */
export const commentUnreadSql = (principalId: string, today: string, writtenOnly = false): SQL<number> =>
  sql<number>`(select count(*)::int from ${s.mealComments} mc
    join ${s.houseMembers} me on me.house_id = ${s.calendars.houseId} and me.principal_id = ${principalId} and me.state = 'active'
    left join ${s.mealCommentReads} r on r.meal_id = mc.meal_id and r.house_member_id = me.id
    where mc.meal_id = ${s.meals.id}
      and ${s.meals.date} >= ${unreadFloor(today)}::date
      and mc.deleted_at is null and mc.removed_at is null
      ${writtenOnly ? sql`and mc.kind = 'text'` : sql``}
      and coalesce(mc.author_member_id, mc.actor_member_id) is distinct from me.id
      and mc.created_at > greatest(me.joined_at, coalesce(r.seen_at, me.joined_at)))`;

/**
 * The comments new for the reader in each of their houses' calendars, for the page Casa
 * («Novità nel calendario», §7.6).
 */
export async function unreadByHouse(db: Db, principalId: string, today: string): Promise<Map<string, number>> {
  const unread = commentUnreadSql(principalId, today);
  const rows = await db
    .select({ houseId: s.calendars.houseId, n: sql<number>`coalesce(sum(${unread}), 0)::int` })
    .from(s.meals)
    .innerJoin(s.calendars, eq(s.calendars.id, s.meals.calendarId))
    .innerJoin(s.houseMembers, and(eq(s.houseMembers.houseId, s.calendars.houseId), eq(s.houseMembers.principalId, principalId), eq(s.houseMembers.state, "active")))
    .where(and(isNull(s.meals.deletedAt), sql`${s.meals.date} >= ${unreadFloor(today)}::date`))
    .groupBy(s.calendars.houseId);
  return new Map(rows.filter((r) => r.houseId !== null).map((r) => [r.houseId!, r.n]));
}

export type ToDecide = NonNullable<CalendarDays["toDecide"]>;

/**
 * The meals still to be decided in these houses' calendars, from today on and in any week
 * (calendario-proposte.md §9.5). Waiting for the reader's vote: the same rule as `awaitingMyVote`
 * of the meal (options.ts), at the table and with no «Mi va» on any open option before the deadline.
 */
export async function undecidedByHouse(db: Db, principalId: string, houseIds: readonly string[], now: Date): Promise<Map<string, ToDecide>> {
  const today = zonedDate(now);
  const openOption = sql`select 1 from ${s.mealOptions} o where o.meal_id = ${s.meals.id} and o.status = 'open'`;
  const awaiting = sql<boolean>`(
    not exists (select 1 from ${s.mealOptionRounds} r where r.meal_id = ${s.meals.id} and r.round = ${s.meals.voteRound} and r.closes_at <= ${now.toISOString()}::timestamptz)
    and (${s.houseMembers.joinedAt} at time zone 'Europe/Rome')::date <= ${s.meals.date}
    and not exists (select 1 from ${s.mealAbsences} a where a.meal_id = ${s.meals.id} and a.house_member_id = ${s.houseMembers.id})
    and exists (${openOption})
    and not exists (${openOption} and exists (select 1 from ${s.mealOptionVotes} v where v.option_id = o.id and v.house_member_id = ${s.houseMembers.id})))`;
  const rows = await db
    .select({ houseId: s.houseMembers.houseId, id: s.meals.id, date: s.meals.date, slot: s.meals.slot, position: s.meals.position, awaiting })
    .from(s.meals)
    .innerJoin(s.calendars, eq(s.calendars.id, s.meals.calendarId))
    .innerJoin(s.houseMembers, and(eq(s.houseMembers.houseId, s.calendars.houseId), eq(s.houseMembers.principalId, principalId), eq(s.houseMembers.state, "active")))
    .where(and(inArray(s.calendars.houseId, [...houseIds]), eq(s.meals.kind, "undecided"), isNull(s.meals.deletedAt), sql`${s.meals.date} >= ${today}::date`));
  const out = new Map<string, ToDecide>();
  for (const houseId of houseIds) {
    const mine = rows.filter((r) => r.houseId === houseId).sort(compareMeals);
    const waiting = mine.filter((r) => r.awaiting);
    const first = waiting[0] ?? mine[0];
    out.set(houseId, { total: mine.length, awaiting: waiting.length, first: first ? { mealId: first.id, date: first.date } : null });
  }
  return out;
}

/** The reader's active membership in a house: whoever writes or reads comments is one. */
export async function myMember(db: Db, houseId: string, principalId: string) {
  const [member] = await db
    .select()
    .from(s.houseMembers)
    .where(and(eq(s.houseMembers.houseId, houseId), eq(s.houseMembers.principalId, principalId), eq(s.houseMembers.state, "active")));
  return member ?? null;
}

async function hasComments(tx: Tx, mealId: string): Promise<boolean> {
  const [row] = await tx
    .select({ id: s.mealComments.id })
    .from(s.mealComments)
    .where(and(eq(s.mealComments.mealId, mealId), eq(s.mealComments.kind, "text"), isNull(s.mealComments.deletedAt)))
    .limit(1);
  return row !== undefined;
}

export type MealChange =
  | { kind: "moved"; from: { date: string; slot: MealSlot }; to: { date: string; slot: MealSlot } }
  | { kind: "recipe_changed"; previousTitle: string };

/**
 * A line of the system in the meal's conversation (§7.4), only when the meal has comments: so
 * «io quel giorno torno tardi» doesn't stay on the wrong day without anyone understanding why.
 * Moving to another day resets the table: the system line records that fact too.
 */
export async function noteMealChange(tx: Tx, houseId: string | null, mealId: string, principalId: string, change: MealChange): Promise<void> {
  if (!(await hasComments(tx, mealId))) return;
  const actor = houseId ? await myMember(tx, houseId, principalId) : null;
  const payload = change.kind === "moved" ? { from: change.from, to: change.to, tableReset: houseId !== null && change.from.date !== change.to.date } : { previousTitle: change.previousTitle };
  // clock_timestamp(): after the comments of the same moment, so the line reads after them.
  await tx.insert(s.mealComments).values({ mealId, kind: change.kind, actorMemberId: actor?.id ?? null, payload, createdAt: sql`clock_timestamp()` });
}

/**
 * A line about a meal to be decided (calendario-proposte.md §9.5). Unlike a move, it is written
 * even when nobody commented: it is how the others notice there is something to choose. Only in a
 * house: one's own calendar tells nobody. The author is the line's actor, never in the payload; nobody when the deadline did it.
 */
export async function noteVoteEvent(tx: Tx, houseId: string | null, mealId: string, principalId: string | null, event: MealVoteEvent): Promise<void> {
  if (!houseId) return;
  const actor = principalId ? await myMember(tx, houseId, principalId) : null;
  const { kind, ...payload } = event;
  await tx.insert(s.mealComments).values({ mealId, kind, actorMemberId: actor?.id ?? null, payload, createdAt: sql`clock_timestamp()` });
}
