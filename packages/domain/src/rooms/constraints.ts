import { ALLERGEN_LABELS, type Allergen } from "@boh/contracts";
import { allergensInName, nameMentions } from "../dietary/allergens.ts";
import { mapDepartmentOf } from "../lists/departments.ts";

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
  /**
   * Allergens that must not be in the dish. Optional only because rounds frozen
   * before allergens existed don't have it: missing means none.
   */
  allergens?: Allergen[];
}

export const NO_CONSTRAINTS: RoomConstraintSet = { diet: null, excludedIngredientIds: [], allergens: [] };

const allergensOf = (c: RoomConstraintSet): Allergen[] => c.allergens ?? [];

const DIET_RANK: Record<Diet, number> = { vegetariano: 1, vegano: 2 };

/** Union: the strictest diet and every exclusion, sorted (stable for comparison and snapshots). */
export function unionConstraints(sets: ReadonlyArray<RoomConstraintSet>): RoomConstraintSet {
  let diet: Diet | null = null;
  const excluded = new Set<string>();
  const allergens = new Set<Allergen>();
  for (const c of sets) {
    if (c.diet && (!diet || DIET_RANK[c.diet] > DIET_RANK[diet])) diet = c.diet;
    for (const id of c.excludedIngredientIds) excluded.add(id);
    for (const a of allergensOf(c)) allergens.add(a);
  }
  return { diet, excludedIngredientIds: [...excluded].sort(), allergens: [...allergens].sort() };
}

export function sameConstraints(a: RoomConstraintSet, b: RoomConstraintSet): boolean {
  const x = unionConstraints([a]);
  const y = unionConstraints([b]);
  return x.diet === y.diet && x.excludedIngredientIds.join(",") === y.excludedIngredientIds.join(",") && allergensOf(x).join(",") === allergensOf(y).join(",");
}

export const isEmptyConstraints = (c: RoomConstraintSet) => c.diet === null && c.excludedIngredientIds.length === 0 && allergensOf(c).length === 0;

const NOT_VEGETARIAN: readonly Allergen[] = ["pesce", "crostacei", "molluschi"];
/**
 * Not vegetarian, though neither shelved with meat nor fish by allergen: meat stock and animal
 * gelatine (alimenti.md §7.6). Editorial, like the map, until the reviewed fields replace both
 * (docs/decisions.md, «Catalogo, passo 7»). Strutto and lardo are in the map, with meat.
 */
const NOT_VEGETARIAN_KEYS: ReadonlySet<string> = new Set(["brodo-carne", "brodo-pollo", "gelatina-fogli", "tortellini"]);
const NOT_VEGAN: readonly Allergen[] = [...NOT_VEGETARIAN, "uova", "latte"];

/**
 * Editorial: animal products that are not vegetarian / not vegan, by canonical
 * key and, when known, by the ingredient's allergens (fish is never vegetarian,
 * eggs and dairy never vegan, wherever the shop shelves them).
 */
export function violatesDiet(ingredientKey: string | null, diet: Diet, allergens: ReadonlyArray<Allergen> = []): boolean {
  if (allergens.some((a) => (diet === "vegano" ? NOT_VEGAN : NOT_VEGETARIAN).includes(a))) return true;
  if (!ingredientKey) return false;
  // The frozen map, not the database department: where a shop shelves something must not decide a
  // diet (alimenti.md §7.6). It goes when the reviewed vegetarian and vegan fields replace it.
  const dept = mapDepartmentOf(ingredientKey);
  if (dept === "carne_pesce" || NOT_VEGETARIAN_KEYS.has(ingredientKey)) return true;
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
  /**
   * Allergens of the catalogue ingredient. `null` or missing: not reviewed, so
   * unknown. Lines with no catalogue ingredient are read by their words.
   */
  allergens?: ReadonlyArray<Allergen> | null;
  /** "May contain" (olio di semi: maybe peanut): never a proof of safety. */
  mayContain?: ReadonlyArray<Allergen>;
  /**
   * The line as the recipe writes it, when it says more than the catalogue
   * ingredient ("olio di arachidi" for olio di semi). Its words add allergens.
   */
  text?: string;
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
  /** What was found, for a «Contiene: …» badge: allergen labels and avoided ingredients, no duplicates. */
  contains: string[];
  /** The lines the catalogue doesn't recognise, by name, no duplicates: nobody can say what is in them. */
  unrecognised: string[];
}

export interface CompatibilityOptions {
  /**
   * Names of the excluded ingredients, to recognise them in lines with no
   * catalogue ingredient ("coriandolo fresco"). Without them such a line is
   * only "to check".
   */
  excludedNames?: ReadonlyArray<{ id: string; name: string }>;
}

/**
 * Compatibility of a recipe with hard constraints (spec §9.7): a required
 * ingredient that violates them makes the recipe incompatible; an optional or
 * alternative one, a "may contain", an unrecognised ingredient or a diet that
 * the recipe does not declare leave it "to check", never "compatible".
 */
