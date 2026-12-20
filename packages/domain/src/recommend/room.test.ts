import type { Allergen, Category, CookFeedback, Occasion, RecipeStatus } from "@boh/contracts";
import { describe, expect, it } from "vitest";
import type { CompatibilityStatus } from "../rooms/constraints.ts";
import { hash, rng, untriedQuota } from "./draw.ts";
import { tableFactor } from "./factors.ts";
import { combinePersonal, groupWeight, hasTasteData } from "./group.ts";
import { planRoomSuggestions, ROOM_SUGGESTIONS, type RoomCandidate } from "./room.ts";
import { tasteProfile, type CookedEntry, type TasteProfile } from "./taste.ts";

/**
 * The rooms through the engine (docs/algoritmi/consigli.md §6, §7, §11 step 4): «non dispiace a
 * nessuno», the veto and the queue of everybody at the table, the group's untried quota, no cut
 * before the draw. Then the properties of §10.2 for groups, on thousands of seeded random rooms:
 * never an allergen of anyone at the table, a veto never comes back, adding a person never brings
 * back a recipe that was out.
 */

// 18/12/2026 at 20:00 in Rome.
const NOW = new Date("2026-12-18T19:00:00Z");
const DAY = "2026-12-18";
const ids = (list: ReadonlyArray<{ candidate: { id: string } }>) => list.map((p) => p.candidate.id);
const cooked = (recipeId: string, daysAgo: number, feedback: CookFeedback | null = null): CookedEntry => ({
  recipeId,
  category: null,
  feedback,
  cookedAt: new Date(NOW.getTime() - daysAgo * 86_400_000),
});
const person = (entries: CookedEntry[], favorites: string[] = [], tried: string[] = []): TasteProfile => tasteProfile(entries, favorites, NOW, { tried });

interface Cand extends RoomCandidate {
  id: string;
}

const cand = (id: string, extra: Partial<Cand> = {}): Cand => ({
  id,
  category: null,
  categories: [],
  totalMinutes: null,
  occasions: [],
  produce: [],
  dietary: null,
  status: "ready",
  ...extra,
});

describe("combinePersonal: «non dispiace a nessuno» (§6, decision 1)", () => {
  it("is the least happy person, plus a tenth of the mean above it", () => {
    // The example of §6: Bianca «rifarei» (2.5), Giulia «così così» (0.6).
    expect(combinePersonal([2.5, 0.6])).toBeCloseTo(0.695, 10);
    // Both like it as a favourite: 1.8, ahead of the carbonara.
    expect(combinePersonal([1.8, 1.8])).toBe(1.8);
    expect(combinePersonal([2.5])).toBe(2.5);
  });

  it("is 1 when nobody at the table has data: nothing known stays neutral", () => {
    expect(combinePersonal([])).toBe(1);
  });
});

describe("groupWeight: only the people we know something about", () => {
  it("leaves out who has no feedback and no favourite (decision 14)", () => {
    const liked = person([cooked("a", 20, "again")]);
    const blank = person([cooked("a", 20)]);
    expect(hasTasteData(blank)).toBe(false);
    expect(groupWeight(cand("a"), [liked, blank])).toBe(2.5);
    expect(groupWeight(cand("a"), [blank])).toBe(1);
  });

  it("is 0 for a vetoed recipe", () => {
    expect(groupWeight(cand("a"), [person([cooked("a", 20, "again")]), person([cooked("a", 50, "never")])])).toBe(0);
  });
});

