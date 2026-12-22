import { CALENDAR_LIMITS, MEAL_COMMENT_KINDS, MealCommentCreate, MealCommentsRead, MealCommentUpdate, MealSlot, MealVoteEvent, type MealComment, type MealCommentKind, type MealCommentList } from "@boh/contracts";
import { schema as s, type Database, type Tx } from "@boh/db";
import { commentsOpenOn, isUnread, zonedDate } from "@boh/domain";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { Hono } from "hono";
import { z } from "zod";
import { myMember } from "../calendar/comments.ts";
import { houseAccess } from "../houses/access.ts";
import { AppError, notFound } from "../http/errors.ts";
import type { AppEnv } from "../http/env.ts";
import { jsonBody, uuidParam } from "../http/validate.ts";
import { withIdempotency } from "../security/idempotency.ts";
import { enforceLimit, LIMITS } from "../security/rate-limit.ts";
import { requireAccount } from "../security/session.ts";
import { inTransaction } from "../transaction.ts";
import { calendarVisible, lockMeal, nowOf, type CalendarRow } from "./calendars.ts";

/**
 * Comments on personal and house meals: the owner or active house members read and write.
 * Every other account receives 404; without an account the answer is the usual 401 or 403, given
 * before looking at the id, so it says nothing about it. Only who wrote a comment edits or deletes it; who manages the
 * house takes away the others', leaving «Commento tolto da…». No comment text is ever logged:
 * the request log has the path only, and errors carry no input.
 */

type Db = Database | Tx;
type MealRow = typeof s.meals.$inferSelect;
type CommentRow = typeof s.mealComments.$inferSelect;
type MemberRow = typeof s.houseMembers.$inferSelect;

const owns = (comment: CommentRow, me: MemberRow | null, principalId: string) => me ? comment.authorMemberId === me.id : comment.authorPrincipalId === principalId;

const closed = () => new AppError(422, "COMMENTS_CLOSED", `Non si commenta più: il pasto è di più di ${CALENDAR_LIMITS.commentDaysAfter} giorni fa.`);
const full = () => new AppError(409, "COMMENTS_FULL", `Questo pasto ha già ${CALENDAR_LIMITS.commentsPerMeal} commenti.`);
const notYours = () => new AppError(403, "FORBIDDEN", "Si modificano solo i propri commenti.");

const Payload = z.union([
  z.object({ from: z.object({ date: z.string(), slot: MealSlot }), to: z.object({ date: z.string(), slot: MealSlot }), tableReset: z.boolean() }),
  z.object({ previousTitle: z.string() }),
]);

const KNOWN_COMMENT_KINDS = new Set<string>(MEAL_COMMENT_KINDS);
/** A kind written by a later version stays readable after a rollback, as a neutral line. */
const readCommentKind = (kind: string): MealCommentKind => (KNOWN_COMMENT_KINDS.has(kind) ? (kind as MealCommentKind) : "system");

/** A live meal owned by the reader or in their house, with membership when applicable. */
async function visibleMeal(db: Db, principalId: string, mealId: string): Promise<{ meal: MealRow; houseId: string | null; me: MemberRow | null }> {
  const [row] = await db
    .select({ meal: s.meals, houseId: s.calendars.houseId })
    .from(s.meals)
    .innerJoin(s.calendars, eq(s.calendars.id, s.meals.calendarId))
    .where(and(eq(s.meals.id, mealId), isNull(s.meals.deletedAt), calendarVisible(principalId)));
  if (!row) throw notFound();
  const me = row.houseId ? await myMember(db, row.houseId, principalId) : null;
  if (row.houseId && !me) throw notFound();
  return { meal: row.meal, houseId: row.houseId, me };
}

/** The same, for a write: the calendar is locked first, as for every write on a calendar (A.4). */
async function lockVisibleMeal(tx: Tx, principalId: string, mealId: string): Promise<{ meal: MealRow; calendar: CalendarRow; houseId: string | null; me: MemberRow | null }> {
  const { meal, calendar } = await lockMeal(tx, principalId, mealId);
  const me = calendar.houseId ? await myMember(tx, calendar.houseId, principalId) : null;
  if (calendar.houseId && !me) throw notFound();
  return { meal, calendar, houseId: calendar.houseId, me };
}

/**
 * A comment of a live visible meal the reader can see, with its meal; the calendar locked. A comment
 * deleted by who wrote it exists only for them (for «Annulla»): for the others it is gone.
 */
