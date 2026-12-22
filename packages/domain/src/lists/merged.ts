import type { PantryGap, ProposedItem, Quantity } from "@boh/contracts";
import { D, toDecimalString } from "../decimal.ts";
import type { ExistingItem, NeedToCheck } from "./diff.ts";

/**
 * The rows of a list in the words of today's catalogue (docs/algoritmi/alimenti.md §3.6;
 * docs/algoritmi/spesa.md §8.1). A row keeps the ids of the engine's needs as they were, and a need
 * is `ing:<the food and the children it accepts>:<dimension>`: when two foods are merged, or parted
 * again, the same need has another id. Read as they were, its row would look like one nobody needs
 * and the food would be bought twice.
 *
 * Pure, and nothing here is written: a bought row keeps what it says, so undoing the merge finds it.
 */

/** The catalogue as it is now, for the foods the rows and the needs name. */
export interface FoodsNow {
  /** Merged food → the one it reads as. */
  into: ReadonlyMap<string, string>;
  /** Food → its parent in the family. */
  parentOf: ReadonlyMap<string, string | null>;
  nameOf: ReadonlyMap<string, string>;
}

export const NO_MERGES: FoodsNow = { into: new Map(), parentOf: new Map(), nameOf: new Map() };

interface Need {
  foods: string[];
  dimension: string;
}

/** Null for a line nobody recognised: it is only itself. */
function parse(requirementId: string): Need | null {
  const m = /^ing:(.+):([^:]+)$/.exec(requirementId);
  return m ? { foods: m[1]!.split("+"), dimension: m[2]! } : null;
}

/** Every food an id names. */
export const foodsOfRequirement = (requirementId: string): string[] => parse(requirementId)?.foods ?? [];

type NeedOf = Pick<ProposedItem, "requirementIds"> & { ingredientId?: string | null };

/**
 * `now`: the needs just computed, to give the rows the same ids. A need nobody has now gets the ids
 * its foods read as.
 */
export function readRows(existing: readonly ExistingItem[], now: readonly NeedOf[], foods: FoodsNow): ExistingItem[] {
  const readsAs = (id: string) => foods.into.get(id) ?? id;
  /** The food a need is about: the parent of the others. Null when that can't be told. */
  const about = (need: Need, said: string | null | undefined): string | null => {
    const ids = [...new Set(need.foods.map(readsAs))];
    if (said && ids.includes(readsAs(said))) return readsAs(said);
    const roots = ids.filter((id) => !ids.includes(foods.parentOf.get(id) ?? ""));
    return roots.length === 1 ? roots[0]! : null;
  };
  const single = (i: NeedOf) => (i.requirementIds.length === 1 ? i.ingredientId : null);
  const current = new Map<string, string>();
  const known = new Set<string>();
  for (const i of now) for (const id of i.requirementIds) {
    known.add(id);
    const need = parse(id);
    const food = need && about(need, single(i));
    if (food) current.set(`${food}:${need.dimension}`, id);
  }
  const idNow = (id: string, said?: string | null): string => {
    const need = known.has(id) ? null : parse(id);
    if (!need) return id;
    const food = about(need, said);
    return (food && current.get(`${food}:${need.dimension}`)) ?? `ing:${[...new Set(need.foods.map(readsAs))].sort().join("+")}:${need.dimension}`;
  };

  return existing.map((e): ExistingItem => {
    if (e.origin !== "recipe" || !e.content) return e;
    const c = e.content;
    const said = single(c);
    const to = new Map(c.requirementIds.map((id) => [id, idNow(id, said)]));
    const read = (id: string) => to.get(id) ?? idNow(id);
    const requirementIds = [...new Set(to.values())].sort();
    const checkedFor = e.checkedFor ? readCheck(e.checkedFor, requirementIds, read) : e.checkedFor;
    if (c.requirementIds.every((id) => to.get(id) === id)) return checkedFor === e.checkedFor ? e : { ...e, checkedFor, stored: e };
    // The words of the row follow, or what the pantry covers now would not be found in it.
    const names = new Map(c.requirementIds.flatMap(foodsOfRequirement).flatMap((id) => {
      const [before, after] = [foods.nameOf.get(id), foods.nameOf.get(readsAs(id))];
      return before && after && before !== after ? [[before, after] as const] : [];
    }));
    const content: ProposedItem = {
      ...c,
      key: requirementIds.join("|"),
      requirementIds,
      ingredientId: c.ingredientId && readsAs(c.ingredientId),
      name: [...new Set(c.name.split(", ").map((n) => names.get(n) ?? n))].join(", "),
      ...(c.gaps ? { gaps: readGaps(c.gaps, read) } : {}),
    };
    const merged = said ? foods.into.has(said) : c.requirementIds.some((id) => foodsOfRequirement(id).some((f) => foods.into.has(f)));
    return { ...e, content, checkedFor, stored: e, merged };
  });
}

/**
 * An answer given while the row stood for two foods (`of`) is about both: once they are parted
 * nobody has said anything about this one alone.
 */
function readCheck(c: NeedToCheck, own: readonly string[], read: (id: string) => string): NeedToCheck | null {
  const of = c.of && [...new Set(c.of.map(read))];
  if (of && (of.length !== own.length || !of.every((id) => own.includes(id)))) return null;
  const gaps = c.gaps && readGaps(c.gaps, read);
  if (gaps && c.gaps!.every((g, n) => g === gaps[n]) && !of) return c;
  return { ...c, ...(gaps ? { gaps } : {}), ...(of ? { of } : {}) };
}

const HOLDS = ["nothing", "known", "unknown"] as const satisfies ReadonlyArray<PantryGap["holds"]>;

/** Two needs that are one now: what neither reached, together. The most the pantry held, so less is noticed. */
export function readGaps(gaps: readonly PantryGap[], read: (id: string) => string = (id) => id): PantryGap[] {
  const out = new Map<string, PantryGap>();
  for (const g of gaps) {
    const requirementId = read(g.requirementId);
    const same = out.get(requirementId);
    const one = requirementId === g.requirementId ? g : { ...g, requirementId };
    out.set(requirementId, same ? { requirementId, uncovered: together([same.uncovered, g.uncovered]), holds: HOLDS[Math.max(HOLDS.indexOf(same.holds), HOLDS.indexOf(g.holds))]! } : one);
  }
  return [...out.values()];
}

/** The amounts there are, in one; null when there is none, or they are of two kinds. */
export function together(quantities: ReadonlyArray<Quantity | null>): Quantity | null {
  const some = quantities.filter((q): q is Quantity => q !== null);
  if (some.length === 0 || some.some((q) => q.unit !== some[0]!.unit)) return null;
  return { value: toDecimalString(some.reduce((sum, q) => sum.plus(q.value), new D(0))), unit: some[0]!.unit };
}
