import { describe, expect, it } from "vitest";
import { ALLERGEN_LABELS, type Allergen } from "@boh/contracts";
import { compatibilityNotes, recipeCompatibility, sameConstraints, unionConstraints, violatesDiet, type CompatibilityLine } from "./constraints.ts";
import { deriveRoundResults, memberProgress, outcomeOf, selectableIds, type RoundVote, type VoteValue } from "./results.ts";

describe("fixture F (spec §25.6): three included members A, B, C", () => {
  const cases: Array<[Array<VoteValue | null>, string, boolean, number]> = [
    [["yes", "yes", null], "pending", false, 1],
    [["yes", "yes", "yes"], "unanimous", true, 0],
    [["yes", "maybe", "maybe"], "compromise", true, 0],
    [["maybe", "maybe", "maybe"], "shared_indecision", false, 0],
    [["yes", "no", "yes"], "not_shared", false, 0],
    [["no", null, "yes"], "not_shared", false, 1],
  ];
  it.each(cases)("%j → %s (selectable %s, missing %i)", (votes, outcome, selectable, missing) => {
    const r = outcomeOf(votes);
    expect(r.outcome).toBe(outcome);
    expect(r.selectable).toBe(selectable);
    expect(r.missing).toBe(missing);
  });

  it("AC-37: two yes and an absent member never make an agreement", () => {
    const r = outcomeOf(["yes", "yes", null]);
    expect(r.yes).toBe(2);
    expect(r.outcome).not.toBe("unanimous");
    expect(r.selectable).toBe(false);
  });

  it("a compromise needs at least one maybe and one yes; no members means pending", () => {
    expect(outcomeOf(["yes", "maybe"]).outcome).toBe("compromise");
    expect(outcomeOf([]).outcome).toBe("pending");
    expect(outcomeOf([]).selectable).toBe(false);
  });
});

describe("deriveRoundResults", () => {
  const members = ["A", "B", "C"];
  const cand = (id: string, position: number, comparableCents: number | null = null, totalMinutes: number | null = null) => ({ id, position, comparableCents, totalMinutes });
  const votes = (candidateId: string, values: Array<VoteValue | null>): RoundVote[] =>
    values.flatMap((value, i) => (value ? [{ memberId: members[i]!, candidateId, value }] : []));

  it("orders by category, then more yes, then cost, then time, then round order", () => {
    const candidates = [cand("p1", 0, 900, 20), cand("p2", 1, 700, 40), cand("p3", 2, null, 10), cand("p4", 3, 700, 30), cand("p5", 4)];
    const all = [
      ...votes("p1", ["yes", "maybe", "maybe"]), // compromise, 1 yes
      ...votes("p2", ["yes", "yes", "maybe"]), // compromise, 2 yes, 7 €
      ...votes("p3", ["yes", "yes", "yes"]), // unanimous
      ...votes("p4", ["yes", "yes", "maybe"]), // compromise, 2 yes, 7 €, faster
      ...votes("p5", ["no", null, null]), // veto
    ];
    const results = deriveRoundResults(candidates, members, all);
    expect(results.map((r) => r.candidateId)).toEqual(["p3", "p4", "p2", "p1", "p5"]);
    expect(results.map((r) => r.rank)).toEqual([1, 2, 3, 4, 5]);
    expect(selectableIds(results)).toEqual(["p3", "p4", "p2", "p1"]);
  });

  it("ignores votes of members outside the frozen quorum (a late joiner never counts)", () => {
    const results = deriveRoundResults([cand("p1", 0)], ["A", "B"], [
      { memberId: "A", candidateId: "p1", value: "yes" },
      { memberId: "B", candidateId: "p1", value: "yes" },
      { memberId: "LATE", candidateId: "p1", value: "no" },
    ]);
    expect(results[0]!.outcome).toBe("unanimous");
    expect(results[0]!.no).toBe(0);
  });

  it("a disconnected member keeps the quorum: their ballot stays missing, never yes", () => {
    const results = deriveRoundResults([cand("p1", 0)], members, votes("p1", ["yes", "yes", null]));
    expect(results[0]!.outcome).toBe("pending");
    expect(results[0]!.missing).toBe(1);
  });

  it("memberProgress counts ballots per member without exposing values", () => {
    const p = memberProgress(members, ["p1", "p2"], [...votes("p1", ["yes", "no", null]), ...votes("p2", ["maybe", null, null])]);
    expect(p).toEqual([
      { memberId: "A", voted: 2, total: 2 },
      { memberId: "B", voted: 1, total: 2 },
      { memberId: "C", voted: 0, total: 2 },
    ]);
    expect(JSON.stringify(p)).not.toMatch(/yes|no|maybe/);
  });
});

