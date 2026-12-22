import { ChevronDown, ChevronUp, Heading, Trash2 } from "lucide-react";
import { type KeyboardEvent, type RefObject, useId, useLayoutEffect, useRef, useState } from "react";
import { Button } from "../../components/ui/Button.tsx";
import { ActionMenu } from "../../components/ui/Menu.tsx";
import f from "../forms.module.css";
import styles from "./form.module.css";
import { asPart, fitName, isBlank, isSection, newRow, type Removed, removedFrom, restoreRow, type Row, SECTION_MAX, splitLines, splitRow, withFreeRow, writtenRows } from "./rows.ts";

type Part = "text" | "menu";

interface Target {
  id: number;
  part: Part;
  caret?: number;
}

/**
 * Rows written one after the other, as on paper: the last one is always empty, writing in it
 * opens another; Enter opens the next, several lines pasted become as many rows, Backspace at
 * the start joins the row above. Moving or removing a row keeps the focus where the hand is,
 * and a removed row can be put back.
 */
export function useRowsEditor(rows: Row[], onChange: (rows: Row[]) => void, kind: "ingredients" | "steps") {
  const numbered = kind === "steps";
  const sectionMax = SECTION_MAX[kind];
  const sheet = useRef<HTMLDivElement>(null);
  const pending = useRef<Target | null>(null);
  const [removed, setRemoved] = useState<Removed | null>(null);
  const [message, setMessage] = useState("");
  const written = writtenRows(rows);

  const focus = ({ id, part, caret }: Target) => {
    const find = (selector: string) => sheet.current?.querySelector<HTMLElement>(selector);
    // With no row left to stay on (the last one removed on a phone), the way back is what remains.
    const el = find(`[data-row="${id}"] [data-part="${part}"]`) ?? find('[data-part="undo"]');
    if (!el) return;
    el.focus();
    // The menu the row was moved from may still be closing, and hold the focus.
    if (document.activeElement !== el) requestAnimationFrame(() => el.focus());
    if (el instanceof HTMLTextAreaElement && caret !== undefined) el.setSelectionRange(caret, caret);
  };
  // After the rows have changed on screen: a moved row loses the focus, a new one never had it.
  useLayoutEffect(() => {
    if (!pending.current) return;
    focus(pending.current);
    pending.current = null;
  });
  const change = (next: Row[], target?: Target) => {
    pending.current = target ?? null;
    onChange(withFreeRow(next));
  };

  const write = (i: number, value: string, caret: number) => {
    const row = rows[i]!;
    // The longest name the domain reads as one, its «:» aside.
    const limit = sectionMax - 1;
    if (!value.includes("\n")) {
      const over = row.section ? value.length - limit : 0;
      if (over <= 0) return change(rows.map((r) => (r === row ? { ...row, text: value } : r)));
      // As a full field does: what does not fit of what was just written stays out.
      const kept = Math.max(0, caret - over);
      return change(rows.map((r) => (r === row ? { ...row, text: (value.slice(0, kept) + value.slice(caret)).slice(0, limit) } : r)), { id: row.id, part: "text", caret: kept });
    }
    const split = row.section ? fitName(splitLines(value, caret, numbered), limit) : splitLines(value, caret, numbered);
    const after = rows[i + 1];
    // Enter at the end with an empty row already below: go there, not one more.
    if (split.at > 0 && split.at === split.texts.length - 1 && split.texts[split.at]!.trim() === "" && after && !after.section && isBlank(after)) split.texts.pop();
    const made = splitRow(row, split.texts, split.at, sectionMax);
    const target = made[split.at] ?? after!;
    change([...rows.slice(0, i), ...made, ...rows.slice(i + 1)], { id: target.id, part: "text", caret: split.caret });
  };

  /** Out of a row: «Per la crema:» written by hand becomes the part it means. */
  const leave = (i: number) => {
    const row = rows[i];
    if (!row) return;
    const part = asPart(row, sectionMax);
    if (part !== row) onChange(withFreeRow(rows.map((r) => (r === row ? part : r))));
  };

  const move = (i: number, by: -1 | 1, target: Omit<Target, "id">) => {
    const to = i + by;
    if (i >= written.length || to < 0 || to >= written.length) return;
    const next = [...rows];
    [next[i], next[to]] = [next[to]!, next[i]!];
    setMessage(`Riga spostata: ora è la ${to + 1} di ${written.length}.`);
    change(next, { ...target, id: rows[i]!.id });
  };

  const remove = (i: number) => {
    const row = rows[i]!;
    // An empty row has nothing to give back: the last written one stays restorable.
    if (!isBlank(row)) setRemoved(removedFrom(rows, i, sectionMax));
    setMessage(isBlank(row) ? "" : `Riga tolta: «${row.text.trim()}».`);
    const next = withFreeRow(rows.filter((r) => r !== row));
    // On a touch screen a field would open the keyboard at every removal: the menu of a row keeps the place.
    const touch = window.matchMedia?.("(pointer: coarse)").matches ?? false;
    const near = next[touch ? Math.min(i, next.length - 2) : i] ?? next[0]!;
    change(next, { id: near.id, part: touch ? "menu" : "text" });
  };

  const undo = () => {
    if (!removed) return;
    const next = restoreRow(written, removed, sectionMax);
    setRemoved(null);
    setMessage("");
    change(next, { id: removed.row.id, part: "text", caret: removed.row.text.length });
  };

  /** A part starts at row `i`: its name is written there, the rows below belong to it. */
  const addSection = (i = written.length) => {
    // Its empty name is already there, at that row or just above.
    const waiting = [rows[i], rows[i - 1]].find((r) => r?.section && isBlank(r));
    if (waiting) return focus({ id: waiting.id, part: "text" });
    const row = newRow("", true);
    change([...rows.slice(0, i), row, ...rows.slice(i)], { id: row.id, part: "text" });
  };

  const onKeyDown = (i: number, e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    const el = e.currentTarget;
    const collapsed = el.selectionStart === el.selectionEnd;
    const row = rows[i]!;
    const above = rows[i - 1];
    const below = rows[i + 1];
    const vertical = e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0;
    if (vertical && e.altKey) {
      e.preventDefault();
      move(i, vertical, { part: "text", caret: el.selectionStart });
    } else if (vertical && collapsed && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
      // From the edge of a row the arrows go on to the next one.
      if (vertical === -1 && above && el.selectionStart === 0) {
        e.preventDefault();
        focus({ id: above.id, part: "text", caret: above.text.length });
      } else if (vertical === 1 && below && el.selectionStart === el.value.length) {
        e.preventDefault();
        focus({ id: below.id, part: "text", caret: below.text.length });
      }
    } else if (e.key === "Backspace" && collapsed && el.selectionStart === 0 && (above || row.section)) {
      e.preventDefault();
      // Held down, it stops at the start of its row instead of eating the ones above.
      if (e.repeat) return;
      if (!above) {
        // The first row, meant as the name of a part: empty, it goes back to a plain one.
        if (isBlank(row)) change(rows.map((r) => (r === row ? { id: row.id, text: "" } : r)), { id: row.id, part: "text" });
        return;
      }
      const target: Target = { id: above.id, part: "text", caret: above.text.length };
      // The name of a part and a line never melt into one.
      if ([above, row].some((r) => r.section || isSection(r, sectionMax)) && !isBlank(above) && !isBlank(row)) return focus(target);
      const joined = isBlank(above) && !isBlank(row) ? { ...row, id: above.id, text: above.text + row.text } : { ...above, text: above.text + row.text };
      change([...rows.slice(0, i - 1), joined, ...rows.slice(i + 1)], target);
    }
  };

  return { rows, written: written.length, sectionMax, sheet, write, leave, move, remove, undo, addSection, onKeyDown, removed, message };
}

