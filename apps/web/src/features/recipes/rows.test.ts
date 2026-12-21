import { describe, expect, it } from "vitest";
import { parseIngredientsText, parseStepsText } from "@boh/domain";
import { isSection, removedFrom, restoreRow, type Row, rowsFromText, rowsToText, SECTION_MAX, splitLines } from "./rows.ts";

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
    const headers = ["Per il sugo:", "  Per il sugo:  ", "Cuocete così: 10 minuti", ":", "a:", ...[58, 59, 60, 61, 79, 80, 81, 82].map((n) => `${"x".repeat(n)}:`)];
    for (const h of headers) {
      const text = `${h}\n2 uova`;
      expect(isSection(h, SECTION_MAX.ingredients), h).toBe(parseIngredientsText(text).length === 1);
      expect(isSection(h, SECTION_MAX.steps), h).toBe(parseStepsText(text).length === 1);
    }
  });

  it("reads Windows line breaks", () => {
    expect(rowsFromText("2 uova\r\n\r\nsale\r\n").map((r) => r.text)).toEqual(["2 uova", "sale"]);
    expect(splitLines("2 uova\r\nsale", 12, false)).toEqual({ texts: ["2 uova", "sale"], at: 1, caret: 4 });
  });

  it("bullets stuck to the text and numbers on their own line go, real quantities stay", () => {
    expect(splitLines("•2 uova\n▪ sale\n1/2 cipolla\n2 uova\n-5 olive", 0, false).texts).toEqual(["2 uova", "sale", "1/2 cipolla", "2 uova", "-5 olive"]);
    const copied = "1\nMescolate.\n\n2.\nCuocete.";
    expect(splitLines(copied, copied.length, true)).toEqual({ texts: ["Mescolate.", "Cuocete."], at: 1, caret: 8 });
    expect(splitLines("2 uova sbattute\n1/2 cipolla", 0, true).texts).toEqual(["2 uova sbattute", "1/2 cipolla"]);
    // A number is a quantity's start among the ingredients, and nothing follows it here.
    expect(splitLines("2\nuova", 0, false).texts).toEqual(["2", "uova"]);
    expect(splitLines("2\n", 2, true).texts).toEqual(["2", ""]);
  });
});

describe("restoreRow: back where it was, whatever happened meanwhile", () => {
  const MAX = SECTION_MAX.ingredients;
  const list = () => rowsFromText("Base:\nfarina\nburro\nuova\nCrema:\nlatte");
  const texts = (rows: Row[]) => rows.map((r) => r.text);

  it("follows the row above, else the one below", () => {
    const rows = list();
    const gone = removedFrom(rows, 2, MAX);
    const [base, farina, , uova, crema, latte] = rows as [Row, Row, Row, Row, Row, Row];
    expect(texts(restoreRow([base, uova, farina, crema, latte], gone, MAX))).toEqual(["Base:", "uova", "farina", "burro", "Crema:", "latte"]);
    expect(texts(restoreRow([base, uova, crema, latte], gone, MAX))).toEqual(["Base:", "burro", "uova", "Crema:", "latte"]);
  });

  it("stays in its section when the neighbours left it", () => {
    const rows = list();
    const gone = removedFrom(rows, 2, MAX);
    const [base, farina, , uova, crema, latte] = rows as [Row, Row, Row, Row, Row, Row];
    expect(texts(restoreRow([base, crema, farina, latte, uova], gone, MAX))).toEqual(["Base:", "burro", "Crema:", "farina", "latte", "uova"]);
    // The section went too: next to the row above, wherever it is.
    expect(texts(restoreRow([crema, latte, farina], gone, MAX))).toEqual(["Crema:", "latte", "farina", "burro"]);
  });

  it("a removed section comes back above its rows", () => {
    const rows = list();
    const gone = removedFrom(rows, 4, MAX);
    expect(texts(restoreRow(rows.filter((r) => r !== gone.row), gone, MAX))).toEqual(["Base:", "farina", "burro", "uova", "Crema:", "latte"]);
  });
});
