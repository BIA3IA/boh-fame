import { neverCooked, justCooked, surpriseWeight, type TasteProfile } from "./taste.ts";

/**
 * Groups: «non dispiace a nessuno» (docs/algoritmi/consigli.md §6, decision 1; appendix A.2).
 * When more than one person is at the table, the personal factors (taste and history) of each one
 * are combined: the least happy person counts, with a tenth of the mean for the ties. The table's
 * factors (feasts, season, meal) are the same for everybody and multiply the result.
 *
 * Who is at the table is the caller's choice: in a room, only who turned on «Usa i miei gusti per i
 * suggerimenti» and has an account (decision 6). Guests have no saved taste and never enter.
 */

/** The share of the mean on top of the minimum: enough to break ties, never to cover an unhappy one. */
export const GROUP_MEAN_SHARE = 0.1;

/**
 * minimum + GROUP_MEAN_SHARE × (mean − minimum); 1 for nobody (nothing known is neutral); the value
 * itself for one person.
 */
export function combinePersonal(values: readonly number[]): number {
  if (values.length === 0) return 1;
  const min = Math.min(...values);
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  return min + GROUP_MEAN_SHARE * (mean - min);
}

/**
 * Someone we know something about (§6, decision 14): at least one feedback or one favourite. Only
 * they enter the minimum and the mean: who has no data does not drag the others' taste to 1.
 */
export function hasTasteData(p: TasteProfile): boolean {
  return p.feedback.size > 0 || p.favorites.size > 0;
}

/** «Non rifarei» of anyone at the table: the veto, a hard filter (§4, filter 4). */
export function vetoed(table: readonly TasteProfile[], id: string): boolean {
  return table.some((p) => p.feedback.get(id) === "never");
}

/** Just cooked by anyone at the table: queued (§5.1, decision 3). */
export function justCookedByAnyone(table: readonly TasteProfile[], id: string): boolean {
  return table.some((p) => justCooked(p, id));
}

/** Never cooked by anyone at the table: «mai provata» for the group's untried quota (§7). */
export function neverCookedByAnyone(table: readonly TasteProfile[], id: string): boolean {
  return table.every((p) => neverCooked(p, id));
}

/**
 * The group's personal factor of a candidate: `combinePersonal` of each person's taste weight, among
 * the people with data. A vetoed candidate is 0: the gate never lets it through anyway.
 */
export function groupWeight(c: { id: string; category: string | null }, table: readonly TasteProfile[]): number {
  if (vetoed(table, c.id)) return 0;
  return combinePersonal(table.filter(hasTasteData).map((p) => surpriseWeight(c, p)));
}
