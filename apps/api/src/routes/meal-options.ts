import { AlternativeCreate, CALENDAR_LIMITS, DecisionCreate, DecisionUndoQuery, MealWheelDrawCreate, OptionCreate, OptionVotePut, type MealWheelDrawResult, type OptionResult } from "@boh/contracts";
import { schema as s, type Tx } from "@boh/db";
import { alternativeRefusal, proposalsOpenOn, undoRefusal, zonedDate, type AlternativeRefusal } from "@boh/domain";
import { and, eq, isNull, sql } from "drizzle-orm";
import { Hono, type Context } from "hono";
import { calendarVisible, recipeServings } from "../calendar/access.ts";
import { myMember, withoutLastComment } from "../calendar/comments.ts";
import { closeDueVotes } from "../calendar/deadline.ts";
import { allDraws, byWheel, lastDraws } from "../calendar/draws.ts";
import { addOption, currentRound, decide, holdOptionRecipes, loadOptionHistory, openAlternative, reopenWithdrawn, resolveOption, undoDecision, type MealRow, type OptionContext } from "../calendar/options.ts";
import { syncTableServings } from "../calendar/table.ts";
import { addVote, removeVote } from "../calendar/votes.ts";
import { spin, wheelLimit } from "../calendar/wheel.ts";
import { assertManages, houseAccess } from "../houses/access.ts";
import { AppError, notFound } from "../http/errors.ts";
import type { AppEnv } from "../http/env.ts";
import { jsonBody, uuidParam } from "../http/validate.ts";
import { withIdempotency } from "../security/idempotency.ts";
import { enforceLimit, LIMITS } from "../security/rate-limit.ts";
import { requireAccount } from "../security/session.ts";
import { inTransaction } from "../transaction.ts";
import { assertWritable, loadMeal, lockMeal, mealConflict, nowOf } from "./calendars.ts";

/**
 * Meals to be decided (docs/algoritmi/calendario-proposte.md, steps 4a, 4b and 4c, A.2–A.4): proposing and
 * withdrawing options, «Mi va», «Proponi un'alternativa», «Scegli questa», «Gira la ruota» and
 * their «Annulla», «Opzioni scartate». Creating, moving and copying such a meal are in calendars.ts with every other meal.
 * Every write reaches the meal through its calendar and the access filter (404 for anyone
 * else's), locks the calendar, then checks and writes; keys are looked up under that lock. A vote
 * whose deadline is past is closed first (`closeDueVotes`).
 */

const voteClosed = async (tx: Tx, ctx: OptionContext, meal: MealRow, message = "Il voto è chiuso: il pasto è già deciso.") =>
  new AppError(409, "VOTE_CLOSED", message, { details: { meal: await loadMeal(tx, ctx.principalId, meal.id, ctx.now) } });

/** Someone else, or the wheel, decided a moment before: the second one reads what (§5.5). */
async function justDecided(tx: Tx, ctx: OptionContext, meal: MealRow) {
  if (meal.decidedAt && byWheel(meal.decidedHow)) return voteClosed(tx, ctx, meal, `Ha appena deciso la ruota: ${meal.title}.`);
  const who = ctx.calendar.houseId && meal.decidedAt && meal.decidedByPrincipalId ? await myMember(tx, ctx.calendar.houseId, meal.decidedByPrincipalId) : null;
  return voteClosed(tx, ctx, meal, who ? `${who.displayName} ha appena scelto: ${meal.title}.` : undefined);
}

const optionGone = async (tx: Tx, ctx: OptionContext, meal: MealRow) =>
  new AppError(409, "VERSION_CONFLICT", "Questa opzione non c'è più.", { currentVersion: meal.version, retryable: true, details: { meal: await loadMeal(tx, ctx.principalId, meal.id, ctx.now) } });

