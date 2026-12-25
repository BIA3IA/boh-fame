/**
 * How much of a staple is probably left, and how fast it goes (docs/algoritmi/frigo.md §5, §7, A.4).
 *
 * A Bayesian filter: many rhythms are followed at once (how much goes every day outside the recorded
 * recipes, and how irregular days are), each with its chances and with how much would be left. Every
 * fact makes some of them more likely and others less: «Finito», an answer, a recorded recipe, but
 * also a day of shopping on which this was not bought. The rhythm is in base units, so it does not
 * depend on the size of the packages.
 *
 * Only facts the pantry records come in; nothing here changes a quantity or a list. Pure: no
 * database, no clock. Amounts are plain numbers in the base unit: they are statistics here, and what
 * is recorded stays in `decimal.js` (estimate.ts). Days are whole numbers.
 */

export interface LevelOptions {
  /** A suggested purchase lasts about this many days: two shopping trips. */
  coverDays: number;
  /**
   * Suggest when the chances that it was not needed yet are at most these: when almost all of the use
   * is in recorded recipes, and otherwise. The second one is higher because less is known.
   */
  needlessRecipes: number;
  needlessOthers: number;
}
export const LEVEL: LevelOptions = { coverDays: 14, needlessRecipes: 0.4, needlessOthers: 0.55 };

/** Rhythms to try, from one package in PACK_DAYS days to one in a day less than one, each RATIO times the one before. */
const PACK_DAYS = 400;
const FASTEST_DAYS = 2.5;
const RATIO = 1.4;
/** At the start a package that lasts less than 3 days or more than 60 is less likely; and so is one that lasts three times longer than the food keeps. */
const USUAL_DAYS = [3, 60] as const;
const UNUSUAL = [0.2, 0.35] as const;
const KEEPS_TIMES = 3;
/** Irregularity of days: the variance of one day over the square of its average. A regular house and a very irregular one. */
const DAY_NOISE = [0.6, 2.5];
/** Steps in a package of the first purchase. */
const CELLS = 14;
const MAX_CELLS = 300;
/** Under this share of chances a rhythm is only moved by its average: it is much faster. */
const HARDLY = 1e-3;
/** People do not always mark what is finished: about as often as not. */
const MARKS = 0.55;
/** Finished, and yet not bought by somebody who was shopping. */
const NOT_BOUGHT = 0.05;
/** After each cycle habits may change: a little of each rhythm goes to the ones next to it. */
const DRIFT = 0.01;
/** Days without a sign of anybody after which people may be away, and use half as much. */
const LONG_SILENCE = 9;
const AWAY = 0.5;
/** Room for error in «enough until the next trip»: the same 30% of the false alarms of §9.2. */
const MARGIN = 1.3;
/** «C'è ancora»: at least this much of a package (A.4). */
export const SOME_LEFT = 1 / 4;
/** How spread the rhythm may be, over its average, for medium confidence. */
const MEDIUM_SPREAD = 0.75;
/** Under a week with some at home, and before the first cycle ends, nothing is trusted: one recipe is not a rhythm. */
const LEAST_DAYS = 7;
/** Cycles, and expected error on the date over the length of a cycle, for high confidence. */
const HIGH_CYCLES = 3;
const HIGH_ERROR = 0.2;
/** What the window leaves out at each end: with high confidence a little less than the 10% that is promised. */
const TAIL = { high: 0.07, medium: 0.2 } as const;
/** No date further than this. */
const MAX_DAYS = 256;
/** Ask only this close to the next shopping trip, when the answer can still change the list. */
const ASK_WITHIN = 2;
/** Ask only when «Sta finendo» or «No» is at least this likely. */
const USEFUL = 0.3;
/** Days after a «Sì» without asking again; or a quarter of what a package lasts, when that is longer. */
const AFTER_YES = 3;
const DEFAULT_GAP = 7;
/** How many gaps of a week the pantry starts with, and how many of its own it remembers. */
const START_GAPS = 5;
const RECENT_GAPS = 12;