describe("planRoomSuggestions", () => {
  const twelve = Array.from({ length: 12 }, (_, i) => cand(`r${String(i).padStart(2, "0")}`));

  it("without anybody's taste proposes every safe recipe, the ones to check after, and only counts the incompatible", () => {
    const cat = [...twelve, cand("x1", { dietary: "incompatible" }), cand("x2", { dietary: "unverified" }), cand("x3", { status: "draft" })];
    const plan = planRoomSuggestions(cat, "room:1", { day: DAY, table: [] });
    expect(new Set(ids(plan.picks))).toEqual(new Set([...ids(twelve.map((c) => ({ candidate: c }))), "x2"]));
    expect(plan.picks.at(-1)).toMatchObject({ candidate: { id: "x2" }, toCheck: true });
    expect(plan.incompatibleCount).toBe(1);
  });

  it("drops the veto of anyone at the table, and never counts it", () => {
    const plan = planRoomSuggestions(twelve, "room:1", { day: DAY, table: [person([cooked("r03", 40, "never")]), person([cooked("r07", 400, "never")])] });
    expect(ids(plan.picks)).not.toContain("r03");
    expect(ids(plan.picks)).not.toContain("r07");
    expect(plan.picks).toHaveLength(10);
    expect(plan.incompatibleCount).toBe(0);
  });

  it("queues what anyone at the table just cooked: it only fills the places left", () => {
    const table = [person([cooked("r01", 1)]), person([cooked("r02", 0)])];
    const small = planRoomSuggestions(twelve, "room:1", { day: DAY, table, count: 10 });
    expect(ids(small.picks)).not.toContain("r01");
    expect(ids(small.picks)).not.toContain("r02");
    const all = planRoomSuggestions(twelve, "room:1", { day: DAY, table });
    expect(ids(all.picks).slice(-2).sort()).toEqual(["r01", "r02"]);
  });

  it("keeps a third of the page for recipes nobody at the table ever cooked", () => {
    const cat = Array.from({ length: 60 }, (_, i) => cand(`r${String(i).padStart(2, "0")}`));
    // Between the two of them they cooked all but six: each one's history alone has more untried.
    const a = person([], [], cat.filter((_, i) => i % 2 === 0 && i % 10 !== 0).map((c) => c.id));
    const b = person([], [], cat.filter((_, i) => i % 2 === 1 || (i % 10 !== 0 && i > 30)).map((c) => c.id));
    const untried = cat.filter((_, i) => i % 10 === 0).map((c) => c.id);
    for (let s = 0; s < 50; s++) {
      const plan = planRoomSuggestions(cat, `room:${s}`, { day: DAY, table: [a, b], count: 12 });
      expect(ids(plan.picks).filter((id) => untried.includes(id))).toHaveLength(Math.min(untriedQuota(12), untried.length));
    }
  });

  it("has no quota without anybody's taste: the same page as the plain draw", () => {
    const cat = Array.from({ length: 40 }, (_, i) => cand(`r${String(i).padStart(2, "0")}`));
    const blank = person([], [], []);
    // Somebody who never cooked anything: everything is untried, the quota is already met.
    expect(ids(planRoomSuggestions(cat, "s", { day: DAY, table: [blank] }).picks)).toEqual(ids(planRoomSuggestions(cat, "s", { day: DAY, table: [] }).picks));
  });

  it("weighs the table's day: a Christmas recipe in December, the main meal", () => {
    const xmas = cand("xmas", { occasions: ["natale"] });
    const sweet = cand("sweet", { categories: ["dolci"] });
    expect(tableFactor(xmas, DAY)).toBe(3);
    expect(tableFactor(sweet, DAY)).toBe(0.5);
    const plan = planRoomSuggestions([xmas, sweet, cand("plain")], "s", { day: DAY, table: [] });
    expect(plan.picks.find((p) => p.candidate.id === "xmas")!.weight).toBe(3);
  });

  it("looks at every candidate: no cut at 200, the page is ROOM_SUGGESTIONS long", () => {
    // 250 recipes, only the last 30 safe for the table.
    const cat = Array.from({ length: 250 }, (_, i) => cand(`r${String(i).padStart(3, "0")}`, { dietary: i < 220 ? "incompatible" : "compatible" }));
    const plan = planRoomSuggestions(cat, "s", { day: DAY, table: [] });
    expect(plan.incompatibleCount).toBe(220);
    expect(plan.picks).toHaveLength(ROOM_SUGGESTIONS);
    for (const p of plan.picks) expect(Number(p.candidate.id.slice(1))).toBeGreaterThanOrEqual(220);
  });
});

// ---------------------------------------------------------------------------
// Properties (§10.2) for groups, on seeded random rooms: the case's seed is in the message.
// ---------------------------------------------------------------------------

const CASES = 2000;
const ALLERGENS: readonly Allergen[] = ["latte", "uova", "glutine", "arachidi", "pesce"];
const CATEGORIES: readonly Category[] = ["primi", "secondi", "contorni", "dolci", "piatti_unici", "antipasti"];
const OCCASIONS: readonly Occasion[] = ["natale", "capodanno", "picnic", "amici"];
const STATUSES: readonly RecipeStatus[] = ["ready", "ready", "ready", "ready", "ready", "draft", "needs_review"];

interface Gen extends Cand {
  /** What the recipe contains, and what we can't tell (an unrecognised line). */
  contains: Allergen[];
  unsure: Allergen[];
}

interface Diner {
  allergens: Allergen[];
  taste: TasteProfile | null;
}

function room(n: number) {
  const r = rng(hash(`room-prop:${n}`));
  const pick = <T>(list: readonly T[]): T => list[Math.floor(r() * list.length)]!;
  const size = 5 + Math.floor(r() * 60);
  const cat: Gen[] = Array.from({ length: size }, (_, i) => ({
    ...cand(`g${String(Math.floor(r() * 1000)).padStart(3, "0")}-${i}`),
    category: pick(CATEGORIES),
    categories: [pick(CATEGORIES)],
    occasions: r() < 0.2 ? [pick(OCCASIONS)] : [],
    produce: r() < 0.3 ? [{ months: [1 + Math.floor(r() * 12)] }] : [],
    status: pick(STATUSES),
    contains: ALLERGENS.filter(() => r() < 0.1),
    unsure: ALLERGENS.filter(() => r() < 0.05),
  }));
  const diner = (): Diner => {
    const allergens = ALLERGENS.filter(() => r() < 0.15);
    if (r() < 0.25) return { allergens, taste: null };
    const entries: CookedEntry[] = [];
    const favorites: string[] = [];
    for (const c of cat) {
      const x = r();
      if (x < 0.08) entries.push(cooked(c.id, Math.floor(r() * 90), "never"));
      else if (x < 0.18) entries.push(cooked(c.id, Math.floor(r() * 90), "again"));
      else if (x < 0.24) entries.push(cooked(c.id, Math.floor(r() * 90), "meh"));
      else if (x < 0.3) entries.push(cooked(c.id, Math.floor(r() * 3)));
      if (r() < 0.05) favorites.push(c.id);
    }
    return { allergens, taste: tasteProfile(entries, favorites, NOW) };
  };
  const diners = Array.from({ length: 1 + Math.floor(r() * 4) }, diner);
  return { cat, diners, extra: diner(), count: 1 + Math.floor(r() * 30) };
}

