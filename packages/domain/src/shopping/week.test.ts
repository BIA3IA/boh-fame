import { describe, expect, it } from "vitest";
import { computeQuote, type EngineLine } from "../cost/engine.ts";
import { input, line, recipe } from "../cost/fixtures.ts";
import { buildListItems } from "../lists/build.ts";
import { type ExistingItem, planRecalculation } from "../lists/diff.ts";
import { scaleFactor } from "../scaling.ts";
import {
  calendarChanges,
  type CalendarNow,
  chooseMeals,
  comparesWithCalendar,
  freeEntriesOf,
  isToBuy,
  type ListedRecipe,
  mealTarget,
  mergeDays,
  relink,
  shoppingRangeProblem,
  type ShoppingMeal,
  updatedFromCalendar,
} from "./week.ts";

/**
 * docs/algoritmi/spesa.md §3.5 and §9.1 (S1, S2), docs/algoritmi/calendario.md §8. Recipes and
 * amounts are invented to explain. Week of Monday 21 December 2026; «today» is Sunday 20.
 */
const TODAY = "2026-12-20";
const NONE: ReadonlySet<string> = new Set();

interface Card {
  id: string;
  title: string;
  servings: string;
  lines: EngineLine[];
}

const CARBONARA: Card = {
  id: "r-carbonara",
  title: "Carbonara",
  servings: "2",
  lines: [
    line("spaghetti", "spaghetti", "200", "g"),
    line("guanciale", "guanciale", "150", "g"),
    line("uova", "uova", "2", "piece"),
    line("pecorino", "pecorino", "60", "g"),
    line("pepe nero", "pepe", null, null),
  ],
};
const AMATRICIANA: Card = {
  id: "r-amatriciana",
  title: "Amatriciana",
  servings: "2",
  lines: [line("spaghetti", "spaghetti", "200", "g"), line("guanciale", "guanciale", "100", "g"), line("pecorino", "pecorino", "40", "g"), line("pomodori pelati", "pelati", "400", "g")],
};
const FRITTATA: Card = {
  id: "r-frittata",
  title: "Frittata di cipolle",
  servings: "4",
  lines: [line("uova", "uova", "8", "piece"), line("cipolle", "cipolle", "300", "g"), line("pecorino", "pecorino", "60", "g"), line("sale fino", "sale", null, null)],
};
const CARDS = new Map([CARBONARA, AMATRICIANA, FRITTATA].map((c) => [`${c.id}@1`, c]));

function meal(id: string, date: string, slot: ShoppingMeal["slot"], card: Card | null, servings: number | null, extra: Partial<ShoppingMeal> = {}): ShoppingMeal {
  return {
    id,
    date,
    slot,
    position: 0,
    kind: card ? "recipe" : "free",
    title: card?.title ?? "pizza fuori",
    servings,
    version: 1,
    recipe: card ? { id: card.id, versionId: `${card.id}@1`, title: card.title, yield: { kind: "servings", value: card.servings } } : null,
    unavailable: null,
    cooked: false,
    skipped: false,
    ...extra,
  };
}

const monday = meal("m-mon", "2026-12-21", "dinner", CARBONARA, 2);
const wednesday = meal("m-wed", "2026-12-23", "dinner", AMATRICIANA, 4);
const friday = meal("m-fri", "2026-12-25", "lunch", FRITTATA, 2);
const saturday = meal("m-sat", "2026-12-26", "dinner", null, null);
const WEEK = [monday, wednesday, friday, saturday];
const DAYS = ["2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25", "2026-12-26"];

/** The needs of some meals, as the list computes them. */
function needs(meals: ShoppingMeal[], confirmations: Parameters<typeof input>[0]["confirmations"] = []) {
  const chosen = chooseMeals(meals, { inThisList: NONE, listedElsewhere: NONE, include: NONE }).take;
  return computeQuote(
    input({
      confirmations,
      recipes: chosen.map((m) => {
        const card = CARDS.get(m.recipe.versionId)!;
        const target = mealTarget(m.servings, m.recipe.yield);
        const scale = target ? scaleFactor({ raw: null, ...m.recipe.yield }, target)!.toString() : "1";
        return recipe(card.lines, scale, { recipeVersionId: m.recipe.versionId });
      }),
    }),
  ).requirements;
}

const amounts = (reqs: ReturnType<typeof needs>) => Object.fromEntries(reqs.map((r) => [r.name, r.required === null ? null : `${r.required} ${r.baseUnit}`]));