async function lockComment(tx: Tx, principalId: string, commentId: string) {
  const [found] = await tx
    .select({ mealId: s.mealComments.mealId })
    .from(s.mealComments)
    .innerJoin(s.meals, eq(s.meals.id, s.mealComments.mealId))
    .innerJoin(s.calendars, eq(s.calendars.id, s.meals.calendarId))
    .where(and(eq(s.mealComments.id, commentId), calendarVisible(principalId)));
  if (!found) throw notFound();
  const ctx = await lockVisibleMeal(tx, principalId, found.mealId);
  const [comment] = await tx.select().from(s.mealComments).where(and(eq(s.mealComments.id, commentId), eq(s.mealComments.mealId, ctx.meal.id))).for("update");
  if (!comment || (comment.deletedAt && !owns(comment, ctx.me, principalId))) throw notFound();
  return { ...ctx, comment };
}

/** Text comments not deleted: the 50 of a meal (§7.2). Taken-away ones still hold their place. */
async function countForLimit(tx: Tx, mealId: string): Promise<number> {
  const [row] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(s.mealComments)
    .where(and(eq(s.mealComments.mealId, mealId), eq(s.mealComments.kind, "text"), isNull(s.mealComments.deletedAt)));
  return row?.n ?? 0;
}

const author = alias(s.houseMembers, "author");
const actor = alias(s.houseMembers, "actor");
const remover = alias(s.houseMembers, "remover");

/** The comments of a meal as the reader sees them, oldest first. `onlyId`: just that one (even deleted, for its author). */
async function readComments(db: Db, principalId: string, meal: MealRow, houseId: string | null, me: MemberRow | null, today: string, onlyId: string | null = null): Promise<MealCommentList> {
  const rows = await db
    .select({
      comment: s.mealComments,
      authorName: author.displayName,
      authorState: author.state,
      actorName: actor.displayName,
      actorState: actor.state,
      removerName: remover.displayName,
      removerState: remover.state,
    })
    .from(s.mealComments)
    .leftJoin(author, eq(author.id, s.mealComments.authorMemberId))
    .leftJoin(actor, eq(actor.id, s.mealComments.actorMemberId))
    .leftJoin(remover, eq(remover.id, s.mealComments.removedByMemberId))
    .where(and(eq(s.mealComments.mealId, meal.id), onlyId ? eq(s.mealComments.id, onlyId) : isNull(s.mealComments.deletedAt)))
    .orderBy(asc(s.mealComments.createdAt), asc(s.mealComments.id));
  const [read] = await db
    .select({ seenAt: s.mealCommentReads.seenAt })
    .from(s.mealCommentReads)
    .where(and(eq(s.mealCommentReads.mealId, meal.id), me ? eq(s.mealCommentReads.houseMemberId, me.id) : eq(s.mealCommentReads.principalId, principalId)));
  const manages = houseId ? (await houseAccess(db, houseId, principalId)).role === "admin" : false;
  const open = commentsOpenOn(meal.date, today);
  const reader = me ? { memberId: me.id, joinedAt: me.joinedAt, seenAt: read?.seenAt ?? null } : null;
  const ref = (name: string | null, state: string | null) => ({ name, inHouse: state === "active" });
  const items = rows.map(({ comment: c, ...r }): MealComment => {
    const payload = Payload.safeParse(c.payload);
    const vote = MealVoteEvent.safeParse({ ...(c.payload as object | null), kind: c.kind });
    const mine = owns(c, me, principalId);
    const live = c.kind === "text" && !c.removedAt && !c.deletedAt;
    return {
      id: c.id,
      mealId: c.mealId,
      kind: readCommentKind(c.kind),
      // A line of the system whose actor deleted the account keeps no name (condivisione.md decision 8).
      author: !me ? { name: "Tu", me: true, inHouse: null } : { ...(c.kind === "text" ? ref(r.authorName, r.authorState) : ref(r.actorName, r.actorState)), me: (c.authorMemberId ?? c.actorMemberId) === me.id },
      body: c.removedAt ? null : c.body,
      moved: c.kind === "moved" && payload.success && "from" in payload.data ? (payload.data as { from: { date: string; slot: MealSlot }; to: { date: string; slot: MealSlot }; tableReset: boolean }) : null,
      previousTitle: c.kind === "recipe_changed" && payload.success && "previousTitle" in payload.data ? payload.data.previousTitle : null,
      vote: vote.success ? vote.data : null,
      removed: c.removedAt ? { by: c.removedByMemberId ? ref(r.removerName, r.removerState) : null } : null,
      edited: c.editedAt !== null,
      createdAt: c.createdAt.toISOString(),
      unread: reader ? isUnread({ byMemberId: c.authorMemberId ?? c.actorMemberId, createdAt: c.createdAt, live: !c.removedAt && !c.deletedAt }, reader, meal.date, today) : false,
      canEdit: live && mine && open,
      canDelete: live && mine,
      canRemove: live && !mine && manages,
      version: c.version,
    };
  });
  const limitCount = onlyId ? 0 : rows.filter((r) => r.comment.kind === "text").length;
  return {
    items,
    count: items.filter((c) => c.kind === "text" && !c.removed).length,
    open,
    full: limitCount >= CALENDAR_LIMITS.commentsPerMeal,
  };
}

