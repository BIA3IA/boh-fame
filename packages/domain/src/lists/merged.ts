import type { Dimension, PantryGap, ProposedItem, Quantity } from "@boh/contracts";
import { convertBase, type EngineConversion } from "../cost/engine.ts";
import { D, toDecimalString } from "../decimal.ts";
import { fromBase, toBase } from "../quantity.ts";
import type { ExistingItem, NeedToCheck } from "./diff.ts";

/**
 * The rows of a list in the words of today's catalogue (docs/algoritmi/alimenti.md §3.6;
 * docs/algoritmi/spesa.md §8.1). A row keeps the ids of the engine's needs as they were, and a need
 * is `ing:<the food and the children it accepts>:<dimension>`: when two foods are merged, or parted
 * again, the same need has another id. Read as they were, its row would look like one nobody needs
 * and the food would be bought twice.
 *
 * The engine asks for a food in its own dimension (`resolveLine`), so millilitres of the food that
 * went are grams of the one that stayed: the amounts of the row follow, through the same
 * conversions. Without one nobody can tell whether it is enough: the amounts stay as they are, and
 * `stillToBuy` says «controlla».
 *
 * A food only its owner sees is a line nobody recognises for the others of the house
 * (`line:<recipe line>`). Merged into one of the catalogue, that line reads as it for everybody.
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
  /** Those of the foods above, as the engine has them. */
  conversions: EngineConversion[];
  /** Recipe line → the food it reads as, only where everybody may know it: one of the public catalogue. */
  lineFood: ReadonlyMap<string, string>;
}

export const NO_MERGES: FoodsNow = { into: new Map(), parentOf: new Map(), nameOf: new Map(), conversions: [], lineFood: new Map() };

interface Need {
  foods: string[];
  dimension: Dimension;
}

/** Null for a line nobody recognised: it is only itself. */
function parse(requirementId: string): Need | null {
  const m = /^ing:(.+):([^:]+)$/.exec(requirementId);
  return m ? { foods: m[1]!.split("+"), dimension: m[2] as Dimension } : null;
}

/** Every food an id names. */
export const foodsOfRequirement = (requirementId: string): string[] => parse(requirementId)?.foods ?? [];

/** The recipe line of a need nobody recognised; null for a need of a food. */
export const lineOfRequirement = (requirementId: string): string | null => (requirementId.startsWith("line:") ? requirementId.slice(5) : null);

/** The food a need is about: the parent of the others it accepts. Null when that can't be told. */
function rootOf(foods: readonly string[], { into, parentOf }: Pick<FoodsNow, "into" | "parentOf">): string | null {
  const ids = [...new Set(foods.map((id) => into.get(id) ?? id))];
  const roots = ids.filter((id) => !ids.includes(parentOf.get(id) ?? ""));
  return roots.length === 1 ? roots[0]! : null;
}

/**
 * The foods a row was bought for, each once, as the catalogue reads them now («tuorlo, uovo»: one
 * box of eggs for two needs). Only those its needs are about, never a child they would accept too.
 * A need that doesn't tell gives none.
 */
export function foodsBoughtFor(requirementIds: readonly string[], foods: Pick<FoodsNow, "into" | "parentOf">): string[] {
  return [...new Set(requirementIds.flatMap((id) => rootOf(foodsOfRequirement(id), foods) ?? []))];
}

/**
 * What a product bought for a row really is, need by need: what stood in for a food the shop didn't
 * have, or the whole it comes out of (eggs for yolks), otherwise the food of the need. Null when it is
 * just the food of a row that has one.
 */
export function foodsReallyBought(item: Pick<ProposedItem, "requirementIds" | "product">, foods: Pick<FoodsNow, "into" | "parentOf">): string[] | null {
  const others = [...(item.product?.substitutes ?? []), ...(item.product?.boughtAs ?? [])];
  if (others.length === 0) return item.requirementIds.length > 1 ? foodsBoughtFor(item.requirementIds, foods) : null;
  return [
    ...new Set(
      item.requirementIds.flatMap((id) => {
        const other = others.find((x) => (x.requirementId ?? id) === id);
        return other ? [foods.into.get(other.ingredientId) ?? other.ingredientId] : foodsBoughtFor([id], foods);
      }),
    ),
  ];
}

type NeedOf = Pick<ProposedItem, "requirementIds"> & { ingredientId?: string | null };

/**
 * `now`: the needs just computed, to give the rows the same ids. A need nobody has now gets the ids
 * its foods read as.
 */
