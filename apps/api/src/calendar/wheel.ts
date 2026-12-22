import { CALENDAR_LIMITS, type OptionStanding, type WheelScope } from "@boh/contracts";
import { schema as s, type Tx } from "@boh/db";
import { pickWheelIndex, wheelSlices } from "@boh/domain";
import { AppError } from "../http/errors.ts";
import { cryptoRandom } from "../security/random.ts";
import { recipeServings } from "./access.ts";
import type { DrawEntry } from "./draws.ts";
import { decide, holdOpenRecipes, openOptions, recipeOrNull, type DecisionContext, type MealRow } from "./options.ts";
import { standings } from "./votes.ts";

/**
 * «Gira la ruota» for one meal (docs/algoritmi/calendario-proposte.md §6, step 4c): the server draws
 * once, with the system's random source, saves the slices and the winner, and decides the meal, all
 * in the caller's transaction with the calendar locked (A.4).
 */

export const wheelLimit = () => new AppError(409, "WHEEL_LIMIT", "Basta ruota per questo pasto: sceglietene una.", { details: { limit: CALENDAR_LIMITS.wheelDrawsPerMeal } });

/** The options that go on the wheel, in the order the page shows them; empty when fewer than two. */
async function slicesOf(tx: Tx, ctx: DecisionContext, meal: MealRow, scope: WheelScope) {
  // A recipe being deleted right now is not a slice: as if it had gone a moment before.
  await holdOpenRecipes(tx, meal.id);
  const open = await openOptions(tx, meal.id);
  const titles = new Map<string, string>();
  for (const o of open) {
    const title = o.kind === "free" ? o.title : (await recipeOrNull(tx, ctx, o.recipeId))?.title;
    if (title !== undefined) titles.set(o.id, title);
  }
  const { houseId } = ctx.calendar;
  const inOrder: readonly { id: string; selectable: boolean; standing: OptionStanding }[] = houseId ? (await standings(tx, houseId, meal)).ranked : open.map((o) => ({ id: o.id, selectable: titles.has(o.id), standing: "none" }));
  return wheelSlices(inOrder, scope).map(({ id }) => ({ option: open.find((o) => o.id === id)!, title: titles.get(id)! }));
}

/**
 * Spins and decides. `drawsSoFar`: the spins of this meal, already checked against the limit. False
 * when there are not two options to turn on; nothing is written then.
 */
export async function spin(tx: Tx, ctx: DecisionContext, meal: MealRow, scope: WheelScope, drawsSoFar: number): Promise<boolean> {
  const slices = await slicesOf(tx, ctx, meal, scope);
  if (slices.length === 0) return false;
  const winnerIndex = pickWheelIndex(slices.length, cryptoRandom);
  await decide(tx, ctx, meal, slices[winnerIndex]!.option, recipeServings, { slices: slices.length });
  await tx.insert(s.mealWheelDraws).values({
    mealId: meal.id,
    round: meal.voteRound,
    seq: drawsSoFar + 1,
    scope,
    entries: slices.map(({ option, title }): DrawEntry => ({ optionId: option.id, kind: option.kind, title, recipeId: option.recipeId })),
    winnerIndex,
    automatic: ctx.principalId === null,
    drawnByPrincipalId: ctx.principalId,
    createdAt: ctx.now,
  });
  return true;
}
