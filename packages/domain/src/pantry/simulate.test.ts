import { describe, expect, it } from "vitest";
import { makeHouse, missedTargets, SCENARIOS, type Scenario, simulateHouse, simulateScenario, type Target } from "./simulate.ts";

/**
 * The goals of docs/algoritmi/frigo.md §9.2 each scenario misses today: the reason why estimates
 * are off. The lists are exact, so that a change which makes things worse fails, and one which
 * makes them better too: then this list gets shorter, and docs/decisions.md («Frigo, passo 5 bis»)
 * is to be updated. Never change the simulation or the goals to get there, and never choose a
 * value on these seeds.
 */
const MISSED: Record<Scenario, Target[]> = {
  regular: [],
  irregular: [],
  vacation: [],
  guests: [],
  newItem: [],
  // Packages grow by 1.5–2 times: what is at home grows with them, even when they are bought only
  // after «Finito» (167%), or knowing how much is really left (about 130%).
  packageChange: ["stockGrowth"],
  noRecipes: [],
  allRecipes: [],
  threePeople: [],
  fresh: [],
};

describe("a year in made-up houses (frigo.md §9, A.8)", { timeout: 180_000 }, () => {
  it.each(Object.keys(SCENARIOS) as Scenario[])("%s: 50 fixed seeds", (scenario) => {
    const r = simulateScenario(scenario);
    expect(missedTargets(r)).toEqual(MISSED[scenario]);
    // What is at home grows at most about as much as when things are bought only after «Finito».
    // The averages between purchases run away instead (§5.3).
    expect(r.ours.stockGrowth!).toBeLessThan(r.finishedOnly.stockGrowth! * 1.1);
    expect(r.intervals.stockGrowth).toBeGreaterThan(10);
    expect(r.ours.neverStarted).toBe(0);
  });

  it("the same seed gives the same year, another seed another one", () => {
    const year = (seed: number) => simulateHouse(makeHouse("regular", seed), seed, "ours");
    expect(year(1)).toEqual(year(1));
    expect(year(1)).not.toEqual(year(2));
  });
});
