import { departmentOf } from "../lists/departments.ts";

/**
 * Hard constraints of a room (spec §9.7, §14.2): the union of what every
 * included member and every represented diner cannot eat. In R1 every room
 * constraint is rigid; "compatible" always means "according to the available
 * data", never a medical guarantee.
 */
export type Diet = "vegetariano" | "vegano";

export interface RoomConstraintSet {
  diet: Diet | null;
  /** Canonical ingredient ids that must not be in the dish. */
  excludedIngredientIds: string[];
}

export const NO_CONSTRAINTS: RoomConstraintSet = { diet: null, excludedIngredientIds: [] };

const DIET_RANK: Record<Diet, number> = { vegetariano: 1, vegano: 2 };

/** Union: the strictest diet and every exclusion, sorted (stable for comparison and snapshots). */
export function unionConstraints(sets: ReadonlyArray<RoomConstraintSet>): RoomConstraintSet {
  let diet: Diet | null = null;
  const excluded = new Set<string>();
  for (const c of sets) {
    if (c.diet && (!diet || DIET_RANK[c.diet] > DIET_RANK[diet])) diet = c.diet;
    for (const id of c.excludedIngredientIds) excluded.add(id);
  }
  return { diet, excludedIngredientIds: [...excluded].sort() };
}

export function sameConstraints(a: RoomConstraintSet, b: RoomConstraintSet): boolean {
  const x = unionConstraints([a]);
  const y = unionConstraints([b]);
  return x.diet === y.diet && x.excludedIngredientIds.join(",") === y.excludedIngredientIds.join(",");
}

export const isEmptyConstraints = (c: RoomConstraintSet) => c.diet === null && c.excludedIngredientIds.length === 0;

/** Editorial: animal products that are not vegetarian / not vegan (by canonical key). */
export function violatesDiet(ingredientKey: string | null, diet: Diet): boolean {
  if (!ingredientKey) return false;
  const dept = departmentOf(ingredientKey);
  if (dept === "carne_pesce") return true;
  if (diet === "vegano") {
    if (ingredientKey === "miele") return true;
    if (dept === "latticini_uova" && !ingredientKey.startsWith("lievito")) return true;
  }
  return false;
}

export interface CompatibilityLine {
  ingredientId: string | null;
  ingredientKey: string | null;
  name: string;
  optional: boolean;
  /** Lines in an alternative group can be swapped, so a hit there is only "to check". */
  alternativeGroup: string | null;
}

export interface CompatibilityRecipe {
  attributes: ReadonlyArray<string>;
  lines: ReadonlyArray<CompatibilityLine>;
}

export type CompatibilityStatus = "compatible" | "unverified" | "incompatible";

export interface Compatibility {
  status: CompatibilityStatus;
  /** Plain Italian reasons, without naming who asked for the constraint. */
  notes: string[];
}

/**
 * Compatibility of a recipe with the room's hard constraints (spec §9.7):
 * a required ingredient that violates them makes the recipe incompatible; an
 * optional or alternative one, an unrecognised ingredient or a diet that the
 * recipe does not declare leave it "to check", never "compatible".
 */
export function recipeCompatibility(recipe: CompatibilityRecipe, c: RoomConstraintSet): Compatibility {
  const excluded = new Set(c.excludedIngredientIds);
  const notes: string[] = [];
  let incompatible = false;
  let unverified = false;
  const hit = (line: CompatibilityLine) =>
    (line.ingredientId !== null && excluded.has(line.ingredientId)) || (c.diet !== null && violatesDiet(line.ingredientKey, c.diet));

  for (const line of recipe.lines) {
    if (!hit(line)) continue;
    if (line.optional || line.alternativeGroup) {
      unverified = true;
      notes.push(`Senza «${line.name}»: è facoltativo o ha un'alternativa.`);
    } else {
      incompatible = true;
      notes.push(`Contiene «${line.name}».`);
    }
  }
  if (!incompatible) {
    if (excluded.size > 0 || c.diet) {
      const unknown = recipe.lines.filter((l) => l.ingredientId === null);
      if (unknown.length > 0) {
        unverified = true;
        notes.push(unknown.length === 1 ? `Un ingrediente non è riconosciuto: «${unknown[0]!.name}».` : `${unknown.length} ingredienti non sono riconosciuti.`);
      }
    }
    if (c.diet === "vegano" && !recipe.attributes.includes("vegano")) {
      unverified = true;
      notes.push("La ricetta non dice di essere vegana.");
    } else if (c.diet === "vegetariano" && !recipe.attributes.includes("vegetariano") && !recipe.attributes.includes("vegano")) {
      unverified = true;
      notes.push("La ricetta non dice di essere vegetariana.");
    }
  }
  return { status: incompatible ? "incompatible" : unverified ? "unverified" : "compatible", notes };
}
