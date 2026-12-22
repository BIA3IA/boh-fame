import { CALENDAR_LIMITS, type WheelScope } from "@boh/contracts";
import { schema as s, type Tx } from "@boh/db";
import { pickWheelIndex, wheelSlices } from "@boh/domain";
import { AppError } from "../http/errors.ts";
import { cryptoRandom } from "../security/random.ts";
import { recipeServings } from "./access.ts";
import { DrawEntries } from "./draws.ts";
import { decide, holdOpenRecipes, openOptions, recipeOrNull, type DecisionContext, type MealRow } from "./options.ts";
import { standings, type Standings } from "./votes.ts";

/**
 * «Gira la ruota» for one meal (docs/algoritmi/calendario-proposte.md §6, step 4c): the server draws
 * once, with the system's random source, saves the slices and the winner, and decides the meal, all
 * in the caller's transaction with the calendar locked (A.4).
 */

export const wheelLimit = () => new AppError(409, "WHEEL_LIMIT", "Basta ruota per questo pasto: sceglietene una.", { details: { limit: CALENDAR_LIMITS.wheelDrawsPerMeal } });

/** In one's own calendar nobody votes: the options as they are, with the titles of the ones that can be chosen. */
async function ownOptions(tx: Tx, ctx: DecisionContext, open: Awaited<ReturnType<typeof openOptions>>): Promise<Pick<Standings, "ranked" | "titles">> {
  const titles = new Map<string, string>();
  for (const o of open) {
    const title = o.kind === "free" ? o.title : (await recipeOrNull(tx, ctx, o.recipeId))?.title;
    if (title !== undefined) titles.set(o.id, title);
  }
  return { titles, ranked: open.map((o) => ({ id: o.id, votes: 0, selectable: titles.has(o.id), standing: "none" })) };
}

/**
 * The options that go on the wheel, in the order the page shows them; empty when fewer than two.
 * What goes on it and its title come from the same reading, so a slice always has one.
 */
async function slicesOf(tx: Tx, ctx: DecisionContext, meal: MealRow, scope: WheelScope, seen: Standings | null) {
  // A recipe being deleted right now is not a slice: as if it had gone a moment before.
  await holdOpenRecipes(tx, meal.id);
  const open = await openOptions(tx, meal.id);
  const { houseId } = ctx.calendar;
  const { ranked, titles } = seen ?? (houseId ? await standings(tx, houseId, meal) : await ownOptions(tx, ctx, open));
  return wheelSlices(ranked, scope).map(({ id }) => ({ option: open.find((o) => o.id === id)!, title: titles.get(id) }));
}

/**
 * Spins and decides. `drawsSoFar`: the spins of this meal, already checked against the limit. `seen`:
 * the vote already read in this transaction, for who decided to spin because of it. False when there
 * are not two options to turn on; nothing is written then.
 */
export async function spin(tx: Tx, ctx: DecisionContext, meal: MealRow, scope: WheelScope, drawsSoFar: number, seen: Standings | null = null): Promise<boolean> {
  const slices = await slicesOf(tx, ctx, meal, scope, seen);
  if (slices.length === 0) return false;
  // Checked as they will be read: a row that can't be would close the whole week, for good.
  const entries = DrawEntries.parse(slices.map(({ option, title }) => ({ optionId: option.id, kind: option.kind, title, recipeId: option.recipeId })));
  const winnerIndex = pickWheelIndex(slices.length, cryptoRandom);
  await decide(tx, ctx, meal, slices[winnerIndex]!.option, recipeServings, { slices: slices.length });
  await tx.insert(s.mealWheelDraws).values({
    mealId: meal.id,
    round: meal.voteRound,
    seq: drawsSoFar + 1,
    scope,
    entries,
    winnerIndex,
    automatic: ctx.principalId === null,
    drawnByPrincipalId: ctx.principalId,
    createdAt: ctx.now,
  });
  return true;
}
