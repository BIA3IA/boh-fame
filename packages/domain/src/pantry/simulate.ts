import { dateOf } from "./estimate.ts";
import { useSoonSignal } from "./expiry.ts";
import { type LevelOptions, normalCdf, shoppingRhythm, StapleLevel } from "./level.ts";

/**
 * Made-up houses that shop and cook for a year (docs/algoritmi/frigo.md §9, A.8), to see whether
 * the estimates of level.ts warn in time without too many false alarms. Synthetic data only;
 * the same seed always gives the same house, and every strategy gets the same one.
 */

export const DAYS = 365;
/** Demand goes on after the year, to know when what is left on the last days would have ended. */
const HORIZON = DAYS + 800;
/** Grams in a package: whole numbers, so nothing is lost on the way. */
const PACK = 1000;

const MARKS_FINISHED = 0.6;
const ANSWERS = 0.7;
const SAYS_BEFORE = 0.3;
/** Shares of the use that «Ho cucinato» records. */
const RECIPE_SHARES = [0, 0.5, 0.9];

export const SCENARIOS = {
  regular: "Casa regolare",
  irregular: "Casa irregolare",
  vacation: "Vacanza",
  guests: "Ospiti",
  newItem: "Una cosa nuova",
  packageChange: "Confezioni che cambiano",
  noRecipes: "Nessuna ricetta segnata",
  allRecipes: "Ricette segnate (90%)",
  threePeople: "Casa di tre persone",
  fresh: "Cibi freschi con scadenza",
} as const;
export type Scenario = keyof typeof SCENARIOS;

export const STRATEGIES = {
  finishedOnly: "Solo «Finito»",
  intervals: "Intervalli tra acquisti",
  ours: "Il nostro",
  oursNoQuestions: "Il nostro, senza domande",
} as const;
export type Strategy = keyof typeof STRATEGIES;

/** A small seeded generator: the same seed, the same numbers. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Item {
  start: number;
  /** Average use per day, in grams. */
  rate: number;
  recipeShare: number;
  /** Package size by day: it may change once. */
  pack: (day: number) => number;
  demand: number[];
  /** Which days' use is a recorded recipe. */
  cooked: boolean[];
  /** Days it keeps; null: nothing to worry about. */
  shelfLife: number | null;
}

interface House {
  items: Item[];
  people: number;
  trips: Set<number>;
  tripDays: number[];
  away: Set<number>;
  /** Fresh food: what is eaten is chosen every day, so its demand is not known before. */
  portions: Array<Array<{ grams: number; pick: number; cooked: number }>>;
}

const between = (random: () => number, min: number, max: number) => min + (max - min) * random();
const whole = (random: () => number, min: number, max: number) => Math.floor(between(random, min, max + 1));
const notZero = (random: () => number) => 1 - random();

export function makeHouse(scenario: Scenario, seed: number): House {
  const random = mulberry32(seed * 7919 + 17);
  const daily =
    scenario === "irregular"
      ? // Chi-square with one degree: many days of little, a few of a lot.
        () => -2 * Math.log(notZero(random)) * Math.cos(2 * Math.PI * random()) ** 2
      : () => -(Math.log(notZero(random)) + Math.log(notZero(random))) / 2;

  const away = new Set<number>();
  const guests = new Set<number>();
  const spells = (into: Set<number>, length: number) => {
    // One in each half of the year.
    for (const from of [20, 200]) {
      const first = whole(random, from, from + 130);
      for (let d = first; d < first + length; d++) into.add(d);
    }
  };
  if (scenario === "vacation") spells(away, 10);
  if (scenario === "guests") spells(guests, 7);

  const count = whole(random, 8, 15);
  const items = Array.from({ length: count }, (_, i): Item => {
    const fresh = scenario === "fresh" && i % 2 === 0;
    const rate = PACK / (fresh ? between(random, 4, 12) : between(random, 4, 40));
    const recipeShare = scenario === "noRecipes" ? 0 : scenario === "allRecipes" ? 0.9 : RECIPE_SHARES[whole(random, 0, 2)]!;
    const change = scenario === "packageChange" ? { day: whole(random, 120, 240), size: Math.round(PACK * between(random, 1.5, 2)) } : null;
    return {
      start: scenario === "newItem" && i < 3 ? 90 : 0,
      rate,
      recipeShare,
      pack: (day) => (change && day >= change.day ? change.size : PACK),
      demand: Array.from({ length: HORIZON }, (_, d) => Math.round(rate * daily() * (away.has(d) ? 0 : guests.has(d) ? 2 : 1))),
      cooked: Array.from({ length: HORIZON }, () => random() < recipeShare),
      shelfLife: fresh ? whole(random, 4, 14) : null,
    };
  });

  const tripDays: number[] = [];
  for (let d = 0; d < DAYS; d += whole(random, 5, 9)) {
    while (away.has(d)) d++;
    tripDays.push(d);
  }
  const freshRate = items.reduce((sum, i) => sum + (i.shelfLife === null ? 0 : i.rate), 0);
  const portions = Array.from({ length: DAYS }, () =>
    freshRate === 0 ? [] : Array.from({ length: 3 }, () => ({ grams: Math.round((freshRate / 3) * daily()), pick: random(), cooked: random() })),
  );
  return { items, people: scenario === "threePeople" ? 3 : 1, trips: new Set(tripDays), tripDays, away, portions };
}

