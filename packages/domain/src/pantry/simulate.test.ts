import { describe, expect, it } from "vitest";
import { makeHouse, missedTargets, SCENARIOS, type Scenario, simulateHouse, simulateScenario, type Target } from "./simulate.ts";

/**
 * The goals of docs/algoritmi/frigo.md §9.2 each scenario misses today: the reason why estimates
 * are off. The lists are exact, so that a change which makes things worse fails, and one which
 * makes them better too: then this list gets shorter, and docs/decisions.md («Frigo, passo 5») is
 * to be updated. Estimates may be turned on when every list is empty. Never change the simulation
 * or the goals to get there.
 */
const MISSED: Record<Scenario, Target[]> = {
  regular: ["falseAlarmsRecipes", "questionsPerWeek", "usefulQuestions"],
  irregular: ["unwarnedShare", "falseAlarmsRecipes", "falseAlarmsOthers", "stockGrowth", "dateError", "honestHigh", "questionsPerWeek", "usefulQuestions"],
  vacation: ["unwarnedShare", "falseAlarmsOthers", "questionsPerWeek", "usefulQuestions"],
  guests: ["unwarnedShare", "falseAlarmsRecipes", "questionsPerWeek", "usefulQuestions"],
  newItem: ["falseAlarmsRecipes", "questionsPerWeek", "usefulQuestions"],
  packageChange: ["falseAlarmsRecipes", "falseAlarmsOthers", "questionsPerWeek", "usefulQuestions"],
  noRecipes: ["falseAlarmsOthers", "questionsPerWeek", "usefulQuestions"],
  allRecipes: ["unwarnedShare", "falseAlarmsRecipes", "stockGrowth", "questionsPerWeek", "usefulQuestions"],
  threePeople: ["falseAlarmsRecipes", "falseAlarmsOthers", "questionsPerWeek", "usefulQuestions"],
  fresh: ["unwarnedShare", "falseAlarmsRecipes", "stockGrowth", "questionsPerWeek", "usefulQuestions"],
};

describe("a year in made-up houses (frigo.md §9, A.8)", { timeout: 60_000 }, () => {
  it.each(Object.keys(SCENARIOS) as Scenario[])("%s: 50 fixed seeds", (scenario) => {
    const r = simulateScenario(scenario);
    expect(missedTargets(r)).toEqual(MISSED[scenario]);
    // What does hold everywhere: far fewer surprises than waiting for «Finito», and no runaway
    // stock, unlike the averages between purchases (§5.3).
    expect(r.ours.unwarned).toBeLessThan(r.finishedOnly.unwarned / 2);
    expect(r.intervals.stockGrowth).toBeGreaterThan(10);
    expect(r.ours.neverStarted).toBe(0);
  });

  it("the same seed gives the same year, another seed another one", () => {
    const year = (seed: number) => simulateHouse(makeHouse("regular", seed), seed, "ours");
    expect(year(1)).toEqual(year(1));
    expect(year(1)).not.toEqual(year(2));
  });
});