const PHI = Float64Array.from({ length: 2401 }, (_, i) => normalCdf(i / 200 - 6));
/** The normal distribution, up to 1.5e-7 (Abramowitz and Stegun 7.1.26). */
export function normalCdf(z: number): number {
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const tail = t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429)))) * Math.exp(-x * x);
  return z >= 0 ? 1 - tail / 2 : tail / 2;
}
function fastCdf(z: number): number {
  const x = (z + 6) * 200;
  if (!(x > 0)) return 0;
  if (x >= 2400) return 1;
  const k = Math.floor(x);
  return PHI[k]! + (PHI[k + 1]! - PHI[k]!) * (x - k);
}

const LANCZOS = [76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5];
function logGamma(z: number): number {
  const base = z + 5.5 - (z + 0.5) * Math.log(z + 5.5);
  return Math.log((2.5066282746310005 * LANCZOS.reduce((sum, c, i) => sum + c / (z + i + 1), 1.000000000190015)) / z) - base;
}

/** Chances that a gamma of shape a and scale 1 is at most x: Wilson and Hilferty's approximation, one step up under shape 1. */
export function gammaCdf(a: number, x: number): number {
  if (x <= 0) return 0;
  if (a < 1) return Math.min(1, gammaCdf(a + 1, x) + Math.exp(a * Math.log(x) - x - logGamma(a + 1)));
  return fastCdf((Math.cbrt(x / a) - 1 + 1 / (9 * a)) * 3 * Math.sqrt(a));
}

/** The usual days from one shopping trip to the next, and those left to the next one from `today`. */
export function shoppingRhythm(days: readonly number[], today: number): { gap: number; next: number } {
  let sum = START_GAPS * DEFAULT_GAP;
  let count = START_GAPS;
  for (let i = Math.max(1, days.length - RECENT_GAPS); i < days.length; i++) {
    const gap = days[i]! - days[i - 1]!;
    // Two weeks or more: they were away.
    if (gap >= 2 * DEFAULT_GAP) continue;
    sum += gap;
    count++;
  }
  const last = days.at(-1);
  return { gap: sum / count, next: last === undefined ? 0 : Math.max(0, last + sum / count - today) };
}

export interface LevelReading {
  confidence: "high" | "medium" | "low";
  /** Expected level; null under medium confidence. */
  level: number | null;
  /** Day of the run (1: today) in which it ends, with its window; null when it is not known or too far. */
  runOut: { days: number; from: number; to: number } | null;
}

export class StapleLevel {
  readonly #options: LevelOptions;
  /** For each rhythm: use per day outside recipes, and irregularity. */
  #rates: number[] = [];
  #noise: number[] = [];
  /** Rhythms with the same irregularity stay together, this many. */
  #group = 0;
  /** Chances by how much went without being recorded, in steps of #cell; and chances that nothing is left. */
  #used: Float64Array[] = [];
  #none: number[] = [];
  #cell = 0;
  /** What there would be if nothing went outside the recorded recipes. */
  #account = 0;
  /** The use before this day is already counted. */
  #day = 0;
  /** Nothing is there, and that is a fact. */
  #empty = true;
  /** Something came or went that cannot be counted: until the next fact on the level, nobody knows. */
  #lost = false;
  #lots: Array<{ grams: number; expiresOn: number | null }> = [];
  /** Emptied here because its date passed: when somebody throws it away it does not count twice. */
  #expired = 0;
  #pack = 0;
  #cooked = 0;
  #days = 0;
  #cycles = 0;
  #boughtOn = 0;
  /** The last day somebody was surely at home: shopping, a recorded recipe, an answer. */
  #seenOn = 0;
  #keeps: number | null = null;
  #low = false;
  #saidYesOn = -Infinity;
  #kernels = new Map<string, Float64Array>();

  constructor(options: Partial<LevelOptions> = {}) {
    this.#options = { ...LEVEL, ...options };
  }

  // ——— Facts, oldest first ———