/** Sums, so houses add up. */
export interface Totals {
  itemYears: number;
  stockouts: number;
  unwarned: number;
  /** Bought because the app said so and nobody had marked it finished: [recipes at 90%, the others]. */
  suggested: [number, number];
  falseAlarms: [number, number];
  stockDays: number;
  stock: number;
  /** Packages in the second and in the last quarter, item by day. */
  secondQuarter: number;
  lastQuarter: number;
  dateErrors: number;
  dates: number;
  window: Record<"high" | "medium", { inside: number; all: number }>;
  questions: number;
  useful: number;
  peopleWeeks: number;
  /** Cycles until the first medium confidence. */
  startCycles: number;
  started: number;
  neverStarted: number;
  /** Lots with a date: finished before it, and thrown away. */
  usedInTime: number;
  expired: number;
}

const emptyTotals = (): Totals => ({
  itemYears: 0,
  stockouts: 0,
  unwarned: 0,
  suggested: [0, 0],
  falseAlarms: [0, 0],
  stockDays: 0,
  stock: 0,
  secondQuarter: 0,
  lastQuarter: 0,
  dateErrors: 0,
  dates: 0,
  window: { high: { inside: 0, all: 0 }, medium: { inside: 0, all: 0 } },
  questions: 0,
  useful: 0,
  peopleWeeks: 0,
  startCycles: 0,
  started: 0,
  neverStarted: 0,
  usedInTime: 0,
  expired: 0,
});

/** One purchase at home: what is really left, and what the pantry thinks. */
interface Lot {
  real: number;
  recorded: number;
  expires: number | null;
}

/** The usual «average between purchases» (§5.3): how much of what is bought goes every day. */
interface Averages {
  n: number;
  rate: number;
  variance: number;
}
const AVERAGES = { weight: 0.3, restockAt: 0.35, dayNoise: 0.7 };

function average(a: Averages, rate: number): Averages {
  if (a.n === 0) return { n: 1, rate, variance: (rate / 2) ** 2 };
  const d = rate - a.rate;
  const w = AVERAGES.weight;
  return { n: a.n + 1, rate: a.rate + w * d, variance: (1 - w) * (a.variance + w * d * d) };
}

/** Chances that what was bought some days ago ends within `days`. */
function averageEnds({ rate, variance }: Averages, grams: number, since: number, days: number): number {
  const span = since + days;
  return normalCdf((rate * span - grams) / Math.sqrt(variance * span * span + AVERAGES.dayNoise ** 2 * rate ** 2 * Math.max(span, 1)));
}

interface Kept {
  item: Item;
  lots: Lot[];
  level: StapleLevel;
  averages: Averages;
  listed: boolean;
  purchases: number;
  started: boolean;
  middle: { day: number; cycle: number } | null;
  askedOn: number;
  lastBought: { day: number; grams: number } | null;
  /** The last of it was thrown away, and nobody has looked for it since. */
  wentBad: boolean;
}

const total = (lots: readonly Lot[], what: "real" | "recorded") => lots.reduce((sum, l) => sum + l[what], 0);

function take(lots: Lot[], what: "real" | "recorded", grams: number): number {
  let left = grams;
  for (const l of lots) {
    const taken = Math.min(l[what], left);
    l[what] -= taken;
    left -= taken;
  }
  return grams - left;
}

