import { describe, expect, it } from "vitest";
import { EMPTY_FILTERS, emptyCatalogText, PRESETS, readFilters } from "./filters.ts";

describe("catalogue presets", () => {
  it("each preset is on after apply and off after off, leaving the other filters alone", () => {
    for (const p of Object.values(PRESETS)) {
      const base = { ...EMPTY_FILTERS, category: ["primi" as const] };
      const on = p.apply(base);
      expect(p.on(on)).toBe(true);
      expect(on.category).toEqual(["primi"]);
      const off = p.off(on);
      expect(p.on(off)).toBe(false);
      expect(off.category).toEqual(["primi"]);
    }
  });

  it("chef replaces zero sbatti: the two are never on together", () => {
    const zero = PRESETS["zero-sbatti"].apply(EMPTY_FILTERS);
    const chef = PRESETS.chef.apply(zero);
    expect(PRESETS.chef.on(chef)).toBe(true);
    expect(PRESETS["zero-sbatti"].on(chef)).toBe(false);
  });

  it("zero sbatti and veloce combine, as on «Boh, scegli tu»", () => {
    const both = PRESETS.veloce.apply(PRESETS["zero-sbatti"].apply(EMPTY_FILTERS));
    expect(both.maxTotalMinutes).toBe(15);
    expect(PRESETS["zero-sbatti"].on(both)).toBe(true);
    expect(PRESETS.veloce.on(both)).toBe(true);
    // Veloce off: zero sbatti stays, with its 30 minutes.
    const zero = PRESETS.veloce.off(both);
    expect(zero.maxTotalMinutes).toBe(30);
    expect(PRESETS["zero-sbatti"].on(zero)).toBe(true);
    // Zero sbatti off: veloce stays, with its 15 minutes.
    const fast = PRESETS["zero-sbatti"].off(both);
    expect(fast).toMatchObject({ difficulty: [], maxTotalMinutes: 15 });
    expect(PRESETS.veloce.on(fast)).toBe(true);
  });

  it("an unknown preset in the address is ignored, even an Object key", () => {
    expect(readFilters(new URLSearchParams("preset=constructor"))).toEqual(EMPTY_FILTERS);
  });

  it("a preset in the address becomes plain filters (home links)", () => {
    expect(PRESETS["zero-sbatti"].on(readFilters(new URLSearchParams("preset=zero-sbatti")))).toBe(true);
  });
});

describe("empty catalogue", () => {
  it("only gives advice that fits the filters set", () => {
    expect(emptyCatalogText({ ...EMPTY_FILTERS, mine: true })).toEqual({
      title: "Non hai ancora ricette tue.",
      hint: "Scrivine una o importala da un link: le ritrovi qui.",
      firstRecipe: true,
    });
    expect(emptyCatalogText({ ...EMPTY_FILTERS, category: ["primi"] }).hint).toBe("Puoi togliere qualche filtro.");
    expect(emptyCatalogText({ ...EMPTY_FILTERS, q: "zucca", maxTotalMinutes: 15 }).hint).toBe("Puoi aumentare il tempo o cercare un'altra parola.");
    expect(emptyCatalogText({ ...EMPTY_FILTERS, mine: true, q: "zucca", difficulty: ["easy"] })).toEqual({
      title: "Con questi filtri non abbiamo trovato ricette.",
      hint: "Puoi togliere qualche filtro, cercare un'altra parola o guardare anche fuori dalle tue ricette.",
      firstRecipe: false,
    });
    expect(emptyCatalogText(EMPTY_FILTERS).firstRecipe).toBe(true);
  });
});
