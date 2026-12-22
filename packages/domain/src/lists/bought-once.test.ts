import type { ProposedItem, Quantity } from "@boh/contracts";
import { describe, expect, it } from "vitest";
import { type ExistingItem, type Need, planRecalculation, type RecalculationPlan } from "./diff.ts";

/**
 * The invariant of a list as the days go by (docs/algoritmi/spesa.md §8.1), on random stories of
 * one ingredient: meals added and taken away, days that pass, the row ticked, put in the pantry of
 * the list or in another one, meals cooked, the list recalculated. Beside the app a plain book
 * knows what the app can't: where every gram is and which one was eaten. After each recalculation:
 *
 * - what the list asks for is never less than what is really missing, unless it says «controlla»;
 * - it is the number of the invariant;
 * - when nobody ate anything the app could not see, it is exactly what is missing.
 */

/** Repeatable: the same seed, the same stories (mulberry32). */
function dice(seed: number) {
  let a = seed;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (n: number) => Math.floor(next() * n);
  return { int, chance: (p: number) => next() < p, pick: <T,>(xs: readonly T[]): T => xs[int(xs.length)]! };
}
type Dice = ReturnType<typeof dice>;

const g = (value: number): Quantity => ({ value: String(value), unit: "g" });
const grams = (q: Quantity | null): number => Number(q!.value);
const dayOf = (n: number) => `2027-01-${String(n).padStart(2, "0")}`;
const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);

interface Meal {
  day: number;
  grams: number;
  eaten: boolean;
}

/** The row as the database keeps it, with the purchases recorded for it. */
type Row = ExistingItem & { content: ProposedItem; entered: Array<{ here: boolean; quantity: Quantity | null }>; inPantry: boolean };

class Story {
  readonly log: string[] = [];
  today = 1;
  meals: Meal[] = [];
  row: Row | null = null;
  /** The book: the list's pantry; what was bought and put in another; what was bought and is on the table. */
  here: number;
  other = 0;
  loose = 0;
  readonly roll: Dice;
  readonly hasPantry: boolean;

  constructor(seed: number) {
    this.roll = dice(seed);
    this.hasPantry = this.roll.chance(0.6);
    this.here = this.hasPantry ? this.roll.pick([0, 0, 100, 300]) : 0;
    this.log.push(`dispensa ${this.hasPantry ? this.here : "nessuna"}`);
  }

  need = (from: number) => sum(this.meals.filter((m) => m.day >= from).map((m) => m.grams));

  /** The engine, for one ingredient. */
  engine(from: number): Omit<Need, "items"> & { items: ProposedItem[] } {
    const required = this.need(from);
    if (required <= this.here) return { items: [], covered: required > 0 ? ["pasta"] : [] };
    return {
      covered: [],
      items: [{ key: "pasta", requirementIds: ["pasta"], ingredientId: null, name: "pasta", department: "dispensa", required: g(required), missing: g(required - this.here), hasUnknownPart: false, product: null, uncertainty: null, recipes: [], countedFrom: dayOf(this.today) }],
    };
  }

  eat(meal: Meal) {
    meal.eaten = true;
    let left = meal.grams;
    const places = ["here", "other", "loose"] as const;
    const first = this.roll.int(3);
    for (let i = 0; i < 3; i++) {
      const place = places[(first + i) % 3]!;
      const taken = Math.min(left, this[place]);
      this[place] -= taken;
      left -= taken;
    }
  }

  addMeal() {
    const meal = { day: this.today + this.roll.int(5), grams: 100 * (1 + this.roll.int(4)), eaten: false };
    this.meals.push(meal);
    this.log.push(`pasto ${meal.grams} g il ${meal.day}`);
  }

  removeMeal() {
    const ahead = this.meals.filter((m) => m.day >= this.today && !m.eaten);
    if (!ahead.length) return;
    const gone = this.roll.pick(ahead);
    this.meals = this.meals.filter((m) => m !== gone);
    this.log.push(`tolto il pasto da ${gone.grams} g del ${gone.day}`);
  }

  cook() {
    const meal = this.meals.find((m) => m.day === this.today && !m.eaten);
    if (!meal) return;
    this.eat(meal);
    this.log.push(`cucinato oggi ${meal.grams} g`);
  }

  nextDay() {
    for (const m of this.meals) if (m.day === this.today && !m.eaten) this.eat(m);
    this.today++;
    this.log.push(`è il ${this.today}: dispensa ${this.here}, altra ${this.other}, sul tavolo ${this.loose}`);
  }

  tick() {
    if (!this.row || this.row.checked || this.row.entered.length) return;
    this.row.checked = true;
    this.loose += grams(this.row.content.missing);
    this.log.push(`comprati ${grams(this.row.content.missing)} g`);
  }

