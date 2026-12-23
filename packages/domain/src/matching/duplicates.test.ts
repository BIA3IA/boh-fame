import { describe, expect, it } from "vitest";
import type { EngineConversion } from "../cost/engine.ts";
import { findDuplicatePairs, isAncestor, mergeRefusal, uniteAllergens, type DuplicateFood } from "./duplicates.ts";
import { FUZZY_THRESHOLD, compactKey, comparableName, matchKey, nameSimilarity } from "./matcher.ts";

const food = (id: string, name: string, extra: Partial<DuplicateFood> = {}): DuplicateFood => ({
  id,
  name,
  plural: null,
  aliases: [],
  fromSeed: false,
  isPublic: true,
  parentId: null,
  distinctFrom: [],
  ...extra,
});
const pairs = (...foods: DuplicateFood[]) => findDuplicatePairs(foods).map((p) => [p.sourceId, p.targetId, p.reason]);

describe("findDuplicatePairs", () => {
  it("finds a synonym in common, whatever the canonical names", () => {
    const found = findDuplicatePairs([food("a", "pomodoro ciliegino", { aliases: ["pomodorino"], fromSeed: true }), food("b", "Pomodorino")]);
    expect(found).toEqual([{ sourceId: "b", targetId: "a", reason: "same_name", names: ["Pomodorino", "pomodorino"], score: 1 }]);
  });

  it("finds the same name written apart, with an elision, or as a plural", () => {
    expect(pairs(food("a", "fior di latte"), food("b", "fiordilatte"))).toEqual([["b", "a", "same_name"]]);
    expect(pairs(food("a", "olio d'oliva"), food("b", "olio di oliva"))).toEqual([["b", "a", "same_name"]]);
    expect(pairs(food("a", "uovo", { plural: "uova" }), food("b", "uova"))).toEqual([["b", "a", "same_name"]]);
  });

  it("finds almost equal names, not merely similar foods", () => {
    expect(pairs(food("a", "parmigiano"), food("b", "parmiggiano"))).toEqual([["b", "a", "close_name"]]);
    expect(pairs(food("a", "panna"), food("b", "penna"))).toEqual([]);
    expect(pairs(food("a", "farina di riso"), food("b", "farina di mais"))).toEqual([]);
    expect(pairs(food("a", "latte"), food("b", "latte di soia"))).toEqual([]);
  });

  it("keeps the public one over a proposal, and the seed's over an approved one", () => {
    expect(pairs(food("p", "tofu", { isPublic: false }), food("a", "tofu"))).toEqual([["p", "a", "same_name"]]);
    expect(pairs(food("n", "tofu"), food("s", "tofu", { fromSeed: true }))).toEqual([["n", "s", "same_name"]]);
  });

  it("leaves out two foods of the file, two proposals, and the pairs told apart either way", () => {
    expect(pairs(food("a", "panna", { fromSeed: true }), food("b", "panna", { fromSeed: true }))).toEqual([]);
    expect(pairs(food("a", "tofu", { isPublic: false }), food("b", "tofu", { isPublic: false }))).toEqual([]);
    expect(pairs(food("a", "tofu", { distinctFrom: ["b"] }), food("b", "tofu"))).toEqual([]);
    expect(pairs(food("a", "tofu"), food("b", "tofu", { distinctFrom: ["a"] }))).toEqual([]);
  });

  it("leaves out a parent and its child with close names, not with the same one", () => {
    expect(pairs(food("a", "provolone"), food("b", "provolona", { parentId: "a" }))).toEqual([]);
    expect(pairs(food("a", "provolone", { aliases: ["provola"] }), food("b", "provola", { parentId: "a" }))).toEqual([["b", "a", "same_name"]]);
  });

  it("skips only the pairs the real measure would skip too", () => {
    const words = ["parmigiano reggiano", "melanzana", "olio extravergine", "pepe nero", "salsiccia", "prezzemolo", "cavolo cappuccio", "radicchio rosso di treviso"];
    const typed = words.flatMap((w) => [w, w.slice(1), w.replace("a", "o"), `${w.slice(0, 4)}${w.slice(5)}`, w.split(" ").reverse().join(" "), `${w} dolce`, w.replace(/([a-z])\1/, "$1")]);
    const foods = [...new Set(typed)].map((w, i) => food(`f${i}`, w));
    const wanted: string[] = [];
    for (let i = 0; i < foods.length; i++)
      for (let j = i + 1; j < foods.length; j++)
        if (nameSimilarity(comparableName(foods[j]!.name), comparableName(foods[i]!.name)) >= FUZZY_THRESHOLD) wanted.push(`${foods[j]!.id} ${foods[i]!.id}`);
    expect(wanted.length).toBeGreaterThan(20);
    expect(findDuplicatePairs(foods).map((p) => `${p.sourceId} ${p.targetId}`).sort()).toEqual(wanted.sort());
  });

  /** Invented names in the shape of the catalogue's: one to six words, some close to others. */
  const invented = (count: number, seed: number) => {
    let x = seed;
    const next = (n: number) => (x = (x * 48271) % 2147483647) % n;
    const syllables = ["ba", "ri", "to", "ve", "lo", "chi", "na", "spe", "gru", "mi", "zza", "fo", "ca", "ne", "du", "sal", "per", "ti", "gio", "ro"];
    const words = Array.from({ length: 700 }, () => Array.from({ length: 2 + next(4) }, () => syllables[next(20)]).join(""));
    const out: string[] = [];
    for (let i = 0; i < count; i++) {
      if (i > 10 && next(8) === 0) {
        const w = out[next(out.length)]!;
        const at = 1 + next(Math.max(1, w.length - 2));
        out.push([w.slice(0, at) + w.slice(at + 1), `${w.slice(0, at)}e${w.slice(at)}`, w.split(" ").reverse().join(" "), w.replace(" ", "")][next(4)]!);
      } else out.push(Array.from({ length: 1 + next(next(6) === 0 ? 6 : 3) }, () => words[next(700)]).join(next(5) === 0 ? " di " : " "));
    }
    return out;
  };

  it("finds the same pairs as comparing every name with every other", () => {
    for (const seed of [7, 41]) {
      const foods = invented(400, seed).map((n, i) => food(`f${i}`, n));
      const named = foods.map((f) => ({ id: f.id, name: comparableName(f.name), compact: compactKey(matchKey(f.name)) }));
      const wanted: string[] = [];
      for (let i = 0; i < named.length; i++)
        for (let j = i + 1; j < named.length; j++) {
          const [a, b] = [named[j]!, named[i]!];
          if (a.compact === b.compact || (Math.min(a.name.plain.length, b.name.plain.length) >= 4 && nameSimilarity(a.name, b.name) >= FUZZY_THRESHOLD)) wanted.push(`${a.id} ${b.id}`);
        }
      expect(wanted.length).toBeGreaterThan(20);
      expect(findDuplicatePairs(foods).map((p) => `${p.sourceId} ${p.targetId}`).sort()).toEqual(wanted.sort());
    }
  }, 60_000);

  it("a catalogue with 1000 foods outside the file takes a moment, not seconds", () => {
    const names = invented(4400, 3);
    const foods = Array.from({ length: 1461 }, (_, i) => food(`f${i}`, names[i]!, { fromSeed: i < 461, aliases: [names[1461 + i]!, ...(i < 461 ? [names[2922 + i]!] : [])] }));
    findDuplicatePairs(foods);
    const times = [1, 2, 3].map(() => {
      const start = Date.now();
      findDuplicatePairs(foods);
      return Date.now() - start;
    });
    // The aim is 100 ms; the best of three, and the margin, are for a busy machine. Comparing all of them took over 6 s.
    expect(Math.min(...times)).toBeLessThan(2000);
  }, 60_000);

  it("lists the same names first, and is stable", () => {
    const foods = [food("a", "parmigiano"), food("t", "tofu"), food("b", "parmiggiano"), food("u", "tofu")];
    expect(pairs(...foods)).toEqual([["u", "t", "same_name"], ["b", "a", "close_name"]]);
    expect(findDuplicatePairs(foods)).toEqual(findDuplicatePairs(foods));
  });
});

