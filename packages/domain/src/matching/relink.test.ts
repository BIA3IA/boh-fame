import { describe, expect, it } from "vitest";
import { type RereadResult, relinkLine, type StoredLine } from "./relink.ts";

const unresolved: StoredLine = { status: "unresolved", hasIngredient: false, ingredientId: null, reviewCandidateIds: null };
const inferred = (id: string | null, review: string[] | null = null): StoredLine => ({ status: "inferred", hasIngredient: true, ingredientId: id, reviewCandidateIds: review });
const sure = (id: string, method: "alias" | "variety" = "alias"): RereadResult => ({ status: "inferred", ingredientId: id, method, candidateIds: [] });
const asks = (...ids: string[]): RereadResult => ({ status: "unresolved", ingredientId: null, method: null, candidateIds: ids });
const nothing: RereadResult = asks();

describe("relinkLine (alimenti.md §6.8, decision 10)", () => {
  it("never touches a line a person confirmed", () => {
    const confirmed: StoredLine = { status: "confirmed", hasIngredient: true, ingredientId: "burro", reviewCandidateIds: null };
    expect(relinkLine(confirmed, sure("burro-arachidi"))).toEqual({ kind: "keep" });
    expect(relinkLine(confirmed, nothing)).toEqual({ kind: "keep" });
  });

  it("links an unrecognised line that now has one sure match, with its method", () => {
    expect(relinkLine(unresolved, sure("zucchina"))).toEqual({ kind: "link", ingredientId: "zucchina", method: "alias" });
    expect(relinkLine(unresolved, sure("pomodoro", "variety"))).toEqual({ kind: "link", ingredientId: "pomodoro", method: "variety" });
  });

  it("leaves an unrecognised line alone when the matcher would still ask or finds nothing", () => {
    // Two ingredients for one alias, an approximate proposal, an allergen warning: all ask.
    expect(relinkLine(unresolved, asks("panna-fresca", "panna-cucina"))).toEqual({ kind: "keep" });
    expect(relinkLine(unresolved, asks("zucchina"))).toEqual({ kind: "keep" });
    expect(relinkLine(unresolved, nothing)).toEqual({ kind: "keep" });
  });

  it("keeps a recognised line that still reads the same, and clears an old mark", () => {
    expect(relinkLine(inferred("latte"), sure("latte"))).toEqual({ kind: "keep" });
    expect(relinkLine(inferred("latte", ["latte-intero"]), sure("latte"))).toEqual({ kind: "clear" });
  });

  it("marks a recognised line that would now go elsewhere, never moving it", () => {
    expect(relinkLine(inferred("olio-semi"), sure("olio-arachidi"))).toEqual({ kind: "review", candidateIds: ["olio-arachidi"] });
    // Now ambiguous: the current ingredient is not proposed again.
    expect(relinkLine(inferred("panna-cucina"), asks("panna-fresca", "panna-cucina"))).toEqual({ kind: "review", candidateIds: ["panna-fresca"] });
    // Not found any more: marked, with nothing to propose.
    expect(relinkLine(inferred("latte"), nothing)).toEqual({ kind: "review", candidateIds: [] });
  });

  it("marks a stored ingredient that reads as nothing now instead of replacing it", () => {
    expect(relinkLine(inferred(null), sure("zucchina"))).toEqual({ kind: "review", candidateIds: ["zucchina"] });
  });

  it("writes nothing when the mark already says the same, and updates a mark that changed", () => {
    expect(relinkLine(inferred("olio-semi", ["olio-arachidi"]), sure("olio-arachidi"))).toEqual({ kind: "keep" });
    expect(relinkLine(inferred("olio-semi", ["olio-arachidi"]), asks("a", "b"))).toEqual({ kind: "review", candidateIds: ["a", "b"] });
  });

  it("proposes at most three ingredients", () => {
    expect(relinkLine(inferred("x"), asks("a", "b", "c", "d"))).toEqual({ kind: "review", candidateIds: ["a", "b", "c"] });
  });
});
