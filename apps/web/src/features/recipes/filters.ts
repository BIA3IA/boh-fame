import { Attribute, Category, Difficulty, Occasion } from "@boh/contracts";

/**
 * Catalog filters live in the URL: they are not private, survive refresh and
 * the back button (AC-02), and every preset writes into the same object (spec §13.1).
 */
export interface CatalogFilters {
  q: string;
  category: Category[];
  difficulty: Exclude<Difficulty, "unknown">[];
  occasion: Occasion[];
  attribute: Attribute[];
  maxTotalMinutes: number | null;
  mine: boolean;
}

export const EMPTY_FILTERS: CatalogFilters = {
  q: "",
  category: [],
  difficulty: [],
  occasion: [],
  attribute: [],
  maxTotalMinutes: null,
  mine: false,
};

export const TIME_OPTIONS = [15, 30, 45, 60, 120] as const;

const list = <T extends string>(params: URLSearchParams, key: string, allowed: readonly T[]): T[] => {
  const values = params.getAll(key).flatMap((v) => v.split(","));
  return [...new Set(values.filter((v): v is T => (allowed as readonly string[]).includes(v)))];
};

const sameSet = <T>(a: readonly T[], b: readonly T[]) => a.length === b.length && a.every((v) => b.includes(v));

/**
 * The ways you want it on the catalogue, the same cards as «Boh, scegli tu» where they make
 * sense here (Svuota frigo needs a pantry, so it stays there). Each one writes plain filters:
 * `on` says whether the filters are what it sets, `off` clears what it set.
 */
export const PRESETS = {
  "zero-sbatti": {
    label: "Zero sbatti",
    hint: "facile, max 30 min",
    // Combines with Veloce as on «Boh, scegli tu»: 30 minutes at most, 15 if Veloce is on too.
    apply: (f: CatalogFilters): CatalogFilters => ({ ...f, difficulty: ["very_easy", "easy"], maxTotalMinutes: Math.min(f.maxTotalMinutes ?? 30, 30) }),
    on: (f: CatalogFilters) => sameSet(f.difficulty, ["very_easy", "easy"]) && f.maxTotalMinutes !== null && f.maxTotalMinutes <= 30,
    off: (f: CatalogFilters): CatalogFilters => ({ ...f, difficulty: [], maxTotalMinutes: f.maxTotalMinutes === 30 ? null : f.maxTotalMinutes }),
  },
  veloce: {
    label: "Veloce",
    hint: "pronta in 15 minuti",
    apply: (f: CatalogFilters): CatalogFilters => ({ ...f, maxTotalMinutes: 15 }),
    on: (f: CatalogFilters) => f.maxTotalMinutes === 15,
    // With Zero sbatti still on, its 30 minutes come back.
    off: (f: CatalogFilters): CatalogFilters => ({ ...f, maxTotalMinutes: sameSet(f.difficulty, ["very_easy", "easy"]) ? 30 : null }),
  },
  chef: {
    label: "Oggi facciamo gli chef",
    hint: "media o difficile, con calma",
    apply: (f: CatalogFilters): CatalogFilters => ({ ...f, difficulty: ["medium", "hard"], maxTotalMinutes: null }),
    on: (f: CatalogFilters) => sameSet(f.difficulty, ["medium", "hard"]),
    off: (f: CatalogFilters): CatalogFilters => ({ ...f, difficulty: [] }),
  },
} as const;
export type PresetKey = keyof typeof PRESETS;

export function readFilters(params: URLSearchParams): CatalogFilters {
  const max = Number(params.get("tempo"));
  const filters: CatalogFilters = {
    q: (params.get("q") ?? "").slice(0, 100),
    category: list(params, "categoria", Category.options),
    difficulty: list(params, "difficolta", Difficulty.exclude(["unknown"]).options),
    occasion: list(params, "occasione", Occasion.options),
    attribute: list(params, "con", Attribute.options),
    maxTotalMinutes: Number.isInteger(max) && max > 0 ? max : null,
    mine: params.get("mie") === "1",
  };
  const preset = params.get("preset");
  return preset && Object.hasOwn(PRESETS, preset) ? PRESETS[preset as PresetKey].apply(filters) : filters;
}

/** Italian URL for the page. */
export function writeFilters(f: CatalogFilters): URLSearchParams {
  const p = new URLSearchParams();
  if (f.q) p.set("q", f.q);
  if (f.category.length) p.set("categoria", f.category.join(","));
  if (f.difficulty.length) p.set("difficolta", f.difficulty.join(","));
  if (f.occasion.length) p.set("occasione", f.occasion.join(","));
  if (f.attribute.length) p.set("con", f.attribute.join(","));
  if (f.maxTotalMinutes !== null) p.set("tempo", String(f.maxTotalMinutes));
  if (f.mine) p.set("mie", "1");
  return p;
}

/** API query string, stable for cache keys. */
export function apiSearch(f: CatalogFilters): string {
  const p = new URLSearchParams();
  if (f.q) p.set("q", f.q);
  if (f.category.length) p.set("category", f.category.join(","));
  if (f.difficulty.length) p.set("difficulty", f.difficulty.join(","));
  if (f.occasion.length) p.set("occasion", f.occasion.join(","));
  for (const a of f.attribute) p.append("attribute", a);
  if (f.maxTotalMinutes !== null) p.set("maxTotalMinutes", String(f.maxTotalMinutes));
  if (f.mine) p.set("mine", "true");
  return p.toString();
}

export function activeFilterCount(f: CatalogFilters): number {
  return f.category.length + f.difficulty.length + f.occasion.length + f.attribute.length + (f.maxTotalMinutes !== null ? 1 : 0) + (f.mine ? 1 : 0);
}

/**
 * What an empty catalogue says: only advice that fits what is set (no «aumenta il tempo» without
 * a time), and, with only «Solo le mie ricette», how to get one's first recipe.
 */
export function emptyCatalogText(f: CatalogFilters): { title: string; hint: string; firstRecipe: boolean } {
  const narrowing = activeFilterCount({ ...f, mine: false, maxTotalMinutes: null });
  const q = f.q.trim();
  if (f.mine && narrowing === 0 && f.maxTotalMinutes === null && !q) {
    return { title: "Non hai ancora ricette tue.", hint: "Scrivine una o importala da un link: le ritrovi qui.", firstRecipe: true };
  }
  const tips = [
    f.maxTotalMinutes !== null ? "aumentare il tempo" : null,
    narrowing > 0 ? "togliere qualche filtro" : null,
    q ? "cercare un'altra parola" : null,
    f.mine ? "guardare anche fuori dalle tue ricette" : null,
  ].filter((t): t is string => t !== null);
  if (tips.length === 0) return { title: "Qui non ci sono ancora ricette.", hint: "Importale da un link o scrivine una.", firstRecipe: true };
  const list = tips.length === 1 ? tips[0]! : `${tips.slice(0, -1).join(", ")} o ${tips.at(-1)}`;
  return { title: "Con questi filtri non abbiamo trovato ricette.", hint: `Puoi ${list}.`, firstRecipe: false };
}