export function readRows(existing: readonly ExistingItem[], now: readonly NeedOf[], foods: FoodsNow): ExistingItem[] {
  const readsAs = (id: string) => foods.into.get(id) ?? id;
  /** The food a need is about, the one its row says when it says one. */
  const about = (need: Need, said: string | null | undefined): string | null => {
    const ids = [...new Set(need.foods.map(readsAs))];
    if (said && ids.includes(readsAs(said))) return readsAs(said);
    return rootOf(need.foods, foods);
  };
  const single = (i: NeedOf) => (i.requirementIds.length === 1 ? i.ingredientId : null);
  /** Food → its needs, by dimension, in the order they were computed. */
  const current = new Map<string, Map<Dimension, string>>();
  const known = new Set<string>();
  /** Id of a need of now → the food it is about, to convert with. */
  const foodOf = new Map<string, string>();
  for (const i of now) for (const id of i.requirementIds) {
    known.add(id);
    const need = parse(id);
    const food = need && about(need, single(i));
    if (!food) continue;
    foodOf.set(id, food);
    current.set(food, (current.get(food) ?? new Map<Dimension, string>()).set(need.dimension, id));
  }
  const canConvert = (food: string, from: Dimension, to: Dimension) => convertBase(new D(1), from, to, [food], foods.conversions) !== null;
  /** The need of `food` for an amount in `from`, null when it had none. `merged`: it is that need even when nothing converts into it. */
  const needOf = (food: string, from: Dimension | null, merged: boolean): string | undefined => {
    const needs = current.get(food);
    if (!needs) return undefined;
    return (from && (needs.get(from) ?? [...needs].find(([to]) => canConvert(food, from, to))?.[1])) ?? (merged ? [...needs.values()][0] : undefined);
  };
  /** What the line of a row reads as now; null while who computed the needs doesn't recognise it either. */
  const recognised = (c: ProposedItem): string | null => {
    const line = c.requirementIds.length === 1 && !known.has(c.requirementIds[0]!) ? lineOfRequirement(c.requirementIds[0]!) : null;
    return (line && foods.lineFood.get(line)) ?? null;
  };
  const idNow = (id: string, said?: string | null): string => {
    const need = known.has(id) ? null : parse(id);
    if (!need) return id;
    const food = about(need, said);
    return (food && needOf(food, need.dimension, need.foods.some((f) => foods.into.get(f) === food))) ?? `ing:${[...new Set(need.foods.map(readsAs))].sort().join("+")}:${need.dimension}`;
  };
  /** An amount as the need `id` counts it; as it is when nothing converts it. */
  const inNeed = (q: Quantity | null, id: string): Quantity | null => {
    const food = foodOf.get(id);
    if (!q || !food) return q;
    const { dimension, value } = toBase(q);
    const to = parse(id)!.dimension;
    const converted = dimension === to ? null : convertBase(value, dimension, to, [food], foods.conversions);
    return converted ? fromBase({ dimension: to, value: converted }) : q;
  };

  return existing.map((e): ExistingItem => {
    if (e.origin !== "recipe" || !e.content) return e;
    const c = e.content;
    const said = single(c);
    const line = recognised(c);
    const amount = c.required ?? c.missing;
    // With no need of that food now it keeps its id: its name is enough to find it in the pantry.
    const to = new Map(c.requirementIds.map((id) => [id, line ? (needOf(line, amount && toBase(amount).dimension, true) ?? id) : idNow(id, said)]));
    const read = (id: string) => to.get(id) ?? idNow(id);
    const requirementIds = [...new Set(to.values())].sort();
    const checkedFor = e.checkedFor ? readCheck(e.checkedFor, requirementIds, read, inNeed) : e.checkedFor;
    if (!line && c.requirementIds.every((id) => to.get(id) === id)) return checkedFor === e.checkedFor ? e : { ...e, checkedFor, stored: e };
    // The words of the row follow, or what the pantry covers now would not be found in it.
    const names = new Map(c.requirementIds.flatMap(foodsOfRequirement).flatMap((id) => {
      // One that is no more has no name but the one the row says.
      const [before, after] = [foods.nameOf.get(id) ?? (id === said ? c.name : undefined), foods.nameOf.get(readsAs(id))];
      return before && after && before !== after ? [[before, after] as const] : [];
    }));
    const dimensionOf = (id: string) => parse(id)?.dimension;
    const turned = c.requirementIds.some((id) => dimensionOf(id) !== dimensionOf(to.get(id)!));
    // Of one product bought for two needs nobody knows how much was for each.
    const amountNow = (q: Quantity | null) => (!turned ? q : c.requirementIds.length === 1 ? inNeed(q, requirementIds[0]!) : null);
    const content: ProposedItem = {
      ...c,
      required: amountNow(c.required),
      missing: amountNow(c.missing),
      key: requirementIds.join("|"),
      requirementIds,
      ingredientId: line ?? (c.ingredientId && readsAs(c.ingredientId)),
      name: (line && foods.nameOf.get(line)) ?? [...new Set(c.name.split(", ").map((n) => names.get(n) ?? n))].join(", "),
      ...(c.gaps ? { gaps: readGaps(c.gaps, read, inNeed) } : {}),
    };
    const merged = line ? true : said ? foods.into.has(said) : c.requirementIds.some((id) => foodsOfRequirement(id).some((f) => foods.into.has(f)));
    const entered = turned && e.entered ? { entered: e.entered.map((x) => ({ ...x, quantity: amountNow(x.quantity) })) } : {};
    return { ...e, content, checkedFor, ...entered, stored: e, merged };
  });
}