export interface SimulationOptions {
  /** «Da usare presto» in the suggestions of what to cook. */
  useSoon?: boolean;
  /** Other values of what the estimates may choose. */
  level?: Partial<LevelOptions>;
  /** Also the same houses without any question, in `simulateScenario`: it takes twice as long. */
  withoutQuestions?: boolean;
}

export function simulateHouse(house: House, seed: number, strategy: Strategy, options: SimulationOptions = {}): Totals {
  const useSoon = options.useSoon ?? true;
  const random = mulberry32(seed * 104729 + 3);
  const estimates = strategy === "ours" || strategy === "oursNoQuestions";
  const totals = emptyTotals();
  totals.itemYears = house.items.reduce((sum, i) => sum + (DAYS - i.start) / DAYS, 0);
  const kept = house.items.map(
    (item): Kept => ({ item, lots: [], level: new StapleLevel(options.level), averages: { n: 0, rate: 0, variance: 0 }, listed: false, purchases: 0, started: false, middle: null, askedOn: -99, lastBought: null, wentBad: false }),
  );
  const people = Array.from({ length: house.people }, () => ({ ignored: 0, pausedUntil: 0 }));
  const shopped: number[] = [];

  /** Days until `level` is used up, starting from the use of `day`. */
  const daysLeft = (item: Item, level: number, day: number) => {
    let left = level;
    let d = day;
    while (d < HORIZON) {
      left -= item.demand[d]!;
      if (left <= 0) break;
      d++;
    }
    return d - day;
  };

  /** Whether what is there lasts to the next trip with a 30% margin, eating each lot by its date. */
  const enoughUntil = ({ item, lots }: Kept, day: number, trip: number) => {
    const need = (until: number) => item.rate * 1.3 * (until - day);
    let usable = 0;
    // Older lots expire first: the shelf life of an item does not change.
    for (const l of lots) usable = Math.max(usable, l.expires === null ? usable + l.real : Math.min(usable + l.real, need(l.expires + 1)));
    return usable >= need(trip);
  };

  for (let day = 0; day < DAYS; day++) {
    // What went bad is thrown away, and not always marked.
    for (const k of kept) {
      for (const lot of k.lots) {
        if (lot.expires === null || lot.expires >= day || lot.real === 0) continue;
        totals.expired++;
        lot.real = 0;
        k.wentBad = total(k.lots, "real") === 0;
        if (random() < MARKS_FINISHED) {
          const grams = lot.recorded;
          lot.recorded = 0;
          if (estimates) k.level.discarded(day, grams, total(k.lots, "recorded") === 0);
        }
      }
    }

    // The card of §7.2 is there before going to the shop: after, the next trip is already another one.
    // On the day of the trip it is the question asked while making the list.
    if (strategy === "ours" && !house.away.has(day)) {
      for (const person of people) {
        if (day < person.pausedUntil) continue;
        let best: { k: Kept; score: number } | null = null;
        for (const k of kept) {
          if (k.purchases === 0 || day - k.askedOn < 3) continue;
          if (total(k.lots, "recorded") === 0) continue;
          const score = k.level.question(day, shopped, house.trips.has(day));
          if (score > (best?.score ?? 0)) best = { k, score };
        }
        if (!best) continue;
        const { k } = best;
        k.askedOn = day;
        totals.questions++;
        if (random() >= ANSWERS) {
          person.ignored++;
          if (person.ignored >= 3) {
            person.ignored = 0;
            // Seven whole days without a question.
            person.pausedUntil = day + 8;
          }
          continue;
        }
        person.ignored = 0;
        const level = total(k.lots, "real");
        const answer = level === 0 ? "no" : level < k.item.pack(day) / 4 ? "low" : "yes";
        if (answer !== "yes") totals.useful++;
        if (answer === "no") k.lots = [];
        k.level.answered(day, answer);
      }
    }

    if (house.trips.has(day)) {
      const nextTrip = house.tripDays.find((d) => d > day) ?? day + 7;
      let bought = false;
      const skipped: Kept[] = [];
      for (const k of kept) {
        const { item } = k;
        if (day < item.start) continue;
        const pack = item.pack(day);
        const level = total(k.lots, "real");
        const absent = total(k.lots, "recorded") === 0;
        let grams = pack;
        let reason: "fact" | "estimate" | null = null;
        if (k.purchases > 0) {
          if (absent) reason = "fact";
          if (estimates) {
            const r = k.level.restock(day, shopped);
            if (!absent && r.buy) reason = r.certain ? "fact" : "estimate";
            grams = r.grams || pack;
          } else if (strategy === "intervals" && k.lastBought && k.averages.n > 0) {
            const { gap } = shoppingRhythm(shopped, day);
            const since = day - k.lastBought.day;
            if (!absent && averageEnds(k.averages, k.lastBought.grams, since, gap) >= AVERAGES.restockAt) reason = "estimate";
            if (reason) grams = Math.max(pack, k.averages.rate * 2 * gap - Math.max(0, k.lastBought.grams - k.averages.rate * since));
          }
        }
        k.listed = reason !== null;
        if (reason === null && level > 0) {
          skipped.push(k);
          continue;
        }

        grams = Math.ceil(Math.round(grams) / pack) * pack;
        if (reason && !absent) {
          const often = item.recipeShare >= 0.9 ? 0 : 1;
          totals.suggested[often]++;
          if (enoughUntil(k, day, nextTrip)) totals.falseAlarms[often]++;
        }
        const before = random() < SAYS_BEFORE ? (level < pack / 20 ? "finished" : "some") : null;
        const expires = item.shelfLife === null ? null : day + item.shelfLife;
        if (estimates) k.level.bought(day, { grams, pack, before, suggested: reason !== null, expiresOn: expires });
        else if (k.lastBought && day > k.lastBought.day) k.averages = average(k.averages, k.lastBought.grams / (day - k.lastBought.day));
        k.lots = k.lots.filter((l) => l.real > 0 || l.recorded > 0);
        k.lots.push({ real: grams, recorded: grams, expires });
        k.purchases++;
        k.wentBad = false;
        k.lastBought = { day, grams };
        bought = true;
        if (item.shelfLife === null) {
          const cycle = daysLeft(item, total(k.lots, "real"), day);
          k.middle = cycle >= 2 ? { day: day + Math.floor(cycle / 2), cycle } : null;
        }
      }
      if (bought) {
        shopped.push(day);
        // They shopped, and did not take these: a fact the pantry has. Without a purchase it knows of no trip.
        if (estimates) for (const k of skipped) k.level.notBought(day);
      }
    }

    /**
     * There is none left: when the last of it is eaten or, if the last was thrown away, the first
     * time somebody would have eaten it before the next trip. The same in every strategy.
     */
    const ranOut = (k: Kept) => {
      if (day < k.item.start + 2 * Math.max(7, PACK / k.item.rate)) return;
      totals.stockouts++;
      if (!k.listed) totals.unwarned++;
    };
    const eat = (k: Kept, grams: number, cooked: boolean) => {
      const before = total(k.lots, "real");
      const had = k.lots.filter((l) => l.real > 0 && l.expires !== null);
      const eaten = take(k.lots, "real", grams);
      totals.usedInTime += had.filter((l) => l.real === 0).length;
      if (cooked && eaten > 0) {
        const recorded = take(k.lots, "recorded", eaten);
        if (estimates) k.level.cooked(day, recorded, total(k.lots, "recorded") === 0);
      }
      if (before === 0 || eaten < before) return;
      ranOut(k);
      if (total(k.lots, "recorded") > 0 && random() < MARKS_FINISHED) {
        k.lots = [];
        if (estimates) k.level.finished(day);
      }
    };
    for (const k of kept) if (k.item.shelfLife === null) eat(k, k.item.demand[day]!, k.item.cooked[day]!);
    const fresh = kept.filter((k) => k.item.shelfLife !== null && k.purchases > 0);
    const freshRate = fresh.reduce((sum, k) => sum + k.item.rate, 0);
    for (const portion of house.portions[day]!) {
      // What they would have eaten with everything at home.
      let wish = portion.pick * freshRate;
      const wanted = fresh.find((k) => (wish -= k.item.rate) < 0);
      if (wanted?.wentBad) {
        ranOut(wanted);
        wanted.wentBad = false;
      }
      const there = kept.filter((k) => k.item.shelfLife !== null && total(k.lots, "real") > 0);
      const today = dateOf(day);
      const signal = useSoon
        ? useSoonSignal(
            there.flatMap((k) =>
              k.lots.map((l) => ({ ingredientId: String(kept.indexOf(k)), quantityState: l.recorded > 0 ? ("known" as const) : ("absent" as const), expiresOn: l.expires === null ? null : dateOf(l.expires) })),
            ),
            today,
          )
        : null;
      // The use soon signal weighs 0.8 in the suggestions (frigo.md §8.1).
      const weights = there.map((k) => k.item.rate * (1 + 0.8 * (signal?.get(String(kept.indexOf(k))) ?? 0)));
      let at = portion.pick * weights.reduce((a, b) => a + b, 0);
      const chosen = there.find((_, i) => (at -= weights[i]!) < 0);
      if (chosen) eat(chosen, portion.grams, portion.cooked < chosen.item.recipeShare);
    }

    for (const k of kept) {
      const { item } = k;
      if (day < item.start || k.purchases === 0) continue;
      const level = total(k.lots, "real");
      // Always the first package size: with a bigger one, the same number of packages is more food.
      const packs = level / PACK;
      totals.stock += packs;
      totals.stockDays++;
      if (day >= 91 && day < 182) totals.secondQuarter += packs;
      if (day >= 274) totals.lastQuarter += packs;
      if (!estimates) continue;
      const middle = k.middle?.day === day ? k.middle : null;
      if (k.started && !middle) continue;
      // In the evening: tomorrow is the first day to come.
      const r = k.level.read(day + 1);
      const trusted = r.confidence === "high" || r.confidence === "medium";
      if (!k.started && trusted) {
        k.started = true;
        totals.started++;
        totals.startCycles += k.purchases;
      }
      if (middle && trusted && r.runOut && (r.confidence === "high" || r.confidence === "medium")) {
        const really = daysLeft(item, level, day + 1) + 1;
        const w = totals.window[r.confidence];
        w.all++;
        if (really >= r.runOut.from && really <= r.runOut.to) w.inside++;
        if (r.confidence === "high") {
          totals.dates++;
          totals.dateErrors += Math.abs(r.runOut.days - really) / middle.cycle;
        }
      }
    }
  }
  totals.neverStarted = estimates ? kept.filter((k) => !k.started).length : 0;
  totals.peopleWeeks = (house.people * DAYS) / 7;
  return totals;
}