async function oneComment(db: Db, principalId: string, meal: MealRow, houseId: string | null, me: MemberRow | null, today: string, id: string): Promise<MealComment> {
  const [comment] = (await readComments(db, principalId, meal, houseId, me, today, id)).items;
  if (!comment) throw notFound();
  return comment;
}

export const mealCommentRoutes = new Hono<AppEnv>()
  /** The comments of a visible meal, oldest first. Reading doesn't mark them read: PUT …/read does. */
  .get("/meals/:id/comments", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const { db } = c.get("deps");
    const { meal, houseId, me } = await visibleMeal(db, session.principalId, id);
    c.header("Cache-Control", "private, no-store");
    return c.json(await readComments(db, session.principalId, meal, houseId, me, zonedDate(nowOf(c))));
  })
  .post("/meals/:id/comments", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const body = await jsonBody(c, MealCommentCreate);
    const { db } = c.get("deps");
    const today = zonedDate(nowOf(c));
    const result = await inTransaction(db, async (tx) => {
      const ctx = await lockVisibleMeal(tx, session.principalId, id);
      // The calendar lock serializes the key lookup, comment and response record together.
      // Access is checked even when an old response can be replayed.
      return withIdempotency(c, session.principalId, `meals.comments.create:${id}`, body, async () => {
        // After the access check: the 20 every 10 minutes are about writing, not about guessing ids.
        enforceLimit(c, LIMITS.mealComments);
        if (!commentsOpenOn(ctx.meal.date, today)) throw closed();
        if ((await countForLimit(tx, ctx.meal.id)) >= CALENDAR_LIMITS.commentsPerMeal) throw full();
        const [row] = await tx
          .insert(s.mealComments)
          .values({ mealId: ctx.meal.id, kind: "text", authorMemberId: ctx.me?.id ?? null, authorPrincipalId: ctx.me ? null : session.principalId, body: body.body, createdAt: sql`clock_timestamp()` })
          .returning({ id: s.mealComments.id });
        return { status: 201 as const, body: await oneComment(tx, session.principalId, ctx.meal, ctx.houseId, ctx.me, today, row!.id) };
      }, tx);
    });
    return c.json(result.body, result.status);
  })
  /** Marks the comments read for me only (§7.6): nobody sees «letto da». Doesn't touch the meal's version. */
  .put("/meals/:id/comments/read", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const hasBody = (c.req.header("content-length") ?? "0") !== "0" || (c.req.header("content-type") ?? "").startsWith("application/json");
    const body = hasBody ? await jsonBody(c, MealCommentsRead) : {};
    const { db } = c.get("deps");
    const { meal, me } = await visibleMeal(db, session.principalId, id);
    let upTo = sql`now()`;
    if (body.lastCommentId) {
      const [last] = await db
        .select({ id: s.mealComments.id })
        .from(s.mealComments)
        .where(and(eq(s.mealComments.id, body.lastCommentId), eq(s.mealComments.mealId, meal.id)));
      if (!last) throw new AppError(422, "VALIDATION_FAILED", "Questo commento non è di questo pasto.", { fieldErrors: { lastCommentId: ["Commento sconosciuto"] } });
      // Read in the database: created_at has microseconds a JavaScript Date would drop.
      upTo = sql`(select created_at from ${s.mealComments} where id = ${last.id})`;
    }
    const readerColumn = me ? sql`house_member_id` : sql`principal_id`;
    await db.execute(sql`
      insert into ${s.mealCommentReads} (meal_id, ${readerColumn}, seen_at) values (${meal.id}, ${me?.id ?? session.principalId}, ${upTo})
      on conflict (meal_id, ${readerColumn}) do update set seen_at = greatest(${s.mealCommentReads.seenAt}, excluded.seen_at)`);
    return c.json({ ok: true });
  })
  /** Only who wrote it, while the meal can be commented (§7.3). The comment says «modificato». */
  .patch("/meal-comments/:id", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const body = await jsonBody(c, MealCommentUpdate);
    const { db } = c.get("deps");
    const today = zonedDate(nowOf(c));
    const ctx = await inTransaction(db, async (tx) => {
      const found = await lockComment(tx, session.principalId, id);
      const { comment } = found;
      if (comment.kind !== "text" || !owns(comment, found.me, session.principalId)) throw notYours();
      if (comment.deletedAt) throw notFound();
      if (comment.removedAt) throw new AppError(403, "FORBIDDEN", "Questo commento l'ha tolto chi gestisce la casa.");
      if (comment.version !== body.expectedVersion) {
        throw new AppError(409, "VERSION_CONFLICT", "Questo commento è appena cambiato. Ricarica e riprova.", { currentVersion: comment.version, retryable: true });
      }
      if (!commentsOpenOn(found.meal.date, today)) throw closed();
      if (comment.body !== body.body) {
        await tx
          .update(s.mealComments)
          .set({ body: body.body, editedAt: sql`now()`, version: sql`${s.mealComments.version} + 1` })
          .where(eq(s.mealComments.id, id));
      }
      return found;
    });
    return c.json(await oneComment(db, session.principalId, ctx.meal, ctx.houseId, ctx.me, today, id));
  })
  /**
   * One's own: deleted, with «Annulla» (the row goes after 24 hours). Someone else's: taken away by
   * who manages the house, «Commento tolto da Bianca» stays; a member gets 403 (§7.3, A.6).
   */
  .delete("/meal-comments/:id", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const { db } = c.get("deps");
    const now = nowOf(c);
    await inTransaction(db, async (tx) => {
      const { comment, me, houseId } = await lockComment(tx, session.principalId, id);
      if (comment.kind !== "text") throw new AppError(403, "FORBIDDEN", "Le righe che dicono cosa è cambiato nel pasto non si tolgono.");
      if (owns(comment, me, session.principalId)) {
        if (!comment.deletedAt) await tx.update(s.mealComments).set({ deletedAt: now, version: sql`${s.mealComments.version} + 1` }).where(eq(s.mealComments.id, id));
        return;
      }
      if (!houseId || !me) throw notFound();
      const access = await houseAccess(tx, houseId, session.principalId);
      if (access.role !== "admin") throw new AppError(403, "FORBIDDEN", "Solo chi gestisce la casa toglie i commenti degli altri.");
      if (!comment.removedAt) {
        await tx.update(s.mealComments).set({ removedAt: now, removedByMemberId: me.id, version: sql`${s.mealComments.version} + 1` }).where(eq(s.mealComments.id, id));
      }
    });
    return c.body(null, 204);
  })
  /** «Annulla» after deleting one's own comment, while its row is still there (24 hours). */
  .post("/meal-comments/:id/restore", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const { db } = c.get("deps");
    const now = nowOf(c);
    const today = zonedDate(now);
    const ctx = await inTransaction(db, async (tx) => {
      const found = await lockComment(tx, session.principalId, id);
      const { comment } = found;
      if (!comment.deletedAt) return found;
      if (now.getTime() - comment.deletedAt.getTime() > CALENDAR_LIMITS.commentRestoreHours * 3_600_000) {
        throw new AppError(410, "GONE", "È passato troppo tempo: il commento non si può più riportare indietro.");
      }
      if ((await countForLimit(tx, found.meal.id)) >= CALENDAR_LIMITS.commentsPerMeal) throw full();
      await tx.update(s.mealComments).set({ deletedAt: null, version: sql`${s.mealComments.version} + 1` }).where(eq(s.mealComments.id, id));
      return found;
    });
    return c.json(await oneComment(db, session.principalId, ctx.meal, ctx.houseId, ctx.me, today, id));
  });