  /** «Aggiungi gli acquisti»: what is on the table and the top-up, sometimes less, sometimes «non so quanto». */
  store() {
    const { row } = this;
    if (!row || row.inPantry || row.state !== "needed") return;
    if (!row.checked && !row.entered.length) this.loose += grams(row.content.missing);
    if (row.topUp) this.loose += this.roll.chance(0.8) ? grams(row.topUp) : grams(row.topUp) / 2;
    if (this.loose === 0) return;
    const here = this.hasPantry && this.roll.chance(0.6);
    const quantity = !here && this.roll.chance(0.15) ? null : g(this.loose);
    row.entered.push({ here, quantity });
    row.inPantry = true;
    this[here ? "here" : "other"] += this.loose;
    this.log.push(`messi ${this.loose} g ${quantity ? "" : "(non so quanto) "}${here ? "nella dispensa della lista" : "in un'altra"}`);
    this.loose = 0;
  }

  recalculate(): RecalculationPlan {
    const now = this.engine(this.today);
    const from = Number(this.row?.content.countedFrom?.slice(-2) ?? this.today);
    const withPast = this.meals.some((m) => m.day >= from && m.day < this.today) ? new Map([[dayOf(from), this.engine(from)]]) : undefined;
    const existing = this.row ? [{ ...this.row, checked: this.row.checked || this.row.entered.length > 0 }] : [];
    const plan = planRecalculation(existing, now.items, { covered: now.covered, ...(withPast ? { withPast } : {}) });
    for (const op of plan.ops) {
      if (op.op === "add") this.row = { id: "pasta", origin: "recipe", content: op.item, checked: false, state: "needed", topUp: null, entered: [], inPantry: false };
      else if (op.op === "update") this.row = { ...this.row!, content: op.item, state: "needed", topUp: null };
      else if (op.op === "keep_checked") this.row = { ...this.row!, state: "needed", topUp: op.topUp, inPantry: !op.topUp && this.row!.entered.length > 0 };
      else if (op.op === "settle") this.row = { ...this.row!, state: "needed", topUp: null, inPantry: this.row!.entered.length > 0 };
      else if (op.op === "not_needed") this.row = { ...this.row!, state: "not_needed", topUp: null };
      else if (op.op === "remove") this.row = null;
    }
    return plan;
  }

  /** What the list says to buy, after a recalculation. */
  asks(plan: RecalculationPlan): number | "controlla" {
    if (plan.ops.some((o) => o.op === "to_check")) return "controlla";
    const { row } = this;
    if (!row) return 0;
    if (!row.checked && !row.entered.length) return grams(row.content.missing);
    return row.topUp ? grams(row.topUp) : 0;
  }
}

/** One story; how many recalculations were checked against the exact number. */
function run(seed: number): { exact: number; asked: number; checks: number } {
  const s = new Story(seed);
  const seen = { exact: 0, asked: 0, checks: 0 };
  for (let step = 0; step < 30; step++) {
    const action = s.roll.pick(["addMeal", "addMeal", "removeMeal", "nextDay", "nextDay", "tick", "tick", "store", "cook"] as const);
    s[action]();
    if (!s.roll.chance(0.6)) continue;
    const plan = s.recalculate();
    const asks = s.asks(plan);
    const { row } = s;
    s.log.push(`ricalcolo: chiede ${asks}`);
    const story = `seme ${seed}\n${s.log.join("\n")}`;

    const missing = Math.max(0, s.need(s.today) - s.here);
    const outside = row ? row.entered.filter((x) => !x.here) : [];
    const bought = !!row && (row.checked || row.entered.length > 0);
    if (asks === "controlla") {
      seen.checks++;
      expect(outside.some((x) => !x.quantity) || (outside.length > 0 && outside.length < row!.entered.length), story).toBe(true);
      continue;
    }
    seen.asked++;
    const truth = Math.max(0, sum(s.meals.filter((m) => m.day >= s.today && !m.eaten).map((m) => m.grams)) - s.here - s.other - s.loose);
    expect(asks, `troppo poco\n${story}`).toBeGreaterThanOrEqual(truth);

    // Where the purchase never went in the list's pantry, the meals gone by since it was counted ate it.
    const from = bought ? Number(row.content.countedFrom!.slice(-2)) : s.today;
    const never = !bought || (row.entered.length && !outside.length) ? null : row.entered.length ? sum(outside.map((x) => (x.quantity ? grams(x.quantity) : 0))) : grams(row.content.missing);
    if (!outside.some((x) => !x.quantity)) {
      const invariant = never === null ? missing : Math.min(missing, Math.max(0, s.need(from) - s.here - never));
      expect(asks, `non è l'invariante\n${story}`).toBe(invariant);
    }
    const cookedAhead = s.meals.some((m) => m.day === s.today && m.eaten);
    const past = s.need(from) - s.need(s.today);
    if (!cookedAhead && (never === null || past === never - s.other - s.loose)) {
      seen.exact++;
      expect(asks, `non è quello che manca\n${story}`).toBe(truth);
    }
  }
  return seen;
}

describe("what was bought is counted once, and never too little (spesa.md §8.1)", () => {
  it("holds on 600 random stories", () => {
    const all = Array.from({ length: 600 }, (_, i) => run(i + 1));
    const total = (k: keyof (typeof all)[number]) => sum(all.map((x) => x[k]));
    // The stories do reach the cases that matter.
    expect(total("asked")).toBeGreaterThan(5000);
    expect(total("exact")).toBeGreaterThan(3000);
    expect(total("checks")).toBeGreaterThan(50);
  }, 60_000);
});