function add(into: Totals, t: Totals): void {
  const sum = (a: Record<string, unknown>, b: Record<string, unknown>) => {
    for (const [key, value] of Object.entries(b)) {
      if (typeof value === "number") a[key] = (a[key] as number) + value;
      else sum(a[key] as Record<string, unknown>, value as Record<string, unknown>);
    }
  };
  sum(into as unknown as Record<string, unknown>, t as unknown as Record<string, unknown>);
}

export interface Measures {
  /** Per item, per year. */
  stockouts: number;
  unwarned: number;
  falseAlarmsRecipes: number | null;
  falseAlarmsOthers: number | null;
  /** Packages of an item at home, on average, in packages of the first size. */
  stock: number;
  /** The last quarter against the second one. */
  stockGrowth: number;
  dateError: number | null;
  honestHigh: number | null;
  honestMedium: number | null;
  /** Per person. */
  questionsPerWeek: number;
  usefulQuestions: number | null;
  cyclesToMedium: number | null;
  neverStarted: number;
  /** Share of the lots with a date used before it. */
  usedInTime: number | null;
}

const ratio = (a: number, b: number): number | null => (b === 0 ? null : a / b);

export function measure(t: Totals): Measures {
  return {
    stockouts: t.stockouts / t.itemYears,
    unwarned: t.unwarned / t.itemYears,
    falseAlarmsRecipes: ratio(t.falseAlarms[0], t.suggested[0]),
    falseAlarmsOthers: ratio(t.falseAlarms[1], t.suggested[1]),
    stock: t.stock / t.stockDays,
    stockGrowth: t.lastQuarter / t.secondQuarter,
    dateError: ratio(t.dateErrors, t.dates),
    honestHigh: ratio(t.window.high.inside, t.window.high.all),
    honestMedium: ratio(t.window.medium.inside, t.window.medium.all),
    questionsPerWeek: t.questions / t.peopleWeeks,
    usefulQuestions: ratio(t.useful, t.questions),
    cyclesToMedium: ratio(t.startCycles, t.started),
    neverStarted: t.neverStarted,
    usedInTime: ratio(t.usedInTime, t.usedInTime + t.expired),
  };
}