/**
 * One's own comments for «Scarica i tuoi dati» (calendario.md §7.5): with the day, the place and the
 * meal's title. Deleted ones are not there; taken-away ones say so, with their text while it lasts.
 */
export async function exportComments(db: Db, houseId: string | null, memberId: string, includeMeal: boolean) {
  const rows = await db
    .select({
      date: s.meals.date,
      slot: s.meals.slot,
      mealTitle: s.meals.title,
      body: s.mealComments.body,
      createdAt: s.mealComments.createdAt,
      editedAt: s.mealComments.editedAt,
      removedAt: s.mealComments.removedAt,
    })
    .from(s.mealComments)
    .innerJoin(s.meals, eq(s.meals.id, s.mealComments.mealId))
    .innerJoin(s.calendars, eq(s.calendars.id, s.meals.calendarId))
    .where(and(houseId ? eq(s.calendars.houseId, houseId) : eq(s.calendars.ownerPrincipalId, memberId), houseId ? eq(s.mealComments.authorMemberId, memberId) : eq(s.mealComments.authorPrincipalId, memberId), isNull(s.mealComments.deletedAt), isNull(s.meals.deletedAt)))
    .orderBy(asc(s.meals.date), asc(s.mealComments.createdAt));
  return rows.map((r) => ({ date: includeMeal ? r.date : null, slot: includeMeal ? r.slot : null, mealTitle: includeMeal ? r.mealTitle : null, body: r.body, createdAt: r.createdAt.toISOString(), edited: r.editedAt !== null, removed: r.removedAt !== null }));
}