describe("S1: a week of meals becomes the needs of the table (spesa.md §3.5)", () => {
  it("scales each meal by its own people and sums the same food", () => {
    expect(amounts(needs(WEEK))).toEqual({
      spaghetti: "600 g",
      guanciale: "350 g",
      uova: "6 piece",
      pecorino: "170 g",
      "pomodori pelati": "800 g",
      cipolle: "150 g",
      "pepe nero": null,
      "sale fino": null,
    });
  });

  it("puts «pizza fuori» in «Non nella spesa», never in the needs", () => {
    expect(freeEntriesOf(WEEK)).toEqual([{ id: "m-sat", date: "2026-12-26", slot: "dinner", title: "pizza fuori", reason: "free" }]);
  });

  it("moving a meal inside the days, or the order of the meals, does not change the needs", () => {
    const moved = [saturday, friday, { ...monday, date: "2026-12-24", slot: "lunch" as const }, wednesday];
    expect(amounts(needs(moved))).toEqual(amounts(needs(WEEK)));
  });
});

describe("S2: the same recipe in two meals (spesa.md §9.1)", () => {
  const thursday = meal("m-thu", "2026-12-24", "dinner", CARBONARA, 3);

  it("counts them as two meals: 500 g of spaghetti in one row, scale 2,5", () => {
    const reqs = needs([monday, thursday]);
    const spaghetti = reqs.filter((r) => r.name === "spaghetti");
    expect(spaghetti).toHaveLength(1);
    expect(spaghetti[0]).toMatchObject({ required: "500", baseUnit: "g", scale: "2.5" });
  });

  it("asks again about the pepper: «ne ho abbastanza» was said for scale 1", () => {
    const [pepper] = needs([monday]).filter((r) => r.name === "pepe nero");
    const said = [{ requirementId: pepper!.requirementId, kind: "sufficient" as const, requiredQuantity: null, scale: pepper!.scale }];
    const status = (reqs: ReturnType<typeof needs>) => reqs.find((r) => r.name === "pepe nero")!.status;
    expect(pepper!.scale).toBe("1");
    expect(status(needs([monday], said))).toBe("available");
    expect(status(needs([monday, thursday], said))).toBe("to_confirm");
  });
});

describe("mealTarget: the people of a meal as a yield", () => {
  it("is the original amounts for the same people, or when the yield is not in people", () => {
    expect(mealTarget(2, { kind: "servings", value: "2" })).toBeNull();
    expect(mealTarget(2, { kind: "servings", value: "2.000" })).toBeNull();
    expect(mealTarget(3, { kind: "servings", value: "2" })).toEqual({ kind: "servings", value: "3" });
    expect(mealTarget(3, { kind: "pieces", value: "12" })).toBeNull();
    expect(mealTarget(3, { kind: "unknown", value: null })).toBeNull();
    expect(mealTarget(null, { kind: "servings", value: "2" })).toBeNull();
  });
});

