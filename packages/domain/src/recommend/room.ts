import type { Occasion } from "@boh/contracts";
import type { CompatibilityStatus } from "../rooms/constraints.ts";
import { seededDraw, untriedQuota, type SurpriseCandidate, type UntriedQuota } from "./draw.ts";
import { tableFactor, type MealCandidate } from "./factors.ts";
import { gate, readyOnly, splitQueued, type Readiness } from "./gate.ts";
import { groupWeight, justCookedByAnyone, neverCookedByAnyone, vetoed } from "./group.ts";
import type { TasteProfile } from "./taste.ts";

/**
 * The rooms' suggestions through the engine (docs/algoritmi/consigli.md §11 step 4, «le stanze
 * passano dal motore»; docs/decisions.md «Le stanze passano dal motore»). The host asks, the
 * engine proposes, the votes decide (§6): what the room shows and how it votes do not change, only
 * which recipes are proposed and in which order.
 *
 * 1. Hard filters (§4): only ready recipes; allergies, foods not eaten and diet of everybody at
 *    the table, the represented diners included (the room's union, `dietary`); the veto («non
 *    rifarei») of everybody in `table`. Incompatible ones are only counted; vetoed ones are not
 *    even counted, so the page never says that someone vetoed something.
 * 2. Groups (appendix A.3 step 2): the safe ones, then the safe ones just cooked by someone in
 *    `table` (queued), then the ones to check, the just cooked last among them.
 * 3. The weight (§6, A.2): «non dispiace a nessuno» over the people in `table` with data
 *    (`groupWeight`), times the table's factors of the day (`tableFactor`: feast, season, the
 *    main meal all day).
 * 4. The seeded weighted draw with variety by category and, when someone is in `table`, the
 *    untried quota: a third of the page never cooked by anyone in `table` (§7).
 *
 * `table` is who is at the table and turned on «Usa i miei gusti per i suggerimenti» with an
 * account (decision 6): the caller loads only them. Empty, the room is the same for every taste:
 * the time of year and the meal only. Every candidate is considered: no cut before the draw
 * (spec §13.6; appendix A.5).
 */
export const ROOM_SUGGESTIONS = 24;

export interface RoomCandidate extends SurpriseCandidate, Readiness, MealCandidate {
  occasions: readonly Occasion[];
  /** The season (months 1–12) of each required ingredient that has one. */
  produce: ReadonlyArray<{ months: readonly number[] }>;
  /** Against the room's union of constraints; null means nothing to check. */
  dietary: CompatibilityStatus | null;
}

export interface RoomPick<T> {
  candidate: T;
  weight: number;
  /** To check against the room's constraints: never a safe proposal, always after them. */
  toCheck: boolean;
}

export interface RoomPlan<T> {
  picks: Array<RoomPick<T>>;
  /** Ready candidates that someone at the table can't eat: hidden, and only counted. */
  incompatibleCount: number;
}

export function planRoomSuggestions<T extends RoomCandidate>(
  candidates: readonly T[],
  seed: string,
  options: { day: string; table: readonly TasteProfile[]; count?: number },
): RoomPlan<T> {
  const { day, table } = options;
  const count = options.count ?? ROOM_SUGGESTIONS;
  const ready = readyOnly(candidates);
  const incompatibleCount = ready.filter((c) => c.dietary === "incompatible").length;
  if (count <= 0) return { picks: [], incompatibleCount };

  const isQueued = (c: T) => justCookedByAnyone(table, c.id);
  const groups = gate(
    ready.filter((c) => !vetoed(table, c.id)),
    (c) => c.dietary,
    isQueued,
  );
  const toCheck = splitQueued(groups.toCheck, isQueued);
  const rank = new Map<string, number>();
  for (const [i, list] of [groups.propose, groups.queued, toCheck.fresh, toCheck.queued].entries()) for (const c of list) rank.set(c.id, i);
  const pool = [...groups.propose, ...groups.queued, ...groups.toCheck];
  const weight = new Map(pool.map((c) => [c.id, groupWeight(c, table) * tableFactor(c, day)]));
  const quota: UntriedQuota<T> | undefined = table.length > 0 ? { isUntried: (c) => neverCookedByAnyone(table, c.id), min: untriedQuota(count) } : undefined;
  const picked = seededDraw(
    pool,
    count,
    seed,
    (c) => weight.get(c.id)!,
    [],
    (c) => rank.get(c.id)!,
    quota,
  );
  return { picks: picked.map((c) => ({ candidate: c, weight: weight.get(c.id)!, toCheck: rank.get(c.id)! >= 2 })), incompatibleCount };
}