export function recipeCompatibility(recipe: CompatibilityRecipe, c: RoomConstraintSet, options: CompatibilityOptions = {}): Compatibility {
  const excluded = new Set(c.excludedIngredientIds);
  const banned = new Set(allergensOf(c));
  const excludedNames = (options.excludedNames ?? []).filter((n) => excluded.has(n.id));
  const notes: string[] = [];
  const contains: string[] = [];
  const found = (what: string) => {
    if (!contains.includes(what)) contains.push(what);
  };
  let incompatible = false;
  let unverified = false;
  const unrecognised: string[] = [];
  let unreviewed: string | null = null;

  for (const line of recipe.lines) {
    const resolved = line.ingredientId !== null;
    const named = allergensInName(line.text ? `${line.name} ${line.text}` : line.name);
    // Allergens this line surely has, its traces («può contenere»), and what an unrecognised
    // line only declares absent («pasta senza glutine»): the last is the only doubt left.
    let sure: Allergen[];
    let traces: Allergen[] = [];
    const maybe = new Set<Allergen>();
    if (resolved) {
      // The words of the line only add allergens, never remove one: «olio di arachidi» matched
      // to the generic «olio di semi» is peanut oil, «burro di arachidi» matched to «burro» has
      // peanuts too, and «senza glutine» or «senza lattosio» never clear what the catalogue
      // ingredient has. Their false friends («zucchero semolato») are exceptions in allergens.ts.
      sure = [...new Set([...(line.allergens ?? []), ...named.contains])];
      // Traces exclude like a certain allergen (docs/decisions.md, «Allergie e cibi che non mangi»).
      traces = [...new Set([...(line.mayContain ?? []), ...named.mayContain])].filter((a) => banned.has(a) && !sure.includes(a));
    } else {
      sure = named.contains;
      // Words of traces («olio di semi»: arachidi) count as traces (alimenti.md §7.1).
      traces = named.mayContain.filter((a) => banned.has(a) && !sure.includes(a));
      for (const a of named.declaredFree) maybe.add(a);
    }

    const hits: string[] = [];
    if (resolved && excluded.has(line.ingredientId!)) hits.push(line.name);
    if (!resolved) for (const n of excludedNames) if (nameMentions(line.name, n.name)) hits.push(n.name);
    for (const a of sure) if (banned.has(a)) hits.push(ALLERGEN_LABELS[a]);
    const dietHit = c.diet !== null && violatesDiet(line.ingredientKey, c.diet, sure);

    if (hits.length > 0 || traces.length > 0 || dietHit) {
      if (line.optional || line.alternativeGroup) {
        unverified = true;
        // The allergen is named here too: a nut allergy must read «frutta a guscio», not guess it from the food.
        const why = [...new Set([...hits.filter((h) => h !== line.name), ...traces.map((a) => ALLERGEN_LABELS[a])])];
        notes.push(`Senza «${line.name}»${why.length ? ` (${why.join(", ")})` : ""}: è facoltativo o ha un'alternativa.`);
      } else {
        incompatible = true;
        for (const h of hits) found(h);
        for (const a of traces) found(ALLERGEN_LABELS[a]);
        const what = hits.filter((h) => h !== line.name);
        if (hits.length > 0 || dietHit) notes.push(what.length ? `Contiene «${line.name}» (${what.join(", ")}).` : `Contiene «${line.name}».`);
        if (traces.length > 0) notes.push(`«${line.name}» può contenere ${traces.map((a) => ALLERGEN_LABELS[a]).join(", ")}.`);
      }
      continue;
    }
    const doubtful = [...maybe].filter((a) => banned.has(a));
    if (doubtful.length > 0) {
      unverified = true;
      notes.push(`«${line.name}» dice di essere senza ${doubtful.map((a) => ALLERGEN_LABELS[a]).join(", ")}: controlla l'etichetta.`);
      continue;
    }
    if (!resolved) {
      if (!unrecognised.includes(line.name)) unrecognised.push(line.name);
    } else if (banned.size > 0 && (line.allergens === null || line.allergens === undefined)) {
      unreviewed ??= line.name;
    }
  }

  const active = excluded.size > 0 || banned.size > 0 || c.diet !== null;
  if (!incompatible) {
    if (active && recipe.lines.length === 0) {
      unverified = true;
      notes.push("La ricetta non ha ingredienti da controllare.");
    }
    if (active && unrecognised.length > 0) unverified = true;
    if (unreviewed !== null) {
      unverified = true;
      notes.push(`Non sappiamo ancora gli allergeni di «${unreviewed}».`);
    }
    if (c.diet === "vegano" && !recipe.attributes.includes("vegano")) {
      unverified = true;
      notes.push("La ricetta non dice di essere vegana.");
    } else if (c.diet === "vegetariano" && !recipe.attributes.includes("vegetariano") && !recipe.attributes.includes("vegano")) {
      unverified = true;
      notes.push("La ricetta non dice di essere vegetariana.");
    }
  }
  return { status: incompatible ? "incompatible" : unverified ? "unverified" : "compatible", notes, contains, unrecognised: active ? unrecognised : [] };
}

/** Everything as sentences, for a room: there the names are not shown apart, so a long list is cut. */
export function compatibilityNotes(c: Compatibility): string[] {
  const names = c.unrecognised.map((n) => `«${n}»`);
  if (names.length === 0 || c.status === "incompatible") return c.notes;
  if (names.length === 1) return [`Non riconosciamo un ingrediente: ${names[0]}.`, ...c.notes];
  const shown = names.length > 4 ? `${names.slice(0, 3).join(", ")} e altri ${names.length - 3}` : names.join(", ");
  return [`Non riconosciamo ${names.length} ingredienti: ${shown}.`, ...c.notes];
}
