import type { BudgetStatus, Difficulty, SearchMode, SearchReason } from "@boh/contracts";
import { extraLimitStatus } from "../cost/engine.ts";
import { minutesInWords } from "../duration.ts";
import { formatEuro } from "../money.ts";

/** What the ranking knows about one compatible recipe (spec §13.3 steps 4–7). */
export interface RankCandidate {
  id: string;
  title: string;
  totalMinutes: number | null;
  difficulty: Difficulty;
  /** Main category for variety; null when none. */
  category: string | null;
  groups: number;
  availableGroups: number;
  extras: { extraMin: number; extraMax: number };
  toConfirm: number;
  /** Cost on the budget basis (or missing purchase): only a complete, determined total. */
  comparableCents: number | null;
  /** Complete but indicative (variable weight), shown as "circa". */
  approxCents: number | null;
  budget: { status: BudgetStatus; reason: string | null } | null;
  cookedRecently: boolean;
  /** Servings used for the evaluation; null when the yield is not in people. */
  servings: number | null;
  peopleRequested: number | null;
}

export interface RankOptions {
  mode: SearchMode;
  maxExtras: number | null;
  /** A budget was evaluated (store present). */
  budget: { strict: boolean } | null;
  pantry: boolean;
  avoidRecent: boolean;
}

export type Verdict = { kind: "strict" } | { kind: "indicative"; why: string[] } | { kind: "excluded" };

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * Strict when every requested limit is proven, indicative when it is only
 * possible, excluded when it is surely violated (spec §13.2, §12.7). Nothing
 * is relaxed to fill the page (spec §13.3).
 */
export function classify(c: RankCandidate, o: RankOptions): Verdict {
  const why: string[] = [];
  if (o.maxExtras !== null) {
    const st = extraLimitStatus(c.extras, o.maxExtras);
    if (st === "exceeded") return { kind: "excluded" };
    if (st === "uncertain")
      why.push(`Ingredienti da comprare: da ${c.extras.extraMin} a ${c.extras.extraMax}, dipende da quanto ne hai. Il limite è ${o.maxExtras}.`);
  }
  if (o.budget && c.budget) {
    if (c.budget.status === "over") return { kind: "excluded" };
    if (c.budget.status === "unknown" && o.budget.strict) why.push(c.budget.reason ?? "Non possiamo ancora dire se rientra nel budget.");
  }
  return why.length ? { kind: "indicative", why } : { kind: "strict" };
}

const DIFFICULTY_RANK: Record<Difficulty, number> = { very_easy: 0, easy: 1, medium: 2, hard: 3, unknown: 4 };
const BUDGET_RANK: Record<BudgetStatus, number> = { within: 0, unknown: 1, over: 2 };

/** Unknown sorts after every known value: an unknown price is never 0 € (spec §13.4). */
const nullsLast = (a: number | null, b: number | null) => (a === null ? (b === null ? 0 : 1) : b === null ? -1 : a - b);

type Key = (c: RankCandidate) => number | null;

const KEYS: Record<SearchMode, Key[]> = {
  pantry: [(c) => c.extras.extraMax, (c) => c.extras.extraMin, (c) => c.toConfirm, (c) => c.comparableCents, (c) => c.totalMinutes],
  budget: [(c) => (c.budget ? BUDGET_RANK[c.budget.status] : null), (c) => c.comparableCents, (c) => c.extras.extraMax, (c) => c.totalMinutes],
  quick: [(c) => c.totalMinutes, (c) => DIFFICULTY_RANK[c.difficulty], (c) => c.extras.extraMax, (c) => c.comparableCents],
  catalog: [],
};

/** Explainable lexicographic order (spec §13.4), then title and a stable id. */
export function rankCandidates<T extends RankCandidate>(candidates: readonly T[], o: Pick<RankOptions, "mode" | "avoidRecent">): T[] {
  const keys = KEYS[o.mode];
  return [...candidates].sort((a, b) => {
    if (o.avoidRecent && a.cookedRecently !== b.cookedRecently) return a.cookedRecently ? 1 : -1;
    for (const k of keys) {
      const d = nullsLast(k(a), k(b));
      if (d !== 0) return d;
    }
    return a.title.localeCompare(b.title, "it") || a.id.localeCompare(b.id);
  });
}

/** Reasons generated from the same data the order uses (spec §5.2, §13.4). */
export function reasonsFor(c: RankCandidate, o: RankOptions): SearchReason[] {
  const out: SearchReason[] = [];
  if (o.pantry && c.groups > 0) {
    if (c.availableGroups === c.groups) out.push({ kind: "pantry", text: "Hai già tutto in dispensa", tone: "good" });
    else if (c.availableGroups > 0) out.push({ kind: "pantry", text: `Hai già ${plural(c.availableGroups, "ingrediente", "ingredienti")} su ${c.groups}`, tone: "good" });
  }
  if (c.extras.extraMax === 0) {
    if (!o.pantry || c.availableGroups !== c.groups) out.push({ kind: "extras", text: "Niente da comprare", tone: "good" });
  } else if (c.extras.extraMin === c.extras.extraMax) {
    out.push({ kind: "extras", text: `${plural(c.extras.extraMax, "ingrediente", "ingredienti")} da comprare`, tone: "neutral" });
  } else {
    out.push({ kind: "extras", text: `Da comprare: da ${c.extras.extraMin} a ${c.extras.extraMax} ingredienti`, tone: "neutral" });
  }
  if (c.toConfirm > 0) out.push({ kind: "to_confirm", text: `${plural(c.toConfirm, "quantità", "quantità")} da confermare`, tone: "warning" });
  if (c.totalMinutes !== null) out.push({ kind: "time", text: `${minutesInWords(c.totalMinutes)} in tutto`, tone: c.totalMinutes <= 30 ? "good" : "neutral" });
  if (o.mode === "quick" && (c.difficulty === "very_easy" || c.difficulty === "easy"))
    out.push({ kind: "difficulty", text: c.difficulty === "very_easy" ? "Facilissima" : "Facile", tone: "good" });
  if (c.budget?.status === "within") out.push({ kind: "budget", text: "Rientra nel budget stimato", tone: "good" });
  if (c.comparableCents !== null) out.push({ kind: "cost", text: c.comparableCents === 0 ? "Non devi spendere niente" : `Da spendere ${formatEuro(c.comparableCents)}`, tone: "neutral" });
  else if (c.approxCents !== null) out.push({ kind: "cost", text: `Da spendere circa ${formatEuro(c.approxCents)}`, tone: "neutral" });
  if (c.peopleRequested !== null && c.servings === null) out.push({ kind: "yield", text: "La ricetta non dice un numero preciso di persone: dosi come scritte", tone: "warning" });
  if (c.cookedRecently) out.push({ kind: "recent", text: "Cucinata di recente", tone: "neutral" });
  return out;
}