describe("chooseMeals: what goes in (calendario.md §8.1)", () => {
  it("leaves out a meal in another open list unless asked, and skips the ones already here", () => {
    const base = { inThisList: new Set(["m-mon"]), listedElsewhere: new Set(["m-wed"]) };
    const out = chooseMeals(WEEK, { ...base, include: NONE });
    expect(out.take.map((m) => m.id)).toEqual(["m-fri"]);
    expect(out.leaveOut.map((m) => m.id)).toEqual(["m-wed"]);
    expect(out.already.map((m) => m.id)).toEqual(["m-mon"]);
    const asked = chooseMeals(WEEK, { ...base, include: new Set(["m-wed"]) });
    expect(asked.take.map((m) => m.id)).toEqual(["m-wed", "m-fri"]);
    expect(asked.leaveOut).toEqual([]);
    expect(asked.listed.map((m) => m.id)).toEqual(["m-wed"]);
  });

  it("leaves out what was taken out by hand, and remembers it", () => {
    const out = chooseMeals(WEEK, { inThisList: NONE, listedElsewhere: new Set(["m-wed"]), include: new Set(["m-wed"]), exclude: new Set(["m-mon", "m-wed"]) });
    expect(out.take.map((m) => m.id)).toEqual(["m-fri"]);
    expect(out.leaveOut.map((m) => m.id)).toEqual(["m-mon", "m-wed"]);
  });

  it("does not buy for what was already cooked, nor for what was skipped", () => {
    const [mon, wed, fri] = WEEK as [ShoppingMeal, ShoppingMeal, ShoppingMeal];
    const done = [{ ...mon, cooked: true }, { ...wed, skipped: true }, fri];
    const out = chooseMeals(done, { inThisList: NONE, listedElsewhere: NONE, include: new Set([mon.id, wed.id]) });
    expect(out.take.map((m) => m.id)).toEqual(["m-fri"]);
    expect([out.leaveOut, out.already, out.listed]).toEqual([[], [], []]);
  });

  it("puts recipes one can't read, leftovers and kinds it does not know in «Non nella spesa»", () => {
    const odd = [
      { ...monday, id: "gone", recipe: null, unavailable: "gone" as const },
      { ...monday, id: "private", recipe: null, unavailable: "not_shared" as const },
      { ...monday, id: "left", kind: "leftovers", recipe: null },
      { ...monday, id: "later", kind: "undecided", title: "Da decidere", recipe: null, servings: null },
      // Even one that carries a recipe: this version does not know what it means.
      { ...monday, id: "future", kind: "something_new" },
    ];
    expect(odd.some(isToBuy)).toBe(false);
    expect(chooseMeals(odd, { inThisList: NONE, listedElsewhere: NONE, include: NONE }).take).toEqual([]);
    expect(Object.fromEntries(freeEntriesOf(odd).map((e) => [e.id, e.reason]))).toEqual({ gone: "gone", private: "not_shared", left: "other", later: "other", future: "other" });
  });
});

describe("leftovers in the shopping (calendario.md §5)", () => {
  const left = { ...monday, id: "left", kind: "leftovers", title: "Avanzi di Carbonara", recipe: null };
  it("are not «Non nella spesa» while their meal is bought for them too, and are once it isn't", () => {
    const linked = { ...left, cookedWith: monday.id };
    expect(freeEntriesOf([monday, linked])).toEqual([]);
    expect(freeEntriesOf([monday, left]).map((e) => e.id)).toEqual(["left"]);
    expect(isToBuy(linked)).toBe(false);
  });
  it("are, when their meal is of another day of shopping or its recipe can't be read, unless the list has it", () => {
    const linked = { ...left, cookedWith: monday.id };
    expect(freeEntriesOf([linked]).map((e) => e.id)).toEqual(["left"]);
    expect(freeEntriesOf([{ ...monday, recipe: null, unavailable: "gone" as const }, linked]).map((e) => e.id).sort()).toEqual(["left", monday.id].sort());
    expect(freeEntriesOf([linked], new Set([monday.id]))).toEqual([]);
  });
});

type Input = { recipeVersionId: string; targetYield: { kind: "servings"; value: string } | null };
const listed = (m: ShoppingMeal): ListedRecipe<Input> => ({
  title: m.recipe!.title,
  recipeId: m.recipe!.id,
  yield: m.recipe!.yield,
  input: { recipeVersionId: m.recipe!.versionId, targetYield: mealTarget(m.servings, m.recipe!.yield) },
  meal: { id: m.id, version: m.version, servings: m.servings },
});
const LIST = [monday, wednesday, friday].map(listed);
const PLAN = { days: DAYS, excludedMealIds: [] as string[] };
const now = (meals: ShoppingMeal[], extra: Partial<CalendarNow> = {}): CalendarNow => ({ meals, listedElsewhere: NONE, today: TODAY, ...extra });
const changes = (meals: ShoppingMeal[], extra: Partial<CalendarNow> = {}, plan = PLAN) => calendarChanges(LIST, plan, now(meals, extra));
const next = (meals: ShoppingMeal[], extra: Partial<CalendarNow> = {}, plan = PLAN) => updatedFromCalendar(LIST, plan, now(meals, extra));