describe("room constraints (spec §9.7, §14.2)", () => {
  const line = (name: string, extra: Partial<CompatibilityLine> = {}): CompatibilityLine => ({
    ingredientId: `id-${name}`,
    ingredientKey: name,
    name,
    optional: false,
    alternativeGroup: null,
    ...extra,
  });

  it("union keeps the strictest diet and every exclusion, order-independent", () => {
    const u = unionConstraints([
      { diet: "vegetariano", excludedIngredientIds: ["b"] },
      { diet: "vegano", excludedIngredientIds: ["a", "b"] },
      { diet: null, excludedIngredientIds: [] },
    ]);
    expect(u).toEqual({ diet: "vegano", excludedIngredientIds: ["a", "b"], allergens: [] });
    expect(sameConstraints({ diet: null, excludedIngredientIds: ["b", "a"] }, { diet: null, excludedIngredientIds: ["a", "b"] })).toBe(true);
    expect(sameConstraints({ diet: null, excludedIngredientIds: [] }, { diet: "vegetariano", excludedIngredientIds: [] })).toBe(false);
  });

  it("a required excluded ingredient makes the recipe incompatible", () => {
    const r = recipeCompatibility({ attributes: [], lines: [line("spaghetti"), line("guanciale")] }, { diet: null, excludedIngredientIds: ["id-guanciale"] });
    expect(r.status).toBe("incompatible");
    expect(r.notes[0]).toContain("guanciale");
  });

  it("optional or alternative hits, unknown ingredients and undeclared diets are only 'to check'", () => {
    const c = { diet: null, excludedIngredientIds: ["id-parmigiano"] };
    expect(recipeCompatibility({ attributes: [], lines: [line("pasta"), line("parmigiano", { optional: true })] }, c).status).toBe("unverified");
    expect(recipeCompatibility({ attributes: [], lines: [line("pasta"), line("boh", { ingredientId: null, ingredientKey: null })] }, c).status).toBe("unverified");
    expect(recipeCompatibility({ attributes: [], lines: [line("pasta"), line("zucchina")] }, { diet: "vegetariano", excludedIngredientIds: [] }).status).toBe("unverified");
    expect(recipeCompatibility({ attributes: ["vegetariano"], lines: [line("pasta"), line("zucchina")] }, { diet: "vegetariano", excludedIngredientIds: [] }).status).toBe("compatible");
    expect(recipeCompatibility({ attributes: [], lines: [line("pasta")] }, { diet: null, excludedIngredientIds: [] }).status).toBe("compatible");
  });

  it("diets: meat and fish are never vegetarian; dairy, eggs and honey are not vegan (yeast is)", () => {
    expect(violatesDiet("guanciale", "vegetariano")).toBe(true);
    // Step 7: meats of the map, and foods that are not meat for the shop but are not vegetarian.
    expect(violatesDiet("bresaola", "vegetariano")).toBe(true);
    expect(violatesDiet("brodo-carne", "vegetariano")).toBe(true);
    expect(violatesDiet("tortellini", "vegetariano")).toBe(true);
    expect(violatesDiet("dado", "vegetariano")).toBe(false);
    expect(violatesDiet("parmigiano", "vegetariano")).toBe(false);
    expect(violatesDiet("parmigiano", "vegano")).toBe(true);
    expect(violatesDiet("miele", "vegano")).toBe(true);
    expect(violatesDiet("lievito-birra-fresco", "vegano")).toBe(false);
    const carbonara = { attributes: ["vegetariano"], lines: [line("spaghetti"), line("guanciale"), line("uovo")] };
    expect(recipeCompatibility(carbonara, { diet: "vegetariano", excludedIngredientIds: [] }).status).toBe("incompatible");
  });

  it("allergens: a required ingredient with the allergen is incompatible and named in `contains`", () => {
    const c = { diet: null, excludedIngredientIds: [], allergens: ["latte" as const] };
    const r = recipeCompatibility({ attributes: [], lines: [line("spaghetti", { allergens: ["glutine"] }), line("parmigiano", { allergens: ["latte"] })] }, c);
    expect(r.status).toBe("incompatible");
    expect(r.contains).toEqual(["latte e derivati"]);
    expect(r.notes[0]).toBe("Contiene «parmigiano» (latte e derivati).");
    const ok = recipeCompatibility({ attributes: [], lines: [line("spaghetti", { allergens: ["glutine"] }), line("olio", { allergens: [] })] }, c);
    expect(ok).toEqual({ status: "compatible", notes: [], contains: [], unrecognised: [] });
  });

  it("names every unrecognised line once, also next to a certain «no», and only when there is something to check", () => {
    const c = { diet: null, excludedIngredientIds: [], allergens: ["latte" as const] };
    const unknown = (name: string) => line(name, { ingredientId: null, ingredientKey: null });
    const lines = [unknown("shichimi"), unknown("shichimi"), unknown("garam masala")];
    const r = recipeCompatibility({ attributes: [], lines }, c);
    expect(r).toMatchObject({ status: "unverified", unrecognised: ["shichimi", "garam masala"] });
    expect(recipeCompatibility({ attributes: [], lines: [line("parmigiano", { allergens: ["latte"] }), ...lines] }, c)).toMatchObject({ status: "incompatible", unrecognised: ["shichimi", "garam masala"] });
    expect(recipeCompatibility({ attributes: [], lines }, { diet: null, excludedIngredientIds: [] })).toMatchObject({ status: "compatible", unrecognised: [] });
  });

  it("a room reads the names as one sentence, a long list cut with its count", () => {
    const base = { status: "unverified" as const, notes: ["Altro."], contains: [] };
    expect(compatibilityNotes({ ...base, unrecognised: [] })).toEqual(["Altro."]);
    expect(compatibilityNotes({ ...base, unrecognised: ["a"] })).toEqual(["Non riconosciamo un ingrediente: «a».", "Altro."]);
    expect(compatibilityNotes({ ...base, unrecognised: ["a", "b", "c", "d"] })[0]).toBe("Non riconosciamo 4 ingredienti: «a», «b», «c», «d».");
    expect(compatibilityNotes({ ...base, unrecognised: ["a", "b", "c", "d", "e"] })[0]).toBe("Non riconosciamo 5 ingredienti: «a», «b», «c» e altri 2.");
    expect(compatibilityNotes({ ...base, status: "incompatible", unrecognised: ["a"] })).toEqual(["Altro."]);
  });

  it("milk: «senza lattosio» is still milk, resolved or not (Reg. UE 1169/2011, allegato II, 7)", () => {
    const c = { diet: null, excludedIngredientIds: [], allergens: ["latte" as const] };
    const resolved = recipeCompatibility({ attributes: [], lines: [line("latte", { allergens: ["latte"], text: "latte senza lattosio" })] }, c);
    expect(resolved.status).toBe("incompatible");
    expect(resolved.contains).toEqual(["latte e derivati"]);
    for (const text of ["mozzarella senza lattosio", "yogurt greco delattosato", "latte delattosato"]) {
      const unresolved = recipeCompatibility({ attributes: [], lines: [line(text, { ingredientId: null, ingredientKey: null })] }, c);
      expect(unresolved.status, text).toBe("incompatible");
    }
  });

  it("allergens: the words of a recognised line count, without their false friends", () => {
    const c = { diet: null, excludedIngredientIds: [], allergens: ["glutine" as const] };
    for (const [name, text] of [["zucchero", "zucchero semolato"], ["patate", "patate a pasta gialla"], ["lievito di birra fresco", "lievito di birra fresco"]] as const) {
      expect(recipeCompatibility({ attributes: [], lines: [line(name, { allergens: [], text })] }, c).status, text).toBe("compatible");
    }
  });

  it("allergens: the words of a line only add allergens to the catalogue ingredient, never remove one", () => {
    const peanuts = { diet: null, excludedIngredientIds: [], allergens: ["arachidi" as const] };
    // The catalogue maps «olio di arachidi» to the generic seed oil: the line's own words still count.
    const oil = recipeCompatibility({ attributes: [], lines: [line("olio di semi", { ingredientKey: "olio-semi", allergens: [], mayContain: ["arachidi", "soia"], text: "olio di semi olio di arachidi per friggere" })] }, peanuts);
    expect(oil.status).toBe("incompatible");
    expect(oil.contains).toEqual(["arachidi"]);
    const butter = recipeCompatibility({ attributes: [], lines: [line("burro", { allergens: ["latte"], text: "burro 2 cucchiai di burro di arachidi" })] }, peanuts);
    expect(butter.status).toBe("incompatible");
    const milk = { diet: null, excludedIngredientIds: [], allergens: ["latte" as const] };
    expect(recipeCompatibility({ attributes: [], lines: [line("latte", { allergens: ["latte"], text: "latte di cocco" })] }, milk).status).toBe("incompatible");
    const gluten = { diet: null, excludedIngredientIds: [], allergens: ["glutine" as const] };
    expect(recipeCompatibility({ attributes: [], lines: [line("spaghetti", { allergens: ["glutine"], text: "spaghetti senza glutine" })] }, gluten).status).toBe("incompatible");
  });

  it("allergens: a recipe with no ingredients is never 'compatible' with active constraints", () => {
    expect(recipeCompatibility({ attributes: [], lines: [] }, { diet: null, excludedIngredientIds: [], allergens: ["sesamo"] }).status).toBe("unverified");
    expect(recipeCompatibility({ attributes: [], lines: [] }, { diet: null, excludedIngredientIds: [] }).status).toBe("compatible");
  });

  it("allergens: unknown stays unknown, never 'compatible'", () => {
    const c = { diet: null, excludedIngredientIds: [], allergens: ["arachidi" as const] };
    // An ingredient whose allergens were never reviewed.
    expect(recipeCompatibility({ attributes: [], lines: [line("pasta", { allergens: null })] }, c).status).toBe("unverified");
    // Traces («può contenere») exclude like a certain allergen; only an unknown food is to check.
    const oil = recipeCompatibility({ attributes: [], lines: [line("olio di semi", { allergens: [], mayContain: ["arachidi"] })] }, c);
    expect(oil.status).toBe("incompatible");
    expect(oil.contains).toEqual(["arachidi"]);
    expect(oil.notes[0]).toBe("«olio di semi» può contenere arachidi.");
    // An optional line with traces can be left out: to check, as for a certain allergen.
    expect(recipeCompatibility({ attributes: [], lines: [line("olio di semi", { allergens: [], mayContain: ["arachidi"], optional: true })] }, c).status).toBe("unverified");
    // The words of the line say more than the catalogue ingredient.
    expect(recipeCompatibility({ attributes: [], lines: [line("olio di semi", { allergens: [], mayContain: ["arachidi"], text: "olio di arachidi per friggere" })] }, c).status).toBe("incompatible");
    // An unrecognised line with no telling word.
    expect(recipeCompatibility({ attributes: [], lines: [line("salsa misteriosa", { ingredientId: null, ingredientKey: null })] }, c).status).toBe("unverified");
  });

  it("allergens: an unrecognised line is read by its words, and 'senza glutine' removes nothing", () => {
    const c = { diet: null, excludedIngredientIds: [], allergens: ["glutine" as const] };
    const unresolved = (name: string) => line(name, { ingredientId: null, ingredientKey: null });
    const r = recipeCompatibility({ attributes: [], lines: [unresolved("pangrattato tostato")] }, c);
    expect(r.status).toBe("incompatible");
    expect(r.contains).toEqual(["glutine"]);
    // Unrecognised and declared gluten-free: the words only add (alimenti.md §7.1), the pasta
    // keeps its gluten until the cook picks a gluten-free ingredient.
    expect(recipeCompatibility({ attributes: [], lines: [unresolved("pasta senza glutine")] }, c).status).toBe("incompatible");
    // A declaration with no allergen word left is still only «to check».
    expect(recipeCompatibility({ attributes: [], lines: [unresolved("biscotti misteriosi senza glutine")] }, c).status).not.toBe("compatible");
    // Matched to plain pasta: the words never remove what the catalogue ingredient has.
    const gf = recipeCompatibility({ attributes: [], lines: [line("pasta senza glutine", { allergens: ["glutine"] })] }, c);
    expect(gf.status).toBe("incompatible");
  });

  it("avoided ingredients are recognised by name in unrecognised lines", () => {
    const c = { diet: null, excludedIngredientIds: ["id-coriandolo"] };
    const lines = [line("riso", { allergens: [] }), line("coriandolo fresco", { ingredientId: null, ingredientKey: null })];
    const named = recipeCompatibility({ attributes: [], lines }, c, { excludedNames: [{ id: "id-coriandolo", name: "coriandolo" }] });
    expect(named.status).toBe("incompatible");
    expect(named.contains).toEqual(["coriandolo"]);
    // Without the names it is still not "compatible".
    expect(recipeCompatibility({ attributes: [], lines }, c).status).toBe("unverified");
  });

  it("fish is never vegetarian even when shelved with the tins", () => {
    expect(violatesDiet("tonno-olio", "vegetariano", ["pesce"])).toBe(true);
    expect(violatesDiet("burro", "vegano", ["latte"])).toBe(true);
    expect(violatesDiet("ceci-cotti", "vegano", [])).toBe(false);
  });

  it("union and comparison include allergens; old snapshots without them mean none", () => {
    const u = unionConstraints([{ diet: null, excludedIngredientIds: [], allergens: ["uova", "glutine"] }, { diet: null, excludedIngredientIds: [] }]);
    expect(u.allergens).toEqual(["glutine", "uova"]);
    expect(sameConstraints({ diet: null, excludedIngredientIds: [] }, { diet: null, excludedIngredientIds: [], allergens: [] })).toBe(true);
    expect(sameConstraints({ diet: null, excludedIngredientIds: [] }, { diet: null, excludedIngredientIds: [], allergens: ["sesamo"] })).toBe(false);
  });
});

