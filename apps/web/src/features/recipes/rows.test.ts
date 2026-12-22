import { describe, expect, it } from "vitest";
import { parseIngredientsText, parseStepsText } from "@boh/domain";
import { fitName, isSection, newRow, removedFrom, restoreRow, type Row, rowsFromText, rowsToText, rowText, SECTION_MAX, splitLines, splitRow, withFreeRow, writtenRows } from "./rows.ts";

describe("rows of the recipe form", () => {
  it("one row per written line, then an empty one; empty rows are not saved", () => {
    expect(rowsFromText("Per il sugo:\n\n200 ml di latte").map((r) => r.text)).toEqual(["Per il sugo", "200 ml di latte", ""]);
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
      expect(isSection(newRow(h), SECTION_MAX.ingredients), h).toBe(parseIngredientsText(text).length === 1);
      expect(isSection(newRow(h), SECTION_MAX.steps), h).toBe(parseStepsText(text).length === 1);
    }
  });

  it("the name of a part is written without «:», and goes back to the domain with it", () => {
    const text = "Per il sugo:\n200 ml di latte\nPer finire:\n1 limone";
    const rows = rowsFromText(text);
    expect(rows.map((r) => !!r.section)).toEqual([true, false, true, false, false]);
    expect(rowsToText(rows)).toBe(text);
    // Typed with its «:», or left without a name: neither doubles it nor makes a line of it.
    expect(rowText(newRow("Per la crema:", true))).toBe("Per la crema:");
    expect(rowsToText([newRow("", true), newRow(" : ", true), newRow("sale")])).toBe("sale");
    // Too long to be a part among the steps: it stays the step it was.
    const long = `${"x".repeat(70)}:`;
    expect(rowsToText(rowsFromText(long, SECTION_MAX.steps))).toBe(long);
    expect(rowsFromText(long, SECTION_MAX.steps)[0]!.section).toBeUndefined();
  });

  it("one empty row at the end, whatever happened to the others", () => {
    const [a, b, c] = [newRow("2 uova"), newRow(), newRow()];
    expect(withFreeRow([a])).toHaveLength(2);
    // The field being emptied is the one that stays.
    expect(withFreeRow([a, b, c])).toEqual([a, b]);
    const settled = [a, b];
    expect(withFreeRow(settled)).toBe(settled);
    // A part still without a name is not an empty row.
    const part = newRow("", true);
    expect(writtenRows([a, part, b])).toEqual([a, part]);
  });

  it("a split row keeps its id; the name of a part follows its text; the line being written is left alone", () => {
    const row = newRow("2 uova");
    const made = splitRow(row, ["2 uova", "Per la crema:", "Nota:"], 2, SECTION_MAX.ingredients);
    expect(made.map((r) => [r.text, !!r.section])).toEqual([["2 uova", false], ["Per la crema", true], ["Nota:", false]]);
    expect(made[0]!.id).toBe(row.id);
    const part = newRow("Per la crema", true);
    expect(splitRow(part, ["", "Per la crema"], 0, SECTION_MAX.ingredients).map((r) => !!r.section)).toEqual([false, true]);
  });

  it("reads Windows line breaks", () => {
    expect(rowsFromText("2 uova\r\n\r\nsale\r\n").map((r) => r.text)).toEqual(["2 uova", "sale", ""]);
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

describe("fitName: a list pasted in the name of a part", () => {
  it("keeps the first line as the name, and what does not fit in it on its own row", () => {
    const list = { texts: ["Crema", "4 tuorli"], at: 1, caret: 8 };
    expect(fitName(list, 10)).toBe(list);
    expect(fitName({ texts: ["Per la crema", "4 tuorli"], at: 1, caret: 8 }, 8)).toEqual({ texts: ["Per la", "crema", "4 tuorli"], at: 2, caret: 8 });
    expect(fitName({ texts: ["", "Per la crema"], at: 1, caret: 12 }, 8)).toEqual({ texts: ["", "Per la", "crema"], at: 2, caret: 5 });
    expect(fitName({ texts: ["Perlacrema", ""], at: 1, caret: 0 }, 8).texts).toEqual(["Perlacre", "ma", ""]);
  });
});

describe("restoreRow: back where it was, whatever happened meanwhile", () => {
  const MAX = SECTION_MAX.ingredients;
  const list = () => writtenRows(rowsFromText("Base:\nfarina\nburro\nuova\nCrema:\nlatte"));
  const texts = (rows: Row[]) => rows.map(rowText);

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