const ALTERNATIVE_REFUSED: Record<AlternativeRefusal, { status: 409 | 422; code: "MEAL_UNDECIDED" | "MEAL_COOKED" | "VALIDATION_FAILED" | "VOTE_CLOSED" | "ROUND_LIMIT"; message: string }> = {
  undecided: { status: 409, code: "MEAL_UNDECIDED", message: "Questo pasto è già da decidere: aggiungi un'opzione." },
  leftovers: { status: 422, code: "VALIDATION_FAILED", message: "Agli avanzi non si propone un'alternativa." },
  cooked: { status: 409, code: "MEAL_COOKED", message: "Questo pasto è già cucinato: non si propone più un'alternativa." },
  past: { status: 409, code: "VOTE_CLOSED", message: "Il giorno è passato: non si propone più un'alternativa." },
  round_limit: { status: 409, code: "ROUND_LIMIT", message: `Questo pasto è già stato da decidere ${CALENDAR_LIMITS.voteRoundsPerMeal} volte: cambialo direttamente.` },
};

/** The meal under the calendar's lock, and who writes when. */
async function lockForOptions(c: Context<AppEnv>, tx: Tx, principalId: string, mealId: string): Promise<{ meal: MealRow; ctx: OptionContext }> {
  const now = nowOf(c);
  const { meal, calendar } = await lockMeal(tx, principalId, mealId);
  return { meal, ctx: { mealId, calendar, principalId, now, today: zonedDate(now) } };
}

/** An option of this meal; of another meal, or withdrawn and cleaned up, it doesn't exist. */
async function optionOf(tx: Tx, mealId: string, optionId: string) {
  const [option] = await tx.select().from(s.mealOptions).where(and(eq(s.mealOptions.id, optionId), eq(s.mealOptions.mealId, mealId)));
  if (!option) throw notFound();
  return option;
}

