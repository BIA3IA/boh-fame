/**
 * The ingredients and the steps of the recipe form as rows, one line each. The text of a row
 * is what the person wrote; the domain reads it (packages/domain/src/recipe-text.ts).
 */
export interface Row {
  id: number;
  text: string;
}

let lastId = 0;
export const newRow = (text = ""): Row => ({ id: ++lastId, text });

export const isBlank = (r: Row) => r.text.trim() === "";

/** One row per written line; at least one row, empty, to start writing. */
export function rowsFromText(text: string): Row[] {
  const rows = text
    .split(/\r?\n/)
    .filter((l) => l.trim() !== "")
    .map((l) => newRow(l));
  return rows.length ? rows : [newRow()];
}

export const rowsToText = (rows: readonly Row[]) =>
  rows
    .filter((r) => !isBlank(r))
    .map((r) => r.text)
    .join("\n");

/** A row ending with «:» opens a section, as the domain reads it (steps: up to 60 characters). */
export const isSection = (text: string, max = 81) => /^.{1,80}:$/.test(text.trim()) && text.trim().length <= max;

const BULLET = /^\s*[-–•*·]\s+/;
const NUMBERING = /^\s*\d+[.)]\s+/;

/**
 * A row's text once it holds line breaks (Enter, or several lines pasted): one text per row,
 * and where the caret goes. Empty lines go, except the one being written: Enter at the end
 * opens the row after, Enter at the start the row before. Pasted bullets go too, and the
 * numbers of steps (`numbered`), which the form writes itself.
 */
export function splitLines(value: string, caret: number, numbered: boolean): { texts: string[]; at: number; caret: number } {
  const lines = value.split("\n");
  const before = value.slice(0, caret);
  let line = before.split("\n").length - 1;
  let column = caret - (before.lastIndexOf("\n") + 1);
  if (lines.length === 2 && lines[0]!.trim() === "" && lines[1]!.trim() !== "" && line === 1 && column === 0) {
    line = 0;
  }
  const texts: string[] = [];
  let at = 0;
  lines.forEach((raw, i) => {
    let text = raw.replace(BULLET, "");
    if (numbered) text = text.replace(NUMBERING, "");
    if (i === line) {
      at = texts.length;
      column = Math.max(0, column - (raw.length - text.length));
    } else {
      text = text.trimEnd();
      if (text === "") return;
    }
    texts.push(text);
  });
  return { texts, at, caret: column };
}
