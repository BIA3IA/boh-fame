import type { ItemPatch, ShoppingItem } from "@boh/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "../../components/ui/Button.tsx";
import { Disclosure } from "../../components/ui/Disclosure.tsx";
import { cap, keepDots } from "../../lib/text.ts";
import f from "../forms.module.css";
import styles from "./lists.module.css";
import { countLabel, needText } from "./text.ts";

type OnPatch = (patch: Omit<ItemPatch, "expectedVersion">) => Promise<unknown>;

const FAILED = "Non siamo riusciti a salvare: riprova.";

/** One answer at a time, with its error beside the buttons. */
function useAnswer(onPatch: OnPatch, busy: boolean) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const answer = (patch: Pick<ItemPatch, "pantryAnswer" | "removed">) => {
    if (saving || busy) return;
    setSaving(true);
    setError(null);
    onPatch(patch)
      .catch((err: unknown) => setError(err instanceof Error ? err.message : FAILED))
      .finally(() => setSaving(false));
  };
  return { answer, error, disabled: saving || busy };
}

/**
 * The pantry has some, and nobody knows whether it is enough or still good (docs/algoritmi/spesa.md
 * §4.3): whoever shops says it with one tap. `shared`: a room's list, made of what everybody brings.
 */
export function PantryQuestion({ item, shared, busy, onPatch }: { item: ShoppingItem; shared: boolean; busy: boolean; onPatch: OnPatch }) {
  const { answer, error, disabled } = useAnswer(onPatch, busy);
  const text = shared
    ? "Qualcuno ce l'ha, ma non sappiamo se basta."
    : item.content?.pantryCheck?.reason === "past_usual_life"
      ? "In dispensa c'è da più del solito: guarda se è ancora buono."
      : "In dispensa c'è, ma non sappiamo se basta.";
  return (
    <div className={styles.toCheck} role="group" aria-label={`Da controllare: ${item.name}`}>
      <span>{text}</span>
      <span className={styles.answers}>
        <Button variant="secondary" aria-label={`C'è: ${item.name}`} aria-disabled={disabled || undefined} onClick={() => answer({ pantryAnswer: "have" })}>
          C'è
        </Button>
        <Button variant="secondary" aria-label={`Da comprare: ${item.name}`} aria-disabled={disabled || undefined} onClick={() => answer({ pantryAnswer: "buy" })}>
          Da comprare
        </Button>
      </span>
      {error ? <span role="alert">{error}</span> : null}
    </div>
  );
}

/** A row that is not to buy, with the one button that puts it back. `back` null: whoever looks can't. */
function QuietRow({ item, busy, back, onPatch }: { item: ShoppingItem; busy: boolean; back: { label: string; patch: Pick<ItemPatch, "pantryAnswer" | "removed"> } | null; onPatch: OnPatch }) {
  const { answer, error, disabled } = useAnswer(onPatch, busy);
  const need = needText(item);
  return (
    <li className={styles.item} data-item={item.id}>
      <div className={styles.atHome}>
        <span className={styles.atHomeText}>
          <span>{cap(item.name)}</span>
          {need ? <span className={styles.muted}>{keepDots(need)}</span> : null}
          {error ? (
            <span role="alert" className={styles.warn}>
              {error}
            </span>
          ) : null}
        </span>
        {back ? (
          <Button variant="secondary" aria-label={`${back.label}: ${item.name}`} aria-disabled={disabled || undefined} onClick={() => answer(back.patch)}>
            {back.label}
          </Button>
        ) : null}
      </div>
    </li>
  );
}

/** What somebody checked and found: not to buy, and one tap away from the list. */
export function AtHomeRows({ items, busy, onPatch }: { items: ShoppingItem[]; busy: boolean; onPatch: (item: ShoppingItem) => OnPatch }) {
  if (items.length === 0) return null;
  return (
    <section className={styles.department} aria-labelledby="at-home">
      <h2 id="at-home" className={styles.departmentTitle}>
        Ci sono già
      </h2>
      <p className={f.hint}>Controllate: non serve comprarle.</p>
      <ul className={styles.items}>
        {items.map((i) => (
          <QuietRow key={i.id} item={i} busy={busy} back={{ label: "Da comprare", patch: { pantryAnswer: "buy" } }} onPatch={onPatch(i)} />
        ))}
      </ul>
    </section>
  );
}

/** What a recipe asks for and somebody took off the list: closed, and there to put it back. */
export function RemovedRows({ items, busy, canPutBack = true, onPatch }: { items: ShoppingItem[]; busy: boolean; canPutBack?: boolean; onPatch: (item: ShoppingItem) => OnPatch }) {
  if (items.length === 0) return null;
  return (
    <div data-removed className={styles.noPrint}>
      <Disclosure look="box" heading="h2" title="Tolte dalla lista" hint={countLabel(items.length)}>
        <ul className={styles.items}>
          {items.map((i) => (
            <QuietRow key={i.id} item={i} busy={busy} back={canPutBack ? { label: "Rimetti", patch: { removed: false } } : null} onPatch={onPatch(i)} />
          ))}
        </ul>
      </Disclosure>
    </div>
  );
}

/** What was asked for a row, and how one sees that it has happened. */
type Change = Pick<ItemPatch, "pantryAnswer" | "removed"> | "deleted";

const happened = (change: Change, item: ShoppingItem | undefined): boolean => {
  if (change === "deleted") return !item;
  if (!item) return false;
  if (change.removed !== undefined) return !!item.content?.removed === change.removed;
  return item.content?.pantryCheck?.answer === change.pantryAnswer;
};

/**
 * The buttons go with the question, and the row may go to another section: the focus they had
 * follows the row, without moving the page. Taken off the list there is no row to follow: it goes to the
 * header of its card, or of «Tolte dalla lista». Whoever is somewhere else keeps their place.
 */
export function useFollowAnswered(items: ShoppingItem[] | undefined) {
  const wanted = useRef<{ id: string; change: Change; card: Element | null } | null>(null);
  useEffect(() => {
    const w = wanted.current;
    if (!w || !items || !happened(w.change, items.find((i) => i.id === w.id))) return;
    wanted.current = null;
    if (document.activeElement && document.activeElement !== document.body) return;
    const focus = (el: Element | null | undefined) => (el instanceof HTMLElement ? (el.focus({ preventScroll: true }), true) : false);
    if (w.change === "deleted" || w.change.removed) {
      const header = w.card?.isConnected && !w.card.closest("[hidden]") ? w.card.querySelector("button") : null;
      focus(header ?? document.querySelector("[data-removed] button"));
      return;
    }
    // Seen by recipe, the same food can be in more than one card.
    const rows = [...document.querySelectorAll(`[data-item="${w.id}"]`)];
    focus((rows.find((r) => w.card?.contains(r)) ?? rows[0])?.querySelector(":is(input, button)"));
  }, [items]);
  return useCallback((id: string, change: Change) => {
    if (change !== "deleted" && !change.pantryAnswer && change.removed === undefined) return;
    wanted.current = { id, change, card: document.activeElement?.closest("[data-aisle]") ?? null };
  }, []);
}