export const mealOptionRoutes = new Hono<AppEnv>()
  /** One more option. A recipe or text already there comes back as it is, 200 (§4.4). */
  .post("/meals/:id/options", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const body = await jsonBody(c, OptionCreate);
    const { db } = c.get("deps");
    await closeDueVotes(db, session.principalId, [id], nowOf(c));
    const result = await inTransaction(db, async (tx) => {
      const { meal, ctx } = await lockForOptions(c, tx, session.principalId, id);
      return withIdempotency<OptionResult>(c, session.principalId, `meals.options.create:${id}`, body, async () => {
        enforceLimit(c, LIMITS.mealOptions);
        assertWritable(meal.date, ctx.today);
        if (meal.kind !== "undecided") throw await voteClosed(tx, ctx, meal);
        await holdOptionRecipes(tx, [body.option]);
        const added = await addOption(tx, ctx, { date: meal.date, round: meal.voteRound }, await resolveOption(tx, ctx, body.option));
        return { status: added.created ? 201 : 200, body: { ...added, meal: withoutLastComment(await loadMeal(tx, session.principalId, id, ctx.now)) } };
      }, tx);
    });
    return c.json(result.body, result.status);
  })
  /** «Ritira» one's own; «Togli» someone else's, for who manages the house (§4.3). Twice changes nothing. */
  .delete("/meals/:id/options/:optionId", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const optionId = uuidParam(c, "optionId");
    const { db } = c.get("deps");
    await closeDueVotes(db, session.principalId, [id], nowOf(c));
    await inTransaction(db, async (tx) => {
      const { meal, ctx } = await lockForOptions(c, tx, session.principalId, id);
      const option = await optionOf(tx, id, optionId);
      const { houseId } = ctx.calendar;
      if (houseId && option.proposedByPrincipalId !== session.principalId) {
        assertManages(await houseAccess(tx, houseId, session.principalId), "Si ritirano solo le proprie opzioni: quelle degli altri le toglie chi gestisce la casa.");
      }
      if (option.status === "withdrawn") return;
      if (meal.kind !== "undecided" || option.round !== meal.voteRound) throw await voteClosed(tx, ctx, meal);
      if (!proposalsOpenOn(meal.date, ctx.today)) throw await voteClosed(tx, ctx, meal, "Il giorno è passato: le opzioni non cambiano più.");
      // Kept in the history when someone else than its proposer had voted for it (§4.3), fixed now: accounts deleted later don't change it.
      const [supported] = await tx
        .select({ id: s.houseMembers.id })
        .from(s.mealOptionVotes)
        .innerJoin(s.houseMembers, eq(s.houseMembers.id, s.mealOptionVotes.houseMemberId))
        .where(and(eq(s.mealOptionVotes.optionId, optionId), sql`${s.houseMembers.principalId} is distinct from ${option.proposedByPrincipalId}`))
        .limit(1);
      await tx.update(s.mealOptions).set({ status: "withdrawn", closedAt: ctx.now, withdrawnByPrincipalId: session.principalId, keepInHistory: supported !== undefined }).where(eq(s.mealOptions.id, optionId));
    });
    return c.body(null, 204);
  })
  /** «Annulla» of a withdrawal, by who made it: for 10 minutes, with the checks of a proposal (A.3). */
  .post("/meals/:id/options/:optionId/restore", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const optionId = uuidParam(c, "optionId");
    const { db } = c.get("deps");
    await closeDueVotes(db, session.principalId, [id], nowOf(c));
    const result = await inTransaction(db, async (tx) => {
      const { meal, ctx } = await lockForOptions(c, tx, session.principalId, id);
      return withIdempotency<OptionResult>(c, session.principalId, `meals.options.restore:${optionId}`, {}, async () => {
        const option = await optionOf(tx, id, optionId);
        const answer = async (r: { optionId: string; created: boolean }) => ({ status: 200 as const, body: { ...r, meal: withoutLastComment(await loadMeal(tx, session.principalId, id, ctx.now)) } });
        if (option.status === "open") return answer({ optionId, created: false });
        if (option.status !== "withdrawn" || meal.kind !== "undecided" || option.round !== meal.voteRound) throw await voteClosed(tx, ctx, meal);
        if (option.withdrawnByPrincipalId !== session.principalId) throw new AppError(403, "FORBIDDEN", "L'opzione la riporta chi l'ha ritirata.");
        if (ctx.now.getTime() - option.closedAt!.getTime() > CALENDAR_LIMITS.restoreMinutes * 60_000) {
          throw new AppError(410, "GONE", "È passato troppo tempo: proponila di nuovo.");
        }
        return answer(await reopenWithdrawn(tx, ctx, meal, option));
      }, tx);
    });
    return c.json(result.body, result.status);
  })
  /**
   * «Mi va», for oneself (§5.2): a value, so sending it twice changes nothing and the last one wins.
   * It never touches the meal's version. Only in a house: a personal meal answers 404 like one that
   * isn't there. Who said «Non ci sono» may vote too: it counts if they come back to the table.
   */
  .put("/meals/:id/options/:optionId/vote", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const optionId = uuidParam(c, "optionId");
    const body = await jsonBody(c, OptionVotePut);
    const { db } = c.get("deps");
    await closeDueVotes(db, session.principalId, [id], nowOf(c));
    const meal = await inTransaction(db, async (tx) => {
      const { meal, ctx } = await lockForOptions(c, tx, session.principalId, id);
      const member = ctx.calendar.houseId ? await myMember(tx, ctx.calendar.houseId, session.principalId) : null;
      if (!member) throw notFound();
      const option = await optionOf(tx, id, optionId);
      if (meal.kind !== "undecided") throw await voteClosed(tx, ctx, meal);
      if (!proposalsOpenOn(meal.date, ctx.today)) throw await voteClosed(tx, ctx, meal, "Il giorno è passato: non si vota più. Scegliete cosa avete mangiato.");
      if (option.status !== "open" || option.round !== meal.voteRound) throw await optionGone(tx, ctx, meal);
      await (body.approve ? addVote : removeVote)(tx, optionId, member.id);
      return loadMeal(tx, session.principalId, id, ctx.now);
    });
    return c.json(meal);
  })
  /** «Proponi un'alternativa» (§3.4): the meal goes back to be decided, with what it was as the first option. */
  .post("/meals/:id/alternatives", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const body = await jsonBody(c, AlternativeCreate);
    const { db } = c.get("deps");
    await closeDueVotes(db, session.principalId, [id], nowOf(c));
    const result = await inTransaction(db, async (tx) => {
      const { meal, ctx } = await lockForOptions(c, tx, session.principalId, id);
      return withIdempotency(c, session.principalId, `meals.alternatives.create:${id}`, body, async () => {
        enforceLimit(c, LIMITS.mealOptions);
        assertWritable(meal.date, ctx.today);
        const refused = alternativeRefusal({ kind: meal.kind, date: meal.date, round: meal.voteRound, cooked: meal.cookedAt !== null }, ctx.today);
        if (refused) {
          const r = ALTERNATIVE_REFUSED[refused];
          throw new AppError(r.status, r.code, r.message, { details: { meal: await loadMeal(tx, session.principalId, id, ctx.now) } });
        }
        if (meal.version !== body.expectedVersion) throw await mealConflict(tx, session.principalId, meal, ctx.now);
        const there = await holdOptionRecipes(tx, [body.option], meal.recipeId);
        // Its recipe deleted while this waited: what it was stays among the options, by its title.
        const was = { ...meal, recipeId: meal.recipeId && there.has(meal.recipeId) ? meal.recipeId : null };
        await openAlternative(tx, ctx, was, await resolveOption(tx, ctx, body.option), body.closeRule);
        if (ctx.calendar.houseId) await syncTableServings(tx, { mealIds: [id] });
        return { status: 201 as const, body: withoutLastComment(await loadMeal(tx, session.principalId, id, ctx.now)) };
      }, tx);
    });
    return c.json(result.body, result.status);
  })
  /**
   * «Scegli questa», by anyone in the house, also after the day (§5.5, §5.6). It names the round it
   * saw, not the meal's version: a note changed meanwhile stops nobody. The second of two people
   * reads who chose what; the same person pressing twice gets the meal as it is.
   */
  .post("/meals/:id/decision", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const body = await jsonBody(c, DecisionCreate);
    const { db } = c.get("deps");
    await closeDueVotes(db, session.principalId, [id], nowOf(c));
    const meal = await inTransaction(db, async (tx) => {
      const { meal, ctx } = await lockForOptions(c, tx, session.principalId, id);
      const option = await optionOf(tx, id, body.optionId);
      assertWritable(meal.date, ctx.today);
      if (meal.kind !== "undecided" || meal.voteRound !== body.expectedRound) {
        if (meal.kind !== "undecided" && meal.voteRound === body.expectedRound && meal.decidedByPrincipalId === session.principalId && option.status === "chosen" && option.round === meal.voteRound) {
          return loadMeal(tx, session.principalId, id, ctx.now);
        }
        throw await justDecided(tx, ctx, meal);
      }
      if (option.status !== "open" || option.round !== meal.voteRound) {
        throw await optionGone(tx, ctx, meal);
      }
      await decide(tx, ctx, meal, option, recipeServings);
      return loadMeal(tx, session.principalId, id, ctx.now);
    });
    return c.json(meal);
  })
  /**
   * «Gira la ruota» (§6), by anyone in the house, also after the day like «Scegli questa»: the server
   * draws once and the winner becomes the meal in the same transaction. Of two people spinning
   * together the second gets a 409 with the draw of the first, which their page then turns to. The
   * same request again, after an answer that got lost, gives its draw and the meal as they are now:
   * someone may have taken the decision back meanwhile.
   */
  .post("/meals/:id/wheel/draws", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const body = await jsonBody(c, MealWheelDrawCreate);
    const { db } = c.get("deps");
    await closeDueVotes(db, session.principalId, [id], nowOf(c));
    const result = await inTransaction(db, async (tx) => {
      const { meal, ctx } = await lockForOptions(c, tx, session.principalId, id);
      const answer = async (): Promise<MealWheelDrawResult> => {
        const now = withoutLastComment(await loadMeal(tx, session.principalId, id, ctx.now));
        return { draw: now.wheel!.last, meal: now };
      };
      let first = false;
      const said = await withIdempotency<MealWheelDrawResult>(c, session.principalId, `meals.wheel.draw:${id}`, body, async () => {
        first = true;
        assertWritable(meal.date, ctx.today);
        const last = (await lastDraws(tx, [id])).get(id);
        const draws = last?.seq ?? 0;
        const undecided = meal.kind === "undecided";
        if (last && meal.voteRound === body.expectedRound && draws !== body.expectedDraws && (undecided || !last.undone)) {
          const message = last.undone ? "La ruota è già stata girata e annullata: riguarda le opzioni e girala di nuovo." : "La ruota è appena stata girata: ecco il risultato.";
          throw new AppError(409, "VERSION_CONFLICT", message, { currentVersion: draws, retryable: false, details: await answer() });
        }
        if (!undecided || meal.voteRound !== body.expectedRound) throw await justDecided(tx, ctx, meal);
        if (draws >= CALENDAR_LIMITS.wheelDrawsPerMeal) throw wheelLimit();
        if (!(await spin(tx, ctx, meal, body.scope, draws))) {
          const message = body.scope === "tied" ? "Non ci sono più opzioni alla pari: riguarda le opzioni e gira di nuovo." : "Per la ruota servono almeno due opzioni.";
          throw new AppError(409, "VERSION_CONFLICT", message, { currentVersion: draws, retryable: false, details: { meal: await loadMeal(tx, session.principalId, id, ctx.now) } });
        }
        return { status: 201 as const, body: await answer() };
      }, tx);
      if (first) return said;
      const draw = (await allDraws(tx, id)).find((d) => d.id === said.body.draw.id) ?? said.body.draw;
      return { ...said, body: { ...(await answer()), draw } };
    });
    return c.json(result.body, result.status);
  })
  /**
   * «Annulla» of a decision, by anyone in the house, for 10 minutes and while the meal didn't
   * change (§3.3). `round` and `decidedVersion` say which decision: a late request about an old one
   * never undoes a newer one (A.9). Sent twice, the second finds the meal already open.
   */
  .delete("/meals/:id/decision", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const query = DecisionUndoQuery.safeParse({ round: c.req.query("round"), decidedVersion: c.req.query("decidedVersion") });
    const { db } = c.get("deps");
    await closeDueVotes(db, session.principalId, [id], nowOf(c));
    await inTransaction(db, async (tx) => {
      const { meal, ctx } = await lockForOptions(c, tx, session.principalId, id);
      if (!query.success) throw new AppError(422, "VALIDATION_FAILED", "Manca la scelta da annullare.");
      const seen = query.data;
      if (meal.kind === "undecided" && meal.voteRound === seen.round && meal.version > seen.decidedVersion && (await currentRound(tx, meal))?.undoneAt) return;
      assertWritable(meal.date, ctx.today);
      const refused = undoRefusal({ round: meal.voteRound, version: meal.version, decidedVersion: meal.decidedVersion, decidedAt: meal.decidedAt }, seen, ctx.now);
      if (refused === "expired") throw new AppError(410, "GONE", "È passato troppo tempo: proponi un'alternativa.");
      if (refused) {
        throw new AppError(409, "VERSION_CONFLICT", "Il pasto è cambiato dopo la scelta: proponi un'alternativa.", { currentVersion: meal.version, details: { meal: await loadMeal(tx, session.principalId, id, ctx.now) } });
      }
      await undoDecision(tx, ctx, meal);
      if (ctx.calendar.houseId) await syncTableServings(tx, { mealIds: [id] });
    });
    return c.body(null, 204);
  })
  /** «Opzioni scartate» (§7.1), read only when the page opens it. */
  .get("/meals/:id/options/history", async (c) => {
    const session = requireAccount(c);
    const id = uuidParam(c, "id");
    const { db } = c.get("deps");
    const [row] = await db
      .select({ meal: s.meals, houseId: s.calendars.houseId })
      .from(s.meals)
      .innerJoin(s.calendars, eq(s.calendars.id, s.meals.calendarId))
      .where(and(eq(s.meals.id, id), isNull(s.meals.deletedAt), calendarVisible(session.principalId)));
    if (!row) throw notFound();
    c.header("Cache-Control", "private, no-store");
    return c.json(await loadOptionHistory(db, session.principalId, row.meal, row.houseId));
  });