const conversion = (ingredientId: string | null, fromUnit: "piece" | "ml", toUnit: "g"): EngineConversion => ({ ingredientId, fromUnit, fromUnitText: null, toUnit, factor: "50", provenance: "prova" });
const none = new Map<string, string | null>();

describe("mergeRefusal", () => {
  const side = (id: string, baseDimension: "mass" | "volume" | "count" | null = "mass", isPublic = true) => ({ id, baseDimension, isPublic });
  const ask = (source: ReturnType<typeof side>, target: ReturnType<typeof side>, conversions: EngineConversion[] = [], parentOf: ReadonlyMap<string, string | null> = none) =>
    mergeRefusal({ source, target, parentOf, conversions });

  it("allows two foods measured the same way, a proposal included", () => {
    expect(ask(side("a"), side("b"))).toBeNull();
    expect(ask(side("a", "mass", false), side("b"))).toBeNull();
  });

  it("refuses the same food, and a target that is not public", () => {
    expect(ask(side("a"), side("a"))).toBe("same_food");
    expect(ask(side("a"), side("b", "mass", false))).toBe("target_not_public");
  });

  it("refuses two dimensions without a conversion between them", () => {
    expect(ask(side("a", "count"), side("b", "mass"))).toBe("dimensions");
    // One between two other units says nothing.
    expect(ask(side("a", "count"), side("b", "mass"), [conversion("b", "ml", "g")])).toBe("dimensions");
    // Nor does one of a third food.
    expect(ask(side("a", "count"), side("b", "mass"), [conversion("c", "piece", "g")])).toBe("dimensions");
  });

  it("allows them with a conversion of either food, in either direction", () => {
    expect(ask(side("a", "count"), side("b", "mass"), [conversion("a", "piece", "g")])).toBeNull();
    expect(ask(side("a", "count"), side("b", "mass"), [conversion("b", "piece", "g")])).toBeNull();
    expect(ask(side("a", "mass"), side("b", "count"), [conversion("b", "piece", "g")])).toBeNull();
  });

  it("does not take an unknown dimension for a different one", () => {
    expect(ask(side("a", null), side("b", "mass"))).toBeNull();
    expect(ask(side("a", "count"), side("b", null))).toBeNull();
  });

  it("refuses a food into one below it in its family, and allows the opposite", () => {
    const family = new Map<string, string | null>([["a", null], ["m", "a"], ["b", "m"]]);
    expect(ask(side("a"), side("b"), [], family)).toBe("family");
    expect(ask(side("a"), side("m"), [], family)).toBe("family");
    expect(ask(side("b"), side("a"), [], family)).toBeNull();
  });
});

describe("isAncestor", () => {
  it("stops on a cycle already there, and calls it one", () => {
    const loop = new Map<string, string | null>([["x", "y"], ["y", "x"]]);
    expect(isAncestor("a", "x", loop)).toBe(true);
    expect(isAncestor("a", "z", loop)).toBe(false);
  });
});

describe("uniteAllergens", () => {
  it("adds what the merged ones have, and never takes away", () => {
    expect(uniteAllergens({ allergens: ["latte"], mayContain: ["soia"] }, [{ allergens: ["uova", "latte"], mayContain: ["sedano"] }, { allergens: null, mayContain: ["pesce"] }])).toEqual({
      allergens: ["latte", "uova"],
      mayContain: ["soia", "sedano", "pesce"],
    });
  });

  it("on a food nobody reviewed the certain ones become «può contenere»", () => {
    expect(uniteAllergens({ allergens: null, mayContain: ["soia"] }, [{ allergens: ["latte"], mayContain: ["uova"] }])).toEqual({ allergens: null, mayContain: ["soia", "latte", "uova"] });
  });
});