  /**
   * `grams` null: nobody knows how much. `before`: «Prima ne avevi?». `suggested`: it was in «Da
   * ricomprare», so buying it says nothing on what was left.
   */
  bought(day: number, e: { grams: number | null; pack: number | null; before: "finished" | "some" | null; suggested: boolean; expiresOn: number | null }): void {
    const pack = e.pack || e.grams || this.#pack;
    this.#low = false;
    if (!(pack > 0) || (e.grams !== null && !(e.grams > 0))) return e.grams === null ? this.unknown(day) : undefined;
    const another = this.#rates.length > 0 && this.#boughtOn === day;
    if (this.#rates.length === 0) this.#start(pack, e.expiresOn === null ? null : e.expiresOn - day);
    this.#advance(day);
    // Another row of the same shopping says nothing new on what there was before.
    if (!another) {
      if (e.before === "some") this.#weigh((level) => (level > this.#pack / 20 ? 1 : 0.02));
      else if (e.before === "finished" || !e.suggested) this.#wasFinished();
    }
    this.#seenOn = day;
    this.#boughtOn = day;
    this.#pack = pack;
    this.#day = day;
    if (e.grams === null) return this.unknown(day);
    if (this.#lost) return;
    if (this.#empty) {
      this.#used = this.#none.map((mass) => new Float64Array([mass]));
      this.#account = e.grams;
      this.#expired = 0;
    } else {
      // Where nothing was left, what went is all that was there.
      const at = this.#account / this.#cell;
      const k = Math.floor(at);
      this.#used = this.#used.map((old, i) => {
        const used = new Float64Array(Math.max(old.length, k + 2));
        used.set(old);
        used[k]! += this.#none[i]! * (1 - at + k);
        used[k + 1]! += this.#none[i]! * (at - k);
        return used;
      });
      this.#account += e.grams;
    }
    this.#none.fill(0);
    this.#empty = false;
    this.#lots.push({ grams: e.grams, expiresOn: e.expiresOn });
    if (e.expiresOn !== null) this.#keeps = e.expiresOn - day;
    while (this.#account / this.#cell > MAX_CELLS) this.#coarser();
  }

  /** What a recorded recipe took; `finishes`: it was the last of it. */
  cooked(day: number, grams: number, finishes: boolean): void {
    if (this.#rates.length === 0) return;
    if (this.#lost) {
      if (finishes) this.#nothing(day);
      return;
    }
    // Far from the end the order does not matter, and counting days together is faster.
    if (this.#empty || finishes || day - this.#day > 4 || this.#chancesUnder(grams + this.#pack / 4) > 0.005) this.#advance(day);
    this.#seenOn = day;
    this.#cooked += grams;
    if (this.#empty) return;
    this.#take(grams);
    if (finishes || this.#account <= 0) {
      const last = this.#account + this.#cell;
      for (let i = 0; i < this.#rates.length; i++) {
        let mass = 0.02 * this.#none[i]!;
        this.#used[i]!.forEach((m, u) => (mass += m * (u * this.#cell <= last ? 1 : 0.02)));
        this.#none[i] = mass;
        this.#used[i]!.fill(0);
      }
      this.#cycles++;
      this.#nothing(day);
    } else this.#atLeastThat();
  }

  /** «Finito», everything. */
  finished(day: number): void {
    this.#low = false;
    if (this.#rates.length === 0) return this.#nothing(day);
    this.#advance(day);
    if (this.#lost) return this.#nothing(day);
    if (this.#empty) return;
    for (let i = 0; i < this.#rates.length; i++) {
      const scale = this.#scale(i);
      const shape = this.#rates[i]! / scale;
      // It ended today, and not before; or some days ago, and only now somebody says so.
      let mass = 0.1 * this.#none[i]!;
      this.#used[i]!.forEach((m, u) => {
        if (m > 1e-9) mass += m * Math.max(1e-6, 1 - gammaCdf(shape, Math.max(0, this.#account - u * this.#cell) / scale));
      });
      this.#none[i] = mass;
      this.#used[i]!.fill(0);
    }
    this.#cycles++;
    this.#nothing(day);
  }

  /** Thrown away; `all`: nothing is left. It teaches nothing on the rhythm. */
  discarded(day: number, grams: number | null, all: boolean): void {
    if (this.#rates.length > 0) this.#advance(day);
    if (all) return this.#nothing(day);
    if (grams === null) return this.unknown(day);
    const fresh = Math.max(0, grams - this.#expired);
    this.#expired = Math.max(0, this.#expired - grams);
    if (fresh === 0 || this.#lost || this.#empty) return;
    this.#take(fresh);
    if (this.#account <= 0) this.#nothing(day);
    else this.#atLeastThat();
  }

  /** Somebody wrote how much there is. */
  corrected(day: number, grams: number): void {
    if (grams <= 0) return this.finished(day);
    if (this.#rates.length === 0) {
      this.#start(grams, null);
      this.#seenOn = this.#boughtOn = day;
    }
    this.#advance(day);
    if (!this.#lost && !this.#empty) {
      const at = (this.#account - grams) / this.#cell;
      for (let i = 0; i < this.#rates.length; i++) {
        let mass = 1e-4 * this.#none[i]!;
        this.#used[i]!.forEach((m, u) => (mass += m * (Math.abs(u - at) <= 1 ? 1 : 1e-4)));
        this.#none[i] = mass;
        this.#used[i]!.fill(0);
      }
      this.#cycles++;
    }
    this.#nothing(day);
    this.#used = this.#none.map((mass) => new Float64Array([mass]));
    this.#none.fill(0);
    this.#account = grams;
    this.#empty = false;
    this.#low = false;
    this.#lots = [{ grams, expiresOn: null }];
    while (this.#account / this.#cell > MAX_CELLS) this.#coarser();
  }

  answered(day: number, answer: "yes" | "low" | "no"): void {
    if (this.#rates.length > 0) this.#advance(day);
    this.#low = answer === "low";
    this.#seenOn = day;
    if (answer === "yes") this.#saidYesOn = day;
    if (this.#lost) return answer === "no" ? this.#nothing(day) : undefined;
    if (this.#empty) return;
    if (answer === "no") this.#wasFinished();
    else if (answer === "yes") this.#weigh((level) => this.#saysYes(level));
    else {
      this.#weigh((level) => (level > 0 && level < this.#pack * SOME_LEFT ? 1 : 0.02));
      this.#cycles = Math.max(1, this.#cycles + 0.5);
    }
  }

  /** Somebody shopped, and did not buy this: probably there was still some. */
  notBought(day: number): void {
    if (this.#rates.length === 0) return;
    this.#advance(day);
    this.#seenOn = day;
    if (!this.#empty && !this.#lost) this.#weigh((level) => (level > 0 ? 1 : NOT_BOUGHT));
  }

  /** Something nobody can count: what there is stays unknown until a fact says it. */
  unknown(day: number): void {
    if (this.#rates.length > 0) this.#advance(day);
    this.#lost = true;
    this.#empty = false;
  }

  // ——— What it proposes ———

  /**
   * For the shopping trip in `next` days: whether to buy it, and how much. `certain`: somebody said
   * «Sta finendo».
   */
  restock(day: number, trips: readonly number[], next = 0): { buy: boolean; certain: boolean; grams: number } {
    if (this.#rates.length > 0) this.#advance(day);
    if (this.#rates.length === 0 || this.#lost) return { buy: this.#low, certain: this.#low, grams: this.#pack };
    const { gap } = shoppingRhythm(trips, day);
    const ahead = this.#ahead(next + gap);
    const trusted = this.#trusted() || ahead.goesBad;
    const daily = this.#daily();
    const cover = Math.min(this.#options.coverDays, this.#keeps ?? Infinity);
    let grams = Math.max(this.#pack, trusted ? daily * cover - (ahead.goesBad ? 0 : this.#expected()) : 0);
    // Only what is eaten before its date: whole packages, never rounded up.
    if (this.#keeps !== null) grams = Math.min(grams, Math.max(1, Math.floor((daily * this.#keeps) / this.#pack)) * this.#pack);
    return { buy: this.#low || (trusted && ahead.enough <= this.#needless()), certain: this.#low, grams };
  }

  /**
   * What «C'è ancora?» is worth today; 0: not to be asked. Only close to the shop, only when «Sta
   * finendo» or «No» are likely enough, and more when the answer would change what to buy.
   * `shopping`: today, for instance because somebody is making the list.
   */
  question(day: number, trips: readonly number[], shopping: boolean): number {
    if (this.#rates.length === 0) return 0;
    this.#advance(day);
    if (this.#low || this.#empty || this.#lost || day === this.#boughtOn) return 0;
    const rhythm = shoppingRhythm(trips, day);
    const next = shopping ? 0 : Math.max(1, rhythm.next);
    if (next > ASK_WITHIN || day - this.#saidYesOn < Math.max(AFTER_YES, this.#pack / this.#daily() / 4)) return 0;
    const ahead = this.#ahead(next + rhythm.gap);
    const useful = 1 - ahead.yes;
    if (ahead.goesBad || useful < USEFUL) return 0;
    // Choosing now, or after each of the two answers: the difference is what the answer is worth.
    const cost = (enough: number, chances: number) => Math.min(0, enough - this.#needless() * chances);
    const worth = cost(ahead.enough, 1) - cost(ahead.enoughYes, ahead.yes) - cost(ahead.enough - ahead.enoughYes, useful);
    return Math.max(0, worth + (useful - USEFUL) / 2);
  }

  /** In the morning of a day. */
  read(day: number): LevelReading {
    if (this.#rates.length > 0) this.#advance(day);
    if (this.#rates.length === 0 || this.#lost || this.#empty || !this.#trusted()) return { confidence: "low", level: null, runOut: null };
    const level = this.#expected();
    // [chances, shape in a day, what is left over the scale], two steps together: enough for a date.
    const points: Array<[number, number, number]> = [];
    let all = this.#gone();
    for (let i = 0; i < this.#rates.length; i++) {
      const used = this.#used[i]!;
      const total = this.#rates[i]! + this.#recipes();
      const scale = this.#noise[i]! * total;
      for (let u = 0; u < used.length; u += 2) {
        const second = used[u + 1] ?? 0;
        const mass = used[u]! + second;
        if (mass < 2e-4) continue;
        points.push([mass, total / scale, Math.max(0, this.#account - (u + second / mass) * this.#cell) / scale]);
        all += mass;
      }
    }
    const endsWithin = (days: number) => points.reduce((sum, [mass, shape, left]) => sum + mass * (1 - gammaCdf(shape * days, left)), this.#gone()) / all;
    const reach = (goal: number): number | null => {
      let low = 0;
      let high = MAX_DAYS;
      if (endsWithin(high) < goal) return null;
      // The chances only grow with the days.
      while (low < high) {
        const middle = Math.floor((low + high) / 2);
        if (endsWithin(middle) >= goal) high = middle;
        else low = middle + 1;
      }
      return low;
    };
    const window = (tail: number) => {
      const [from, days, to] = [reach(tail), reach(0.5), reach(1 - tail)];
      return from === null || days === null || to === null ? null : { days, from, to };
    };
    const high = window(TAIL.high);
    if (!high) return { confidence: "medium", level, runOut: null };
    // Average error of a bell as wide as the window, over the length of this cycle.
    const error = ((high.to - high.from) / 2.56) * 0.8;
    const cycle = this.#boughtOn < day - 1 ? Math.max(2, high.days + day - 1 - this.#boughtOn) : Math.max(1, Math.max(this.#pack, this.#account) / this.#daily());
    if (this.#cycles >= HIGH_CYCLES && error / cycle <= HIGH_ERROR) return { confidence: "high", level, runOut: high };
    return { confidence: "medium", level, runOut: window(TAIL.medium) };
  }

  // ——— Inside ———

  #start(scale: number, keeps: number | null): void {
    this.#pack ||= scale;
    this.#cell = scale / CELLS;
    const rates: number[] = [];
    for (let r = scale / PACK_DAYS; r < scale / FASTEST_DAYS; r *= RATIO) rates.push(r);
    this.#group = rates.length;
    for (const noise of DAY_NOISE)
      for (const rate of rates) {
        const lasts = scale / rate;
        const usual = lasts < USUAL_DAYS[0] ? UNUSUAL[0] : lasts > USUAL_DAYS[1] ? UNUSUAL[1] : 1;
        this.#rates.push(rate);
        this.#noise.push(noise);
        this.#none.push(usual * (keeps !== null && lasts > KEEPS_TIMES * keeps ? UNUSUAL[0] : 1));
        this.#used.push(new Float64Array(1));
      }
    this.#normalize();
  }

  /** Recorded recipes, per day with something at home. */
  #recipes(): number {
    return this.#days < 1 ? 0 : this.#cooked / this.#days;
  }

  #scale(i: number): number {
    return this.#noise[i]! * (this.#rates[i]! + this.#recipes());
  }

  #gone(): number {
    return this.#none.reduce((a, b) => a + b, 0);
  }

  #normalize(): void {
    if (this.#rates.length === 0) return;
    let sum = this.#gone();
    for (const used of this.#used) for (const m of used) sum += m;
    if (!(sum > 1e-300)) {
      // Facts that cannot be true together: start again, without saying how much there is.
      this.#none.fill(1 / this.#none.length);
      for (const used of this.#used) used.fill(0);
      this.#lost = true;
      return;
    }
    for (let i = 0; i < this.#none.length; i++) {
      this.#none[i]! /= sum;
      const used = this.#used[i]!;
      for (let u = 0; u < used.length; u++) used[u]! /= sum;
    }
  }

  /** Multiplies the chances of every level by how well it explains a fact. */
  #weigh(likelihood: (level: number) => number): void {
    if (this.#empty || this.#lost) return;
    const none = likelihood(0);
    const byStep: number[] = [];
    for (let i = 0; i < this.#none.length; i++) {
      this.#none[i]! *= none;
      const used = this.#used[i]!;
      for (let u = 0; u < used.length; u++) used[u]! *= byStep[u] ??= likelihood(Math.max(0, this.#account - u * this.#cell));
    }
    this.#normalize();
  }

  /** How likely a «Sì» is with this much left. */
  #saysYes(level: number): number {
    return level >= this.#pack * SOME_LEFT ? 1 : level > this.#pack / 8 ? 0.15 : 0.02;
  }

  /** It was finished, by an answer or because somebody bought it on their own. */
  #wasFinished(): void {
    if (this.#lost) return this.#nothing(this.#day);
    if (this.#empty) return;
    this.#cycles++;
    this.#weigh((level) => (level <= 0 ? 1 : level < this.#pack / 20 ? 0.3 : 0.01));
    this.#nothing(this.#day);
  }

  /** From here nothing is left, whatever the rhythm. */
  #nothing(day: number): void {
    for (let i = 0; i < this.#none.length; i++) {
      for (const m of this.#used[i]!) this.#none[i]! += m;
      this.#used[i] = new Float64Array(1);
    }
    this.#account = 0;
    this.#lots = [];
    this.#empty = true;
    this.#lost = false;
    this.#low = false;
    this.#day = Math.max(this.#day, day);
    this.#normalize();
    this.#lost = false;
    if (this.#rates.length === 0) return;
    const before = [...this.#none];
    const last = this.#group - 1;
    for (let i = 0; i < before.length; i++) {
      const at = i % this.#group;
      this.#none[i] = before[i]! * (1 - 2 * DRIFT) + DRIFT * (before[at > 0 ? i - 1 : i]! + before[at < last ? i + 1 : i]!);
    }
  }

  /** The recorded amount goes down, the oldest lot first. */
  #take(grams: number): void {
    this.#account = Math.max(0, this.#account - grams);
    let left = grams;
    for (const lot of this.#lots) {
      const taken = Math.min(left, lot.grams);
      lot.grams -= taken;
      left -= taken;
    }
  }

  /** What a recipe took, or somebody threw away, was there: rhythms that had already finished it are less likely. */
  #atLeastThat(): void {
    const from = Math.ceil(this.#account / this.#cell);
    for (let i = 0; i < this.#none.length; i++) {
      const used = this.#used[i]!;
      this.#none[i]! *= 0.05;
      for (let u = from; u < used.length; u++) {
        this.#none[i]! += used[u]! * 0.3;
        used[u] = 0;
      }
    }
    this.#normalize();
  }

  #coarser(): void {
    this.#cell *= 2;
    this.#kernels.clear();
    this.#used = this.#used.map((old) => {
      const used = new Float64Array(Math.ceil(old.length / 2) + 1);
      old.forEach((m, u) => {
        used[Math.floor(u / 2)]! += u % 2 ? m / 2 : m;
        if (u % 2) used[(u + 1) / 2]! += m / 2;
      });
      return used;
    });
  }

  #chancesUnder(grams: number): number {
    let sum = this.#gone();
    const from = Math.max(0, Math.floor((this.#account - grams) / this.#cell));
    for (const used of this.#used) for (let u = from; u < used.length; u++) sum += used[u]!;
    return sum;
  }

  /** The use of the days up to the morning of `day`, and the lots that went bad on the way. */
  #advance(day: number): void {
    while (this.#day < day) {
      let to = day;
      for (const lot of this.#lots) if (lot.expiresOn !== null && lot.expiresOn + 1 > this.#day) to = Math.min(to, lot.expiresOn + 1);
      if (this.#account > 0 && !this.#empty && !this.#lost) {
        const away = Math.max(0, to - Math.max(this.#day, this.#seenOn + LONG_SILENCE));
        const days = to - this.#day - away * AWAY;
        this.#days += days * (1 - this.#gone());
        this.#use(days);
        this.#normalize();
      }
      this.#day = to;
      for (const lot of this.#lots) {
        if (lot.expiresOn === null || lot.expiresOn + 1 !== to || lot.grams === 0) continue;
        this.#goesBad(lot.grams);
        this.#expired += lot.grams;
        lot.grams = 0;
        if (this.#empty) break;
      }
      this.#lots = this.#lots.filter((lot) => lot.grams > 0);
    }
  }

  /**
   * Chances of using 0, 1, 2… steps in some days, spread between the two nearest steps so that the
   * average is right.
   */
  #kernel(i: number, days: number): Float64Array {
    // Recorded recipes change by little from day to day: steps of 3% are enough, and kernels are used again.
    const recipes = this.#recipes();
    const share = recipes === 0 ? null : Math.round(Math.log(recipes / this.#rates[i]!) / 0.03);
    const key = `${i}|${days}|${share}`;
    const known = this.#kernels.get(key);
    if (known) return known;
    const scale = this.#noise[i]! * this.#rates[i]! * (1 + (share === null ? 0 : Math.exp(share * 0.03)));
    const mean = this.#rates[i]! * days;
    const shape = mean / scale;
    const log = logGamma(shape + 1);
    const b = shape + 1;
    const [width, shift, root] = [3 * Math.sqrt(b), 1 / (9 * b) - 1, Math.cbrt(1 / b)];
    /** Integral of the distribution up to x. */
    const integral = (x: number) => {
      const t = x / scale;
      const above = fastCdf((Math.cbrt(t) * root + shift) * width);
      return x * Math.min(1, above + Math.exp(shape * Math.log(t) - t - log)) - mean * above;
    };
    const kernel: number[] = [];
    let sum = 0;
    let before = 0;
    let here = 0;
    for (let j = 0; j <= 2 * MAX_CELLS && sum < 0.9999; j++) {
      const after = integral((j + 1) * this.#cell);
      const mass = Math.max(0, (j === 0 ? after : after - 2 * here + before) / this.#cell);
      kernel.push(mass);
      sum += mass;
      before = here;
      here = after;
    }
    const made = Float64Array.from(kernel);
    this.#kernels.set(key, made);
    return made;
  }

  /** What goes outside recipes in some days. What ends, ends without anybody saying so. */
  #use(days: number): void {
    const cells = Math.ceil(this.#account / this.#cell);
    for (let i = 0; i < this.#rates.length; i++) {
      const old = this.#used[i]!;
      const next = new Float64Array(cells + 2);
      let mass = 0;
      for (const m of old) mass += m;
      let ended = 0;
      if (mass < HARDLY) {
        const steps = (this.#rates[i]! * days) / this.#cell;
        const k = Math.floor(steps);
        for (let u = 0; u < old.length; u++) {
          const m = old[u]!;
          if ((u + steps) * this.#cell >= this.#account) ended += m;
          else if (m > 0) {
            next[u + k]! += m * (1 - steps + k);
            next[u + k + 1]! += m * (steps - k);
          }
        }
      } else {
        const kernel = this.#kernel(i, days);
        for (let u = 0; u < old.length; u++) {
          const m = old[u]!;
          if (m < 1e-9) continue;
          const room = Math.min(kernel.length, cells - u);
          let stays = 0;
          for (let j = 0; j < room; j++) {
            next[u + j]! += m * kernel[j]!;
            stays += kernel[j]!;
          }
          ended += m * Math.max(0, 1 - stays);
        }
      }
      this.#used[i] = next;
      this.#none[i]! += ended * (1 - MARKS);
    }
  }

  /** The oldest lot can no longer be eaten: what is left is at most what the others hold. */
  #goesBad(grams: number): void {
    const account = Math.max(0, this.#account - grams);
    if (account <= 0) return this.#nothing(this.#day);
    for (let i = 0; i < this.#used.length; i++) {
      const used = new Float64Array(Math.ceil(account / this.#cell) + 2);
      this.#used[i]!.forEach((m, u) => {
        const now = Math.max(0, u * this.#cell - grams);
        if (now >= account) this.#none[i]! += m;
        else {
          const at = now / this.#cell;
          const k = Math.floor(at);
          used[k]! += m * (1 - at + k);
          used[k + 1]! += m * (at - k);
        }
      });
      this.#used[i] = used;
    }
    this.#account = account;
  }

  /**
   * Over the next `days`: the chances that there is enough, with the margin; those of a «Sì» today,
   * and of both. `goesBad`: whatever is left, its date comes first.
   */
  #ahead(days: number): { enough: number; yes: number; enoughYes: number; goesBad: boolean } {
    const dates = this.#lots.map((lot) => lot.expiresOn);
    const goesBad = dates.length > 0 && dates.every((date) => date !== null) && Math.max(...(dates as number[])) + 1 - this.#day < days;
    let [enough, yes, enoughYes] = [0, 0, 0];
    for (let i = 0; i < this.#rates.length; i++) {
      const used = this.#used[i]!;
      const need = (this.#rates[i]! + this.#recipes()) * days * MARGIN;
      for (let u = 0; u < used.length; u++) {
        const m = used[u]!;
        if (m < 1e-5) continue;
        const level = this.#account - u * this.#cell;
        const says = m * this.#saysYes(level);
        yes += says;
        if (goesBad || level < need) continue;
        enough += m;
        enoughYes += says;
      }
    }
    return { enough, yes, enoughYes, goesBad };
  }

  #needless(): number {
    return this.#recipes() >= 0.7 * this.#daily() ? this.#options.needlessRecipes : this.#options.needlessOthers;
  }

  #masses(): number[] {
    return this.#used.map((used, i) => used.reduce((a, b) => a + b, this.#none[i]!));
  }

  /** Expected use in a day, recipes included. */
  #daily(): number {
    return this.#masses().reduce((sum, m, i) => sum + m * this.#rates[i]!, this.#recipes());
  }

  #trusted(): boolean {
    if (this.#cycles < 1 && this.#days < LEAST_DAYS) return false;
    const daily = this.#daily();
    const variance = this.#masses().reduce((sum, m, i) => sum + m * (this.#rates[i]! + this.#recipes() - daily) ** 2, 0);
    return Math.sqrt(variance) <= MEDIUM_SPREAD * daily;
  }

  #expected(): number {
    let sum = 0;
    for (const used of this.#used) for (let u = 0; u < used.length; u++) sum += used[u]! * Math.max(0, this.#account - u * this.#cell);
    return sum;
  }
}
