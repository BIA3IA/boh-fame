import { ChevronDown, ChevronUp, Trash2 } from "lucide-react";
import { type KeyboardEvent, type RefObject, useId, useLayoutEffect, useRef, useState } from "react";
import { Button } from "../../components/ui/Button.tsx";
import { Icon } from "../../components/ui/Icon.tsx";
import f from "../forms.module.css";
import styles from "./form.module.css";
import { isBlank, newRow, type Removed, removedFrom, restoreRow, type Row, SECTION_MAX, splitLines } from "./rows.ts";

type Part = "text" | "up" | "down" | "remove";
/** A second tap this close to a removal is the same tap, now over the row that moved up. */
const DOUBLE_TAP_MS = 500;

interface Target {
  id: number;
  part: Part;
  caret?: number;
}

/**
 * Rows written one after the other, as on paper: Enter opens the next, several lines pasted
 * become as many rows, Backspace at the start joins the row above. Moving or removing a row
 * keeps the focus where the hand is, and a removed row can be put back.
 */
export function useRowsEditor(rows: Row[], onChange: (rows: Row[]) => void, kind: "ingredients" | "steps") {
  const numbered = kind === "steps";
  const sectionMax = SECTION_MAX[kind];
  const list = useRef<HTMLElement>(null);
  const pending = useRef<Target | null>(null);
  const [removed, setRemoved] = useState<Removed | null>(null);
  const removedAt = useRef(-Infinity);
  const [message, setMessage] = useState("");

  const focus = ({ id, part, caret }: Target) => {
    const el = list.current?.querySelector<HTMLElement>(`[data-row="${id}"] [data-part="${part}"]`);
    el?.focus();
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
    onChange(next);
  };

  const write = (i: number, value: string, caret: number) => {
    const row = rows[i]!;
    if (!value.includes("\n")) return change(rows.map((r) => (r === row ? { ...row, text: value } : r)));
    const split = splitLines(value, caret, numbered);
    const after = rows[i + 1];
    // Enter at the end with an empty row already below: go there, not one more.
    if (split.at > 0 && split.at === split.texts.length - 1 && split.texts[split.at]!.trim() === "" && after && isBlank(after)) split.texts.pop();
    // The row keeps its id with the first text, so its field stays the same element.
    const made = split.texts.map((text, n) => (n === 0 ? { ...row, text } : newRow(text)));
    const target = made[split.at] ?? after!;
    change([...rows.slice(0, i), ...made, ...rows.slice(i + 1)], { id: target.id, part: "text", caret: split.caret });
  };

  const move = (i: number, by: -1 | 1, target: Omit<Target, "id">) => {
    const to = i + by;
    if (to < 0 || to >= rows.length) return;
    const next = [...rows];
    [next[i], next[to]] = [next[to]!, next[i]!];
    setMessage(`Riga spostata: ora è la ${to + 1} di ${rows.length}.`);
    change(next, { ...target, id: rows[i]!.id });
  };

  const remove = (i: number) => {
    const now = performance.now();
    if (now - removedAt.current < DOUBLE_TAP_MS) return;
    removedAt.current = now;
    const row = rows[i]!;
    // An empty row has nothing to give back: the last written one stays restorable.
    if (!isBlank(row)) setRemoved(removedFrom(rows, i, sectionMax));
    setMessage(isBlank(row) ? "" : `Riga eliminata: «${row.text.trim()}».`);
    const next = rows.filter((r) => r !== row);
    if (!next.length) {
      const empty = newRow();
      return change([empty], { id: empty.id, part: "text" });
    }
    // On a touch screen a field would open the keyboard at every removal: a button of the same row keeps the place.
    const touch = window.matchMedia?.("(pointer: coarse)").matches ?? false;
    change(next, { id: next[Math.min(i, next.length - 1)]!.id, part: touch ? "up" : "text" });
  };

  const undo = () => {
    if (!removed) return;
    const next = restoreRow(rows, removed, sectionMax);
    setRemoved(null);
    setMessage("");
    change(next, { id: removed.row.id, part: "text", caret: removed.row.text.length });
  };

  const add = () => {
    const last = rows.at(-1);
    if (last && isBlank(last)) return focus({ id: last.id, part: "text" });
    const row = newRow();
    change([...rows, row], { id: row.id, part: "text" });
  };

  const onKeyDown = (i: number, e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    const el = e.currentTarget;
    const collapsed = el.selectionStart === el.selectionEnd;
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
    } else if (e.key === "Backspace" && above && collapsed && el.selectionStart === 0) {
      e.preventDefault();
      // Held down, it stops at the start of its row instead of eating the ones above.
      if (e.repeat) return;
      const joined = { ...above, text: above.text + rows[i]!.text };
      change([...rows.slice(0, i - 1), joined, ...rows.slice(i + 1)], { id: above.id, part: "text", caret: above.text.length });
    }
  };

  return { rows, list, write, move, remove, undo, add, onKeyDown, removed, message };
}