describe("the calendar changed after the list: every row of the table (calendario.md §8.3)", () => {
  const thursday = meal("m-thu", "2026-12-24", "dinner", CARBONARA, 3);
  const silent = (meals: ShoppingMeal[], extra: Partial<CalendarNow> = {}, plan = PLAN) => {
    expect(changes(meals, extra, plan)).toEqual([]);
    // What the page does not tell, the update does not do either.
    expect(next(meals, extra, plan)).toEqual(LIST.map((row) => ({ from: "list", row })));
  };

  it("says nothing when nothing changed", () => silent(WEEK));

  it("a new meal in the days: «1 pasto nuovo (giovedì cena)»", () => {
    expect(changes([...WEEK, thursday])).toEqual([{ kind: "added", meal: { id: "m-thu", date: "2026-12-24", slot: "dinner", title: "Carbonara" } }]);
    expect(next([...WEEK, thursday]).at(-1)).toEqual({
      from: "calendar",
      input: { recipeVersionId: "r-carbonara@1", targetYield: { kind: "servings", value: "3" } },
      meal: { id: "m-thu", version: 1, servings: 3 },
    });
  });

  it("a new meal outside the days, on a day already past, or in another open list is not news", () => {
    silent([...WEEK, { ...thursday, date: "2026-12-27" }]);
    silent([...WEEK, thursday], { today: "2026-12-25" });
    silent([...WEEK, thursday], { listedElsewhere: new Set(["m-thu"]) });
  });

  it("a meal taken away, deleted for good, or moved out of the days: «1 pasto tolto»", () => {
    expect(changes([monday, friday, saturday])).toEqual([{ kind: "removed", meal: { id: null, date: null, slot: null, title: "Amatriciana" } }]);
    expect(next([monday, friday, saturday])).toHaveLength(2);
    const forGood = LIST.map((r) => (r.meal!.id === "m-wed" ? { ...r, meal: { ...r.meal!, id: null } } : r));
    expect(calendarChanges(forGood, PLAN, now(WEEK)).map((c) => c.kind)).toContain("removed");
    expect(changes([monday, { ...wednesday, date: "2026-12-28" }, friday])).toEqual([{ kind: "removed", meal: { id: "m-wed", date: "2026-12-28", slot: "dinner", title: "Amatriciana" } }]);
  });

  it("a meal put back to decide has nothing to buy: taken away", () => {
    expect(changes([monday, { ...wednesday, kind: "undecided", recipe: null, title: "Da decidere" }, friday])).toMatchObject([{ kind: "removed", meal: { title: "Amatriciana" } }]);
  });

  it("a meal left out on purpose: nothing", () => silent([...WEEK, thursday], {}, { ...PLAN, excludedMealIds: ["m-thu"] }));

  it("a recipe deleted or no longer shared: nothing, the rows stay", () => {
    silent([monday, { ...wednesday, recipe: null, unavailable: "not_shared" }, friday]);
    silent([monday, { ...wednesday, recipe: null, unavailable: "gone", servings: 6 }, friday]);
  });

  it("other people: «Amatriciana: da 4 a 3 persone»", () => {
    const three = { ...wednesday, servings: 3, version: 2 };
    expect(changes([monday, three, friday])).toEqual([{ kind: "servings", meal: { id: "m-wed", date: "2026-12-23", slot: "dinner", title: "Amatriciana" }, before: 4, after: 3 }]);
    expect(next([monday, three, friday])[1]).toEqual({ from: "servings", row: LIST[1], targetYield: { kind: "servings", value: "3" }, meal: { id: "m-wed", version: 2, servings: 3 } });
  });

  it("other people of a recipe whose yield is not in people: nothing to recompute", () => {
    const tray = { ...listed(wednesday), yield: { kind: "pieces" as const, value: "12" } };
    expect(calendarChanges([tray], PLAN, now([{ ...wednesday, servings: 3 }]))).toEqual([]);
  });

  it("another recipe in the meal: «Mercoledì: Amatriciana diventa Carbonara»", () => {
    const swapped = { ...wednesday, recipe: monday.recipe, title: "Carbonara", version: 2 };
    expect(changes([monday, swapped, friday])).toEqual([{ kind: "recipe", meal: { id: "m-wed", date: "2026-12-23", slot: "dinner", title: "Carbonara" }, before: "Amatriciana" }]);
    expect(next([monday, swapped, friday])[1]).toMatchObject({ from: "calendar", input: { recipeVersionId: "r-carbonara@1", targetYield: { value: "4" } }, meal: { id: "m-wed", version: 2 } });
  });

  it("a meal moved inside the days, a note, a comment, a new version of the recipe: nothing", () => {
    silent([{ ...monday, date: "2026-12-22", slot: "lunch", version: 2 }, wednesday, friday]);
    silent([{ ...monday, version: 5 }, wednesday, friday]);
    silent([{ ...monday, recipe: { ...monday.recipe!, versionId: "r-carbonara@2" } }, wednesday, friday]);
  });

  it("recipes added by hand are never touched", () => {
    const byHand = { ...listed(monday), meal: null };
    expect(calendarChanges([byHand], PLAN, now([]))).toEqual([]);
    expect(updatedFromCalendar([byHand], PLAN, now([]))).toEqual([{ from: "list", row: byHand }]);
  });

  it("a meal already past is history: other people, another recipe, nothing", () => {
    silent([{ ...monday, servings: 5, version: 2 }, wednesday, friday], { today: "2026-12-22" });
    silent([{ ...monday, recipe: wednesday.recipe, version: 2 }, wednesday, friday], { today: "2026-12-22" });
    // Today's dinner is still to cook.
    expect(changes([{ ...monday, servings: 5 }, wednesday, friday], { today: "2026-12-21" })).toHaveLength(1);
  });

  it("cooked before its day is over, or skipped: nothing by itself, like one gone by (§9.1, §9.3)", () => {
    silent([{ ...monday, cooked: true, servings: 5, version: 2 }, wednesday, friday]);
    silent([{ ...monday, skipped: true, version: 2 }, wednesday, friday]);
    // Cooked or skipped before the list knew it: not a new meal to buy for.
    silent([...WEEK, { ...thursday, cooked: true }]);
    silent([...WEEK, { ...thursday, skipped: true }]);
  });

  it("stops comparing when the calendar of those days can't change any more", () => {
    expect(comparesWithCalendar(DAYS, "2027-01-09")).toBe(true);
    expect(comparesWithCalendar(DAYS, "2027-01-10")).toBe(false);
    expect(comparesWithCalendar([], TODAY)).toBe(false);
  });
});