export interface ScenarioResult {
  scenario: Scenario;
  finishedOnly: Measures;
  intervals: Measures;
  ours: Measures;
  /** Only when asked with `withoutQuestions`. */
  oursNoQuestions: Measures | null;
  /** Ours, without the «da usare presto» signal; only with fresh food. */
  withoutUseSoon: Measures | null;
  /** Share used in time with the signal less without it, house by house, with its standard error. */
  useSoonGain: { mean: number; error: number } | null;
}

/** The seeds of the check are fixed; anyone trying other values uses others. */
export const CHECK_SEEDS: readonly number[] = Array.from({ length: 50 }, (_, i) => i + 1);

export function simulateScenario(scenario: Scenario, seeds: readonly number[] = CHECK_SEEDS, options: SimulationOptions = {}): ScenarioResult {
  const houses = seeds.map((seed) => ({ seed, house: makeHouse(scenario, seed) }));
  const years = (strategy: Strategy, useSoon = true) => houses.map(({ seed, house }) => simulateHouse(house, seed, strategy, { ...options, useSoon }));
  const together = (all: readonly Totals[]) => {
    const sum = emptyTotals();
    for (const t of all) add(sum, t);
    return measure(sum);
  };
  const ours = years("ours");
  const without = scenario === "fresh" ? years("ours", false) : null;
  const gains = without?.map((t, i) => measure(ours[i]!).usedInTime! - measure(t).usedInTime!);
  const mean = gains ? gains.reduce((a, b) => a + b, 0) / gains.length : 0;
  return {
    scenario,
    finishedOnly: together(years("finishedOnly")),
    intervals: together(years("intervals")),
    ours: together(ours),
    oursNoQuestions: options.withoutQuestions ? together(years("oursNoQuestions")) : null,
    withoutUseSoon: without && together(without),
    useSoonGain: gains ? { mean, error: Math.sqrt(gains.reduce((a, g) => a + (g - mean) ** 2, 0) / (gains.length - 1) / gains.length) } : null,
  };
}

