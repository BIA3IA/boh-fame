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

/** Longest section header, «:» included, as the domain reads it (packages/domain/src/recipe-text.ts). */
export const SECTION_MAX = { ingredients: 81, steps: 60 } as const;

/** A row ending with «:» opens a section («Per il sugo:»). */
export const isSection = (text: string, max: number) => /^.{1,80}:$/.test(text.trim()) && text.trim().length <= max;

/** The rows the domain reads as lines, in order: neither empty nor a section. */
export const lineRows = (rows: readonly Row[], sectionMax: number) => rows.filter((r) => !isBlank(r) && !isSection(r.text, sectionMax));

/** A removed row with what was around it, to put it back even after the others have moved. */
export interface Removed {
  row: Row;
  before: number | null;
  after: number | null;
  /** The section it was in; null above the first one. */
  section: number | null;
}

const sectionAt = (rows: readonly Row[], i: number, max: number) => rows.slice(0, i + 1).findLast((r) => isSection(r.text, max))?.id ?? null;

export const removedFrom = (rows: readonly Row[], i: number, sectionMax: number): Removed => ({
  row: rows[i]!,
  before: rows[i - 1]?.id ?? null,
  after: rows[i + 1]?.id ?? null,
  section: sectionAt(rows, i - 1, sectionMax),
});

/**
 * Back next to a neighbour still in the same section (the row above, else the one below); with
 * both gone, at the end of that section; with the section gone too, next to either, else last.
 */
export function restoreRow(rows: readonly Row[], { row, before, after, section }: Removed, sectionMax: number): Row[] {
  if (rows.every(isBlank)) return [row];
  const above = rows.findIndex((r) => r.id === before);
  const below = rows.findIndex((r) => r.id === after);
  const near = [above < 0 ? -1 : above + 1, below].filter((at) => at >= 0);
  let at = near.find((n) => sectionAt(rows, n - 1, sectionMax) === section);
  if (at === undefined && (section === null || rows.some((r) => r.id === section && isSection(r.text, sectionMax)))) {
    const start = rows.findIndex((r) => r.id === section) + 1;
    const next = rows.findIndex((r, i) => i >= start && isSection(r.text, sectionMax));
    at = next < 0 ? rows.length : next;
  }
  at ??= near[0] ?? rows.length;
  return [...rows.slice(0, at), row, ...rows.slice(at)];
}

// «•2 uova» too: those signs are never part of a line. A dash or a star needs its space.
const BULLET = /^\s*(?:[•▪▫◦‣●○■□·]\uFE0E?\s*|[-–—*]\s+)/;
const NUMBERING = /^\s*\d+[.)]\s+/;
/** A step's number copied on a line of its own: it belongs to the line after. */
const LONE_NUMBER = /^\s*\d{1,2}[.)]?\s*$/;

/**
 * A row's text once it holds line breaks (Enter, or several lines pasted): one text per row,
 * and where the caret goes. Empty lines go, except the one being written: Enter at the end
 * opens the row after, Enter at the start the row before. Pasted bullets go too, and the
 * numbers of steps (`numbered`), which the form writes itself.
 */
export function splitLines(value: string, caret: number, numbered: boolean): { texts: string[]; at: number; caret: number } {
  const before = value.slice(0, caret).replace(/\r\n/g, "\n");
  let lines = value.split(/\r?\n/);
  let line = before.split("\n").length - 1;
  let column = before.length - (before.lastIndexOf("\n") + 1);
  if (lines.length === 2 && lines[0]!.trim() === "" && lines[1]!.trim() !== "" && line === 1 && column === 0) {
    line = 0;
  }
  if (numbered) {
    lines = lines.map((l, i) => {
      if (!LONE_NUMBER.test(l) || !lines.slice(i + 1).some((next) => next.trim() !== "")) return l;
      if (i === line) {
        line = lines.findIndex((next, n) => n > i && next.trim() !== "" && !LONE_NUMBER.test(next));
        if (line < 0) line = i;
        column = 0;
      }
      return "";
    });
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