/**
 * An answer given while the row stood for two foods (`of`) is about both: once they are parted
 * nobody has said anything about this one alone.
 */
function readCheck(c: NeedToCheck, own: readonly string[], read: (id: string) => string, inNeed: InNeed): NeedToCheck | null {
  const of = c.of && [...new Set(c.of.map(read))];
  if (of && (of.length !== own.length || !of.every((id) => own.includes(id)))) return null;
  const gaps = c.gaps && readGaps(c.gaps, read, inNeed);
  const required = own.length === 1 ? inNeed(c.required, own[0]!) : c.required;
  if (required === c.required && gaps && c.gaps!.every((g, n) => g === gaps[n]) && !of) return c;
  return { ...c, required, ...(gaps ? { gaps } : {}), ...(of ? { of } : {}) };
}

type InNeed = (q: Quantity | null, requirementId: string) => Quantity | null;

const HOLDS = ["nothing", "known", "unknown"] as const satisfies ReadonlyArray<PantryGap["holds"]>;

/** Two needs that are one now: what neither reached, together. The most the pantry held, so less is noticed. */
export function readGaps(gaps: readonly PantryGap[], read: (id: string) => string = (id) => id, inNeed: InNeed = (q) => q): PantryGap[] {
  const out = new Map<string, PantryGap>();
  for (const g of gaps) {
    const requirementId = read(g.requirementId);
    const same = out.get(requirementId);
    const one = requirementId === g.requirementId ? g : { ...g, requirementId, uncovered: inNeed(g.uncovered, requirementId) };
    out.set(requirementId, same ? { requirementId, uncovered: together([same.uncovered, one.uncovered]), holds: HOLDS[Math.max(HOLDS.indexOf(same.holds), HOLDS.indexOf(g.holds))]! } : one);
  }
  return [...out.values()];
}

/** The amounts there are, in one; null when there is none, or they are of two kinds. */
export function together(quantities: ReadonlyArray<Quantity | null>): Quantity | null {
  const some = quantities.filter((q): q is Quantity => q !== null);
  if (some.length === 0 || some.some((q) => q.unit !== some[0]!.unit)) return null;
  return { value: toDecimalString(some.reduce((sum, q) => sum.plus(q.value), new D(0))), unit: some[0]!.unit };
}

type Part = Pick<ProposedItem, "requirementIds" | "required" | "missing" | "hasUnknownPart" | "unmeasured" | "gaps">;

/**
 * Several needs one row was bought for, as one. A part with no amount at all («q.b.») adds none, it
 * only says so; a part whose missing amount nobody knows makes the whole unknown, never smaller.
 */
export function asOne(parts: readonly Part[]): Part {
  const counted = parts.filter((i) => i.required || i.missing);
  return {
    requirementIds: [...new Set(parts.flatMap((i) => i.requirementIds))].sort(),
    required: together(counted.map((i) => i.required ?? i.missing)),
    missing: counted.every((i) => i.missing) ? together(counted.map((i) => i.missing)) : null,
    hasUnknownPart: parts.some((i) => i.hasUnknownPart),
    // Said in words, amounts don't add up across needs: together they are «q.b.» again.
    unmeasured: parts.length === 1 ? parts[0]!.unmeasured : undefined,
    gaps: readGaps(parts.flatMap((i) => i.gaps ?? [])),
  };
}