/** The room's union of constraints on a recipe, like `recipeCompatibility`: contains, can't tell, or fine. */
function withTable(cat: readonly Gen[], diners: readonly Diner[]): Gen[] {
  const no = new Set(diners.flatMap((d) => d.allergens));
  return cat.map((c) => ({ ...c, dietary: (c.contains.some((a) => no.has(a)) ? "incompatible" : c.unsure.some((a) => no.has(a)) ? "unverified" : "compatible") as CompatibilityStatus }));
}

const tastes = (diners: readonly Diner[]) => diners.flatMap((d) => (d.taste ? [d.taste] : []));
const vetoedBy = (diners: readonly Diner[], id: string) => diners.some((d) => d.taste?.feedback.get(id) === "never");

describe("properties of §10.2 for groups", () => {
  it("1. never an allergen of anyone at the table, and never a recipe to check before a safe one", () => {
    for (let n = 0; n < CASES; n++) {
      const { cat, diners, count } = room(n);
      const plan = planRoomSuggestions(withTable(cat, diners), `room:${n}`, { day: DAY, table: tastes(diners), count });
      const no = new Set(diners.flatMap((d) => d.allergens));
      for (const p of plan.picks) {
        expect(p.candidate.contains.some((a) => no.has(a)), `case ${n}`).toBe(false);
        expect(p.candidate.status, `case ${n}`).toBe("ready");
      }
      const firstCheck = plan.picks.findIndex((p) => p.toCheck);
      if (firstCheck >= 0) expect(plan.picks.slice(firstCheck).every((p) => p.toCheck), `case ${n}`).toBe(true);
    }
  });

  it("4. a veto of anyone at the table never comes out, however small the room", () => {
    for (let n = 0; n < CASES; n++) {
      const { cat, diners, count } = room(n);
      const plan = planRoomSuggestions(withTable(cat, diners), `room:${n}`, { day: DAY, table: tastes(diners), count });
      for (const p of plan.picks) expect(vetoedBy(diners, p.candidate.id), `case ${n}: ${p.candidate.id}`).toBe(false);
    }
  });

  it("4. adding a person never brings back a recipe that was out", () => {
    for (let n = 0; n < CASES; n++) {
      const { cat, diners, extra } = room(n);
      // The whole pool, not one page: what can come out at all, before and after.
      const before = planRoomSuggestions(withTable(cat, diners), `room:${n}`, { day: DAY, table: tastes(diners), count: cat.length });
      const more = [...diners, extra];
      const after = planRoomSuggestions(withTable(cat, more), `room:${n}`, { day: DAY, table: tastes(more), count: cat.length });
      const could = new Set(ids(before.picks));
      for (const id of ids(after.picks)) expect(could.has(id), `case ${n}: ${id}`).toBe(true);
      // And a recipe to check never turns safe because someone sat down.
      const checked = new Set(ids(before.picks.filter((p) => p.toCheck)));
      for (const p of after.picks) if (checked.has(p.candidate.id)) expect(p.toCheck, `case ${n}: ${p.candidate.id}`).toBe(true);
    }
  });

  it("3. what anyone at the table just cooked waits while the other safe ones fill the page", () => {
    for (let n = 0; n < CASES; n++) {
      const { cat, diners, count } = room(n);
      const table = tastes(diners);
      const plan = planRoomSuggestions(withTable(cat, diners), `room:${n}`, { day: DAY, table, count });
      const recent = (id: string) => table.some((t) => (t.lastCooked.get(id) ?? 99) <= 2);
      const safe = plan.picks.filter((p) => !p.toCheck);
      const firstRecent = safe.findIndex((p) => recent(p.candidate.id));
      if (firstRecent >= 0) expect(safe.slice(firstRecent).every((p) => recent(p.candidate.id)), `case ${n}`).toBe(true);
    }
  });

  it("8. the same data and seed give the same page, whatever the order of the recipes", () => {
    for (let n = 0; n < CASES; n++) {
      const { cat, diners, count } = room(n);
      const rows = withTable(cat, diners);
      const r = rng(hash(`shuffle:${n}`));
      const shuffled = rows
        .map((c) => ({ c, k: r() }))
        .sort((a, b) => a.k - b.k)
        .map((x) => x.c);
      const a = planRoomSuggestions(rows, `room:${n}`, { day: DAY, table: tastes(diners), count });
      const b = planRoomSuggestions(shuffled, `room:${n}`, { day: DAY, table: tastes(diners), count });
      expect(ids(b.picks), `case ${n}`).toEqual(ids(a.picks));
    }
  });
});