describe("relink: recipes a version of before the calendar wrote without their meal", () => {
  const thursday = meal("m-thu", "2026-12-24", "dinner", CARBONARA, 2);
  const lost = (m: ShoppingMeal) => ({ ...listed(m), meal: null, lost: true });
  const run = (rows: ListedRecipe<Input>[], meals: ShoppingMeal[], answer?: string[], extra: Partial<CalendarNow> = {}) => {
    const r = relink(rows, PLAN, now(meals, extra), answer && new Set(answer));
    return r && { meals: r.rows.map((x) => x.meal?.id ?? null), unclear: [...r.unclear] };
  };

  it("one way only: every recipe has its meal again, past ones too, and nothing is new", () => {
    expect(run([monday, wednesday, friday].map(lost), WEEK, undefined, { today: "2026-12-24" })).toEqual({ meals: ["m-mon", "m-wed", "m-fri"], unclear: [] });
    const { rows } = relink([monday, wednesday, friday].map(lost), PLAN, now(WEEK))!;
    expect(calendarChanges(rows, PLAN, now(WEEK))).toEqual([]);
  });

  it("two meals of the same recipe for the same people are the same thing", () => {
    expect(run([lost(monday), lost(thursday)], [monday, thursday])).toEqual({ meals: ["m-mon", "m-thu"], unclear: [] });
  });

  it("the people tell two meals apart; a different number for the only meal left is still told", () => {
    const five = { ...thursday, servings: 5 };
    expect(run([lost(five), lost(monday)], [monday, five])).toEqual({ meals: ["m-thu", "m-mon"], unclear: [] });
    const { rows } = relink([lost(monday)], PLAN, now([{ ...monday, servings: 3 }]))!;
    expect(calendarChanges(rows, PLAN, now([{ ...monday, servings: 3 }]))).toMatchObject([{ kind: "servings", before: 2, after: 3 }]);
  });

  it("more ways: it asks, and until then nothing is added", () => {
    expect(run([lost(monday)], [monday, thursday])).toEqual({ meals: [null], unclear: ["m-mon", "m-thu"] });
    const state = now([monday, thursday], { unclear: new Set(["m-mon", "m-thu"]) });
    expect(calendarChanges([lost(monday)], PLAN, state).map((c) => c.kind)).toEqual(["unclear", "unclear"]);
    expect(updatedFromCalendar([lost(monday)], PLAN, state)).toHaveLength(1);
  });

  it("the answer settles it: those said to be there, and no more than the recipes", () => {
    expect(run([lost(monday)], [monday, thursday], ["m-thu"])).toEqual({ meals: ["m-thu"], unclear: [] });
    expect(run([lost(monday)], [monday, thursday], [])).toEqual({ meals: [null], unclear: [] });
    expect(run([lost(monday)], [monday, thursday], ["m-mon", "m-thu"])).toBeNull();
  });

  it("an answer about one recipe doesn't undo the others, found by themselves", () => {
    const rows = [monday, wednesday, friday].map(lost);
    const meals = [...WEEK, thursday];
    expect(run(rows, meals)).toEqual({ meals: [null, "m-wed", "m-fri"], unclear: ["m-mon", "m-thu"] });
    for (const answer of [[], ["m-mon"], ["m-thu"]]) {
      const after: ListedRecipe<Input>[] = relink<ListedRecipe<Input>>(rows, PLAN, now(meals), new Set(answer))!.rows;
      expect(after.map((x) => x.meal?.id ?? null)).toEqual([answer[0] ?? null, "m-wed", "m-fri"]);
      // Only the meals of the unclear recipe not said to be there go in.
      const settled = after.map((r) => ({ ...r, lost: false }));
      expect(updatedFromCalendar(settled, PLAN, now(meals))).toHaveLength(answer.length ? 4 : 5);
    }
  });

  it("leaves alone recipes added by hand, meals left out on purpose or in another list", () => {
    const byHand = { ...listed(monday), meal: null };
    expect(run([byHand], [monday])).toEqual({ meals: [null], unclear: [] });
    expect(run([lost(monday)], [monday], undefined, { listedElsewhere: new Set(["m-mon"]) })).toEqual({ meals: [null], unclear: [] });
    expect(relink([lost(monday)], { ...PLAN, excludedMealIds: ["m-mon"] }, now([monday]))!.rows[0]!.meal).toBeNull();
  });
});

