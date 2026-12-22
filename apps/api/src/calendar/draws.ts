import type { MealWheelDraw } from "@boh/contracts";
import { schema as s, type Database, type Tx } from "@boh/db";
import { and, asc, desc, eq, inArray, isNull, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { z } from "zod";
import { memberRef } from "./access.ts";

/**
 * The spins of the wheel for a meal (docs/algoritmi/calendario-proposte.md §6, A.1): the rows, read
 * and marked. Spinning is in wheel.ts. Rows only go with their meal, so `seq` of the last one is also
 * how many there have been.
 */

type Db = Database | Tx;

/** What a row keeps of its slices. No names: who proposed an option is read from the option (§11). */
export const DrawEntries = z.array(z.object({ optionId: z.string(), kind: z.enum(["recipe", "free"]), title: z.string(), recipeId: z.string().nullable() }));
export type DrawEntry = z.infer<typeof DrawEntries>[number];

/** Decided by the wheel, spun by someone or by the deadline. */
export const byWheel = (how: string | null): boolean => how === "wheel" || how === "deadline_wheel";

const drawer = alias(s.houseMembers, "drawer");

const selectDraws = (db: Db) =>
  db
    .select({ draw: s.mealWheelDraws, houseId: s.calendars.houseId, decidedHow: s.mealOptionRounds.decidedHow, drawerName: drawer.displayName, drawerState: drawer.state })
    .from(s.mealWheelDraws)
    .innerJoin(s.meals, eq(s.meals.id, s.mealWheelDraws.mealId))
    .innerJoin(s.calendars, eq(s.calendars.id, s.meals.calendarId))
    .leftJoin(s.mealOptionRounds, and(eq(s.mealOptionRounds.mealId, s.mealWheelDraws.mealId), eq(s.mealOptionRounds.round, s.mealWheelDraws.round)))
    .leftJoin(drawer, and(eq(drawer.houseId, s.calendars.houseId), eq(drawer.principalId, s.mealWheelDraws.drawnByPrincipalId)));
type DrawSelectRow = Awaited<ReturnType<typeof selectDraws>>[number];

/**
 * `lastOfRound`: a draw stands only when it is the last of a round the wheel decided. `undone_at` says
 * it too, but the version of before takes a decision back without knowing of it (A.9).
 */
const isUndone = (undoneAt: Date | null, lastOfRound: boolean, decidedHow: string | null) => undoneAt !== null || !lastOfRound || !byWheel(decidedHow);

function toDraw({ draw: d, houseId, decidedHow, drawerName, drawerState }: DrawSelectRow, lastOfRound: boolean): MealWheelDraw {
  return {
    id: d.id,
    seq: d.seq,
    round: d.round,
    scope: d.scope as MealWheelDraw["scope"],
    entries: DrawEntries.parse(d.entries).map(({ optionId, kind, title }) => ({ optionId, kind, title })),
    winnerIndex: d.winnerIndex,
    automatic: d.automatic,
    drawnBy: houseId && !d.automatic ? memberRef(d.drawnByPrincipalId, drawerName, drawerState) : null,
    undone: isUndone(d.undoneAt, lastOfRound, decidedHow),
    createdAt: d.createdAt.toISOString(),
  };
}

/** The last spin of each of these meals. Its `seq` counts them all. */
export async function lastDraws(db: Db, mealIds: readonly string[]): Promise<Map<string, MealWheelDraw>> {
  if (mealIds.length === 0) return new Map();
  const last = db.selectDistinctOn([s.mealWheelDraws.mealId], { id: s.mealWheelDraws.id }).from(s.mealWheelDraws).where(inArray(s.mealWheelDraws.mealId, [...mealIds])).orderBy(s.mealWheelDraws.mealId, desc(s.mealWheelDraws.seq));
  const rows = await selectDraws(db).where(inArray(s.mealWheelDraws.id, last));
  return new Map(rows.map((r) => [r.draw.mealId, toDraw(r, true)]));
}

/** Every spin of a meal, the first first. */
export async function allDraws(db: Db, mealId: string): Promise<MealWheelDraw[]> {
  const rows = await selectDraws(db).where(eq(s.mealWheelDraws.mealId, mealId)).orderBy(asc(s.mealWheelDraws.seq));
  return rows.map((r, i) => toDraw(r, rows[i + 1]?.draw.round !== r.draw.round));
}

export async function drawCount(db: Db, mealId: string): Promise<number> {
  return db.$count(s.mealWheelDraws, eq(s.mealWheelDraws.mealId, mealId));
}

/** «Annulla» of what the wheel decided: the spin stays, marked. */
export async function undoDraws(tx: Tx, meal: { id: string; voteRound: number }, now: Date): Promise<void> {
  await tx
    .update(s.mealWheelDraws)
    .set({ undoneAt: now })
    .where(and(eq(s.mealWheelDraws.mealId, meal.id), eq(s.mealWheelDraws.round, meal.voteRound), isNull(s.mealWheelDraws.undoneAt)));
}

/** The spins of the personal calendar, for «Scarica i tuoi dati» (§11): the titles of then. */
export async function exportDraws(db: Db, ownerPrincipalId: string) {
  const mine: SQL = eq(s.calendars.ownerPrincipalId, ownerPrincipalId);
  const rows = await db
    .select({ date: s.meals.date, slot: s.meals.slot, draw: s.mealWheelDraws, decidedHow: s.mealOptionRounds.decidedHow })
    .from(s.mealWheelDraws)
    .innerJoin(s.meals, eq(s.meals.id, s.mealWheelDraws.mealId))
    .innerJoin(s.calendars, eq(s.calendars.id, s.meals.calendarId))
    .leftJoin(s.mealOptionRounds, and(eq(s.mealOptionRounds.mealId, s.mealWheelDraws.mealId), eq(s.mealOptionRounds.round, s.mealWheelDraws.round)))
    .where(and(mine, isNull(s.meals.deletedAt)))
    .orderBy(asc(s.meals.date), asc(s.mealWheelDraws.mealId), asc(s.mealWheelDraws.seq));
  return rows.map(({ date, slot, draw, decidedHow }, i) => {
    const after = rows[i + 1]?.draw;
    const titles = DrawEntries.parse(draw.entries).map((e) => e.title);
    return { date, slot, round: draw.round, options: titles, winner: titles[draw.winnerIndex] ?? null, undone: isUndone(draw.undoneAt, after?.mealId !== draw.mealId || after.round !== draw.round, decidedHow), createdAt: draw.createdAt.toISOString() };
  });
}