export type RowsEditor = ReturnType<typeof useRowsEditor>;

/** The field of a row: grows with its text, so a long line is read whole on a phone too. */
export function RowField({ editor, index, label, placeholder, invalid, error }: { editor: RowsEditor; index: number; label: string; placeholder?: string; invalid?: boolean; error?: string }) {
  const errorId = useId();
  const { text } = editor.rows[index]!;
  return (
    <div className={styles.rowField}>
      <div className={styles.grow} data-value={text || placeholder}>
        <textarea
          data-part="text"
          className={f.input}
          rows={1}
          // «Invio» on a phone's keyboard, not «Avanti»: Android would skip to the buttons.
          enterKeyHint="enter"
          aria-label={label}
          aria-invalid={invalid || !!error || undefined}
          aria-describedby={error ? errorId : undefined}
          placeholder={placeholder}
          value={text}
          onChange={(e) => editor.write(index, e.target.value, e.target.selectionStart)}
          onKeyDown={(e) => editor.onKeyDown(index, e)}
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

/** Move up, move down, remove. `name`: «ingrediente 2», «passaggio 3». */
export function RowActions({ editor, index, name }: { editor: RowsEditor; index: number; name: string }) {
  const first = index === 0;
  const last = index === editor.rows.length - 1;
  return (
    <div className={styles.rowActions}>
      <button type="button" data-part="up" aria-label={`Sposta su ${name}`} title="Sposta su (Alt e freccia su)" aria-disabled={first} onClick={() => editor.move(index, -1, { part: "up" })}>
        <Icon as={ChevronUp} />
      </button>
      <button type="button" data-part="down" aria-label={`Sposta giù ${name}`} title="Sposta giù (Alt e freccia giù)" aria-disabled={last} onClick={() => editor.move(index, 1, { part: "down" })}>
        <Icon as={ChevronDown} />
      </button>
      <button type="button" data-part="remove" aria-label={`Elimina ${name}`} title="Elimina" onClick={() => editor.remove(index)}>
        <Icon as={Trash2} />
      </button>
    </div>
  );
}

const short = (text: string) => (text.length > 40 ? `${text.slice(0, 39).trimEnd()}…` : text);

/** Below the rows: one more, and the way back after a removal. */
export function RowsFooter({ editor, addLabel }: { editor: RowsEditor; addLabel: string }) {
  const what = useId();
  return (
    <div className={styles.rowsFooter}>
      <Button variant="secondary" onClick={editor.add}>
        {addLabel}
      </Button>
      <p className="visually-hidden" role="status">
        {editor.message}
      </p>
      {editor.removed ? (
        <>
          <p id={what} className={f.hint}>
            Eliminata: «{short(editor.removed.row.text.trim())}»
          </p>
          <Button variant="secondary" aria-describedby={what} onClick={editor.undo}>
            Ripristina la riga eliminata
          </Button>
        </>
      ) : null}
    </div>
  );
}

export const listRef = <T extends HTMLElement>(editor: RowsEditor) => editor.list as RefObject<T | null>;