/** The goals of §9.2, as they were written before the first run. */
export const TARGETS = {
  unwarnedShare: 0.3,
  falseAlarmsRecipes: 0.3,
  falseAlarmsOthers: 0.5,
  stockGrowth: 1.1,
  dateError: 0.25,
  honestHigh: 0.8,
  honestMedium: 0.6,
  questionsPerWeek: 3,
  usefulQuestions: 0.2,
  cyclesToMedium: 2,
} as const;

export type Target = keyof typeof TARGETS | "usedInTime";

/** Which goals a scenario misses; a measure with nothing to measure misses none. */
export function missedTargets(r: ScenarioResult, ours: Measures = r.ours): Target[] {
  const over = (value: number | null, max: number) => value !== null && value > max;
  const under = (value: number | null, min: number) => value !== null && value < min;
  const missed: Array<[Target, boolean]> = [
    ["unwarnedShare", over(ours.unwarned / r.finishedOnly.unwarned, TARGETS.unwarnedShare)],
    ["falseAlarmsRecipes", over(ours.falseAlarmsRecipes, TARGETS.falseAlarmsRecipes)],
    ["falseAlarmsOthers", over(ours.falseAlarmsOthers, TARGETS.falseAlarmsOthers)],
    ["stockGrowth", over(ours.stockGrowth, TARGETS.stockGrowth)],
    ["dateError", over(ours.dateError, TARGETS.dateError)],
    ["honestHigh", under(ours.honestHigh, TARGETS.honestHigh)],
    ["honestMedium", under(ours.honestMedium, TARGETS.honestMedium)],
    ["questionsPerWeek", over(ours.questionsPerWeek, TARGETS.questionsPerWeek)],
    ["usefulQuestions", under(ours.usefulQuestions, TARGETS.usefulQuestions)],
    ["cyclesToMedium", over(ours.cyclesToMedium, TARGETS.cyclesToMedium)],
    // Better only if it is more than chance: a difference under two standard errors proves nothing.
    ["usedInTime", r.useSoonGain !== null && r.useSoonGain.mean <= 2 * r.useSoonGain.error],
  ];
  return missed.filter(([, is]) => is).map(([target]) => target);
}