describe("«Pistacchi non salati» and allergies (docs/decisions.md, «Pistacchi non salati»)", () => {
  const recipe = (over: Partial<CompatibilityLine>) => ({
    attributes: [],
    lines: [{ ingredientId: null, ingredientKey: null, name: "Pistacchi non salati", optional: false, alternativeGroup: null, text: "60 g di Pistacchi non salati", ...over }],
  });
  const known = recipe({ ingredientId: "id-pistacchi", ingredientKey: "pistacchi", allergens: ["frutta_a_guscio"] });
  const allergicTo = (...allergens: Allergen[]) => ({ diet: null, excludedIngredientIds: [], allergens });

  it("names the nuts to someone allergic to them, recognised or not", () => {
    for (const r of [recipe({}), known]) {
      const check = recipeCompatibility(r, allergicTo("frutta_a_guscio"));
      expect(check).toMatchObject({ status: "incompatible", contains: [ALLERGEN_LABELS.frutta_a_guscio] });
      expect(check.notes.join(" ")).toContain(ALLERGEN_LABELS.frutta_a_guscio);
      expect(check.notes.join(" ")).not.toMatch(/riconosciut/);
    }
  });

  it("says nothing to someone with other allergies once the food is known", () => {
    expect(recipeCompatibility(known, allergicTo("crostacei", "latte"))).toEqual({ status: "compatible", notes: [], contains: [], unrecognised: [] });
  });

  it("names the nuts on an optional line too", () => {
    const check = recipeCompatibility(recipe({ optional: true }), allergicTo("frutta_a_guscio"));
    expect(check.status).toBe("unverified");
    expect(check.notes.join(" ")).toContain(ALLERGEN_LABELS.frutta_a_guscio);
  });
});