describe("the days of a list", () => {
  it("go from today on, in order, at most fourteen at a time", () => {
    expect(shoppingRangeProblem(TODAY, TODAY, TODAY)).toBeNull();
    expect(shoppingRangeProblem("2026-12-19", TODAY, TODAY)).toBe("past");
    expect(shoppingRangeProblem("2026-12-22", "2026-12-21", TODAY)).toBe("order");
    expect(shoppingRangeProblem(TODAY, "2027-01-02", TODAY)).toBeNull();
    expect(shoppingRangeProblem(TODAY, "2027-01-03", TODAY)).toBe("too_long");
  });

  it("sum, without repeating, up to twenty-eight", () => {
    expect(mergeDays(["2026-12-21"], ["2026-12-20", "2026-12-21"])).toEqual(["2026-12-20", "2026-12-21"]);
    const days = Array.from({ length: 28 }, (_, i) => `2027-01-${String(i + 1).padStart(2, "0")}`);
    expect(mergeDays(days, [])).toHaveLength(28);
    expect(mergeDays(days, ["2027-01-29"])).toBeNull();
  });
});

describe("rows of a recipe that no longer exists (planRecalculation)", () => {
  const rows = (cards: Card[]): ExistingItem[] =>
    buildListItems(
      { requirements: computeQuote(input({ recipes: cards.map((c) => recipe(c.lines)) })).requirements, purchaseLines: [], missingUnresolved: [] },
      { lineRecipe: new Map(cards.flatMap((c) => c.lines.map((l) => [l.lineId, { recipeId: c.id, title: c.title }] as const))), departmentOfIngredient: () => "altro", hasStore: false },
    ).items.map((content) => ({ id: content.name, origin: "recipe", content, checked: false, state: "needed", topUp: null }));

  it("stay as they were, while the others follow the recipes", () => {
    const before = rows([CARBONARA, FRITTATA]);
    const proposed = rows([FRITTATA]).map((r) => r.content!);
    const frozen = new Set(before.filter((r) => r.content!.recipes.some((x) => x.recipeId === CARBONARA.id)).map((r) => r.id));
    expect(planRecalculation(before, proposed, { frozen }).ops).toEqual([]);
    expect(planRecalculation(before, proposed).ops.length).toBeGreaterThan(0);
  });

  it("grow when the recipes still there need more than the row has", () => {
    const [eggs] = rows([FRITTATA]).filter((r) => r.id === "uova");
    const more = { ...eggs!.content!, required: { value: "12", unit: "piece" as const }, missing: { value: "12", unit: "piece" as const } };
    expect(planRecalculation([eggs!], [more], { frozen: new Set(["uova"]) }).ops).toEqual([{ op: "update", itemId: "uova", item: more }]);
  });
});
