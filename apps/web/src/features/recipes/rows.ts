/**
 * The ingredients and the steps of the recipe form as rows, one line each. The text of a row
 * is what the person wrote; the domain reads it (packages/domain/src/recipe-text.ts).
 */
export interface Row {
  id: number;
  text: string;
  /** The name of a part («Per la crema»): written without the «:» the domain wants. */
  section?: true;
}

let lastId = 0;
export const newRow = (text = "", section?: true): Row => (section ? { id: ++lastId, text, section } : { id: ++lastId, text });

/** Longest section header, «:» included, as the domain reads it (packages/domain/src/recipe-text.ts). */
export const SECTION_MAX = { ingredients: 81, steps: 60 } as const;

const isHeader = (text: string, max: number) => /^.{1,80}:$/.test(text.trim()) && text.trim().length <= max;
const partName = (text: string) => text.trim().replace(/\s*:+$/, "");

export const isBlank = (r: Row) => (r.section ? partName(r.text) : r.text.trim()) === "";

/** The line of a row, as the domain reads it. */
export const rowText = (r: Row) => (r.section ? `${partName(r.text)}:` : r.text);

/** The name of a part: made as one, or a line that ends with «:» («Per il sugo:»). */
export const isSection = (r: Row, max: number) => isHeader(rowText(r), max);

/** A line written by hand that turned out to be the name of a part, once left: the same row, as a part. */
export const asPart = (r: Row, max: number): Row => (!r.section && isSection(r, max) ? { id: r.id, text: partName(r.text), section: true } : r);

/** A written line as a row; «Per il sugo:» becomes the part «Per il sugo». */
const rowFromLine = (line: string, max: number) => (isHeader(line, max) ? newRow(partName(line), true) : newRow(line));

/** The rows without the empty one at the end, where the next line is written. */
export const writtenRows = (rows: readonly Row[]) => rows.slice(0, rows.findLastIndex((r) => r.section || !isBlank(r)) + 1);

/** Exactly one empty row at the end: writing in it makes it a row, and another one opens. */
export function withFreeRow(rows: Row[]): Row[] {
  const written = writtenRows(rows);
  return rows.length === written.length + 1 ? rows : [...written, rows[written.length] ?? newRow()];
}

/** One row per written line, then the empty one. */
export const rowsFromText = (text: string, max: number = SECTION_MAX.ingredients): Row[] =>
  withFreeRow(
    text
      .split(/\r?\n/)
      .filter((l) => l.trim() !== "")
      .map((l) => rowFromLine(l, max)),
  );

export const rowsToText = (rows: readonly Row[]) =>
  rows
    .filter((r) => !isBlank(r))
    .map(rowText)
    .join("\n");

/** The rows the domain reads as lines, in order: neither empty nor a section. */
export const lineRows = (rows: readonly Row[], sectionMax: number) => rows.filter((r) => !isBlank(r) && !isSection(r, sectionMax));

/**
 * The texts a row was split into (Enter, a paste) as rows. The first keeps the id, so its field
 * stays the same element; the name of a part stays one; a finished line that ends with «:»
 * becomes one, while the line still being written (`at`) is left alone.
 */
export function splitRow(row: Row, texts: readonly string[], at: number, sectionMax: number): Row[] {
  const name = row.section ? Math.max(0, texts.findIndex((t) => t.trim() !== "")) : -1;
  return texts.map((text, n) => {
    const made = n === name ? newRow(text, true) : n === at ? newRow(text) : rowFromLine(text, sectionMax);
    return n === 0 ? { ...made, id: row.id } : made;
  });
}

/**
 * Lines pasted in the name of a part: the first is the name, and only as much of it as the domain
 * reads as one (`limit`); what is left of it goes on a row of its own, so nothing pasted is lost.
 */
export function fitName(split: { texts: string[]; at: number; caret: number }, limit: number): { texts: string[]; at: number; caret: number } {
  const n = split.texts.findIndex((t) => t.trim() !== "");
  const name = split.texts[n];
  if (name === undefined || name.length <= limit) return split;
  const space = name.lastIndexOf(" ", limit);
  const cut = space > 0 ? space : limit;
  const rest = name.slice(cut).trimStart();
  const texts = [...split.texts.slice(0, n), name.slice(0, cut), ...(rest ? [rest] : []), ...split.texts.slice(n + 1)];
  if (!rest || split.at < n || (split.at === n && split.caret <= cut)) return { ...split, texts };
  return split.at === n ? { texts, at: n + 1, caret: Math.max(0, split.caret - (name.length - rest.length)) } : { ...split, texts, at: split.at + 1 };
}

/** A removed row with what was around it, to put it back even after the others have moved. */
export interface Removed {
  row: Row;
  before: number | null;
  after: number | null;
  /** The section it was in; null above the first one. */
  section: number | null;
}

const sectionAt = (rows: readonly Row[], i: number, max: number) => rows.slice(0, i + 1).findLast((r) => isSection(r, max))?.id ?? null;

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
  if (at === undefined && (section === null || rows.some((r) => r.id === section && isSection(r, sectionMax)))) {
    const start = rows.findIndex((r) => r.id === section) + 1;
    const next = rows.findIndex((r, i) => i >= start && isSection(r, sectionMax));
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