export type RowsEditor = ReturnType<typeof useRowsEditor>;

/** The field of a row: grows with its text, so a long line is read whole on a phone too. */
export function RowField({ editor, index, label, placeholder, invalid, error }: { editor: RowsEditor; index: number; label: string; placeholder?: string; invalid?: boolean; error?: string }) {
  const errorId = useId();
  const row = editor.rows[index]!;
  const hint = row.section ? "Come si chiama? Per la crema…" : placeholder;
  return (
    <div className={styles.rowField}>
      <div className={styles.grow} data-value={row.text || hint}>
        <textarea
          data-part="text"
          rows={1}
          // «Invio» on a phone's keyboard, not «Avanti»: Android would skip to the buttons.
          enterKeyHint="enter"
          aria-label={label}
          aria-invalid={invalid || !!error || undefined}
          aria-describedby={error ? errorId : undefined}
          placeholder={hint}
          value={row.text}
          onChange={(e) => editor.write(index, e.target.value, e.target.selectionStart)}
          onKeyDown={(e) => editor.onKeyDown(index, e)}
          onBlur={() => editor.leave(index)}
        />
      </div>
      {error ? (
        <p id={errorId} className={f.error}>
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** What is rarely needed, behind one button per row. `name`: «riga 3 degli ingredienti». The empty row has none. */
export function RowMenu({ editor, index, name }: { editor: RowsEditor; index: number; name: string }) {
  if (index >= editor.written) return null;
  const row = editor.rows[index]!;
  const section = row.section || isSection(row, editor.sectionMax);
  return (
    <ActionMenu
      label={`Altro, ${name}`}
      className={styles.rowMenu}
      data-part="menu"
      items={[
        { id: "up", label: "Sposta su", keys: "Alt + freccia su", icon: ChevronUp, disabled: index === 0, onAction: () => editor.move(index, -1, { part: "menu" }) },
        { id: "down", label: "Sposta giù", keys: "Alt + freccia giù", icon: ChevronDown, disabled: index === editor.written - 1, onAction: () => editor.move(index, 1, { part: "menu" }) },
        ...(section ? [] : [{ id: "part", label: "Inizia una parte da qui", icon: Heading, onAction: () => editor.addSection(index) }]),
        { id: "remove", label: "Togli", icon: Trash2, onAction: () => editor.remove(index) },
      ]}
    />
  );
}

const short = (text: string) => (text.length > 40 ? `${text.slice(0, 39).trimEnd()}…` : text);

/** What just happened, for screen readers, and the way back after a removal. */
export function RowsUndo({ editor }: { editor: RowsEditor }) {
  const what = useId();
  return (
    <>
      <p className="visually-hidden" role="status">
        {editor.message}
      </p>
      {editor.removed ? (
        <div className={styles.undo}>
          <p id={what} className={f.hint}>
            Tolta: «{short(editor.removed.row.text.trim())}»
          </p>
          <Button variant="secondary" data-part="undo" aria-describedby={what} onClick={editor.undo}>
            Rimettila
          </Button>
        </div>
      ) : null}
    </>
  );
}

/** Said once per group: the keys that move between the rows. */
export const ROWS_HELP = "Invio apre la riga dopo. Alt con freccia su o giù sposta la riga.";

export const sheetRef = (editor: RowsEditor) => editor.sheet as RefObject<HTMLDivElement | null>;
