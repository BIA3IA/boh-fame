import { describe, expect, it } from "vitest";
import { isSection, rowsFromText, rowsToText, splitLines } from "./rows.ts";

describe("rows of the recipe form", () => {
  it("one row per written line, at least one; empty rows are not saved", () => {
    expect(rowsFromText("Per il sugo:\n\n200 ml di latte").map((r) => r.text)).toEqual(["Per il sugo:", "200 ml di latte"]);
    expect(rowsFromText("")).toHaveLength(1);
    expect(rowsToText([{ id: 1, text: "2 uova" }, { id: 2, text: " " }, { id: 3, text: "sale" }])).toBe("2 uova\nsale");
  });

  it("Enter: at the end the row after, at the start the row before, in the middle splits", () => {
    expect(splitLines("2 uova\n", 7, false)).toEqual({ texts: ["2 uova", ""], at: 1, caret: 0 });
    expect(splitLines("\n2 uova", 1, false)).toEqual({ texts: ["", "2 uova"], at: 0, caret: 0 });
    expect(splitLines("2 uova\nsale", 7, false)).toEqual({ texts: ["2 uova", "sale"], at: 1, caret: 0 });
    // On an empty row nothing piles up.
    expect(splitLines("\n", 1, true).texts).toEqual([""]);
  });

  it("pasted lines: no empty ones, no bullets, step numbers only gone from steps", () => {
    expect(splitLines("- 2 uova\n\n• sale", 16, false)).toEqual({ texts: ["2 uova", "sale"], at: 1, caret: 4 });
    expect(splitLines("1. Mescolate.\n2) Cuocete.", 25, true)).toEqual({ texts: ["Mescolate.", "Cuocete."], at: 1, caret: 8 });
    expect(splitLines("3. 200 g farina\nsale", 20, false).texts[0]).toBe("3. 200 g farina");
  });

  it("tells sections as the domain does", () => {
    expect(isSection("Per il sugo:")).toBe(true);
    expect(isSection("Cuocete così: 10 minuti")).toBe(false);
  });
});
