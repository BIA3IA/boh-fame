import type { FoodUsage, OwnMergeOutcome, OwnUnmergeOutcome } from "@boh/contracts";
import { describe, expect, it } from "vitest";
import { isCleanUndo, matchingFoods, mergeFacts, undoFacts, whereUsed } from "./copy.ts";

const unused: FoodUsage = { recipes: 0, lots: 0, staples: 0, lists: 0, houseLists: 0, rooms: 0, inHousePantry: false };
const source = { id: "s", name: "miglio arso" };
const target = { id: "t", name: "miglio bruciato" };
const plain = (s: string) => s.replaceAll("\u00a0", " ");
const read = (all: { label: string; text: string }[]) => Object.fromEntries(all.map(({ label, text }) => [label, plain(text)]));

const merge = (over: Partial<OwnMergeOutcome> = {}) =>
  read(mergeFacts({ source, target, usage: unused, avoided: "none", sameStaples: 0, addedAllergens: [], dimensionUnknown: false, ...over }));
const undo = (over: Partial<OwnUnmergeOutcome> = {}): OwnUnmergeOutcome => ({ source, target, usage: unused, staysOnTarget: 0, unclearLines: 0, avoided: false, ...over });

describe("whereUsed", () => {
  it("says where, in few words, one or many", () => {
    expect(plain(whereUsed({ usage: { ...unused, recipes: 1, lots: 3, lists: 2 }, avoided: false }))).toBe("1 ricetta · in dispensa · 2 liste");
    expect(plain(whereUsed({ usage: { ...unused, staples: 1, rooms: 1 }, avoided: true }))).toBe("Da tenere sempre · 1 gruppo · da evitare");
    expect(whereUsed({ usage: unused, avoided: false })).toBe("Non lo usi ancora");
  });
});

describe("mergeFacts", () => {
  it("tells only what the merge touches", () => {
    expect(merge()).toEqual({ "Dove lo usi": "Da nessuna parte: «Miglio arso» sparisce e basta." });
    // With nothing to add up, how each is measured is of no interest.
    expect(Object.keys(merge({ dimensionUnknown: true }))).toEqual(["Dove lo usi"]);
    expect(merge({ usage: { ...unused, recipes: 2 } })).toEqual({ Ricette: "In 2 ricette tue «Miglio arso» vale come «Miglio bruciato». Il testo che hai scritto resta com'è." });
  });

  it("tells what changes for the others only where they are", () => {
    const mine = merge({ usage: { ...unused, lots: 1, lists: 1 } });
    expect(mine.Dispensa).toBe("Quello che hai segnato passa a «Miglio bruciato».");
    expect(mine["Liste della spesa"]).toBe("In 1 lista, al prossimo aggiornamento, leggerai «Miglio bruciato».");
    const ours = merge({ usage: { ...unused, lots: 2, staples: 1, lists: 2, houseLists: 1, rooms: 1, inHousePantry: true }, sameStaples: 1 });
    expect(ours.Dispensa).toBe(
      "Quello che hai segnato passa a «Miglio bruciato». Tra quelli da tenere sempre c'è «Miglio bruciato». Dove li tieni sempre tutti e due, vale la scorta minima di quello che resta. Per chi vive con te non cambia niente.",
    );
    expect(ours["Liste della spesa"]).toContain("lo leggono anche gli altri");
    expect(ours.Gruppi).toContain("Per gli altri non cambia niente");
  });

  it("never leaves out an avoided food or an allergen", () => {
    expect(merge({ avoided: "source" })["Da evitare"]).toBe("Eviti «Miglio arso»: dopo vale per tutti e due.");
    expect(merge({ avoided: "target" })["Da evitare"]).toBe("Eviti «Miglio bruciato»: dopo vale per tutti e due.");
    expect(merge({ avoided: "both" })["Da evitare"]).toContain("tutti e due");
    expect(merge({ addedAllergens: ["glutine"] }).Allergeni).toMatch(/«Miglio bruciato» prende quelli di «Miglio arso»: .*glutine/);
  });
});

describe("undoFacts", () => {
  it("is clean only when everything goes back", () => {
    expect(isCleanUndo(undo())).toBe(true);
    expect(isCleanUndo(undo({ staysOnTarget: 1 }))).toBe(false);
    expect(isCleanUndo(undo({ unclearLines: 1 }))).toBe(false);
  });

  it("tells what comes back and what can't", () => {
    expect(read(undoFacts(undo()))).toEqual({ "Torna «Miglio arso»": "Solo il nome: non lo usi da nessuna parte." });
    expect(read(undoFacts(undo({ usage: { ...unused, recipes: 1 }, staysOnTarget: 2, unclearLines: 1 })))).toEqual({
      "Torna «Miglio arso»": "1 ricetta.",
      "Resta a «Miglio bruciato»": "2 cose in dispensa, cambiate dopo l'unione.",
      "Da rivedere": "1 ingrediente di ricette scritte dopo l'unione: non sappiamo di quale dei due si tratta, sceglilo tu nella ricetta.",
    });
  });
});

describe("matchingFoods", () => {
  it("looks for every word, without accents or capitals", () => {
    const foods = [{ name: "caffè d'orzo" }, { name: "orzo soffiato" }];
    expect(matchingFoods(foods, "ORZO caffe")).toEqual([foods[0]]);
    expect(matchingFoods(foods, " ")).toEqual(foods);
  });
});
