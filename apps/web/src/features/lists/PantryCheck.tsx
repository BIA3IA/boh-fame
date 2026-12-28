import type { ItemPatch, PantryAnswer, ShoppingItem } from "@boh/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "../../components/ui/Button.tsx";
import { cap, keepDots } from "../../lib/text.ts";
import f from "../forms.module.css";
import styles from "./lists.module.css";
import { needText } from "./text.ts";

type OnPatch = (patch: Omit<ItemPatch, "expectedVersion">) => Promise<unknown>;

const FAILED = "Non siamo riusciti a salvare: riprova.";

/** One answer at a time, with its error beside the buttons. */
function useAnswer(onPatch: OnPatch, busy: boolean) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const answer = (pantryAnswer: PantryAnswer) => {
    if (saving || busy) return;
    setSaving(true);
    setError(null);
    onPatch({ pantryAnswer })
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
        <Button variant="secondary" aria-label={`C'è: ${item.name}`} aria-disabled={disabled || undefined} onClick={() => answer("have")}>
          C'è
        </Button>
        <Button variant="secondary" aria-label={`Da comprare: ${item.name}`} aria-disabled={disabled || undefined} onClick={() => answer("buy")}>
          Da comprare
        </Button>
      </span>
      {error ? <span role="alert">{error}</span> : null}
    </div>
  );
}

function AtHomeRow({ item, busy, onPatch }: { item: ShoppingItem; busy: boolean; onPatch: OnPatch }) {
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
        <Button variant="secondary" aria-label={`Da comprare: ${item.name}`} aria-disabled={disabled || undefined} onClick={() => answer("buy")}>
          Da comprare
        </Button>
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
          <AtHomeRow key={i.id} item={i} busy={busy} onPatch={onPatch(i)} />
        ))}
      </ul>
    </section>
  );
}

/**
 * The buttons go with the question, and the row may go to another section: the focus they had
 * follows the row, without moving the page. Whoever is somewhere else keeps their place.
 */
export function useFollowAnswered(items: ShoppingItem[] | undefined) {
  const wanted = useRef<{ id: string; answer: PantryAnswer; card: Element | null } | null>(null);
  useEffect(() => {
    const w = wanted.current;
    if (!w || items?.find((i) => i.id === w.id)?.content?.pantryCheck?.answer !== w.answer) return;
    wanted.current = null;
    if (document.activeElement && document.activeElement !== document.body) return;
    // Seen by recipe, the same food can be in more than one card.
    const rows = [...document.querySelectorAll(`[data-item="${w.id}"]`)];
    (rows.find((r) => w.card?.contains(r)) ?? rows[0])?.querySelector<HTMLElement>(":is(input, button)")?.focus({ preventScroll: true });
  }, [items]);
  return useCallback((id: string, patch: Pick<ItemPatch, "pantryAnswer">) => {
    if (patch.pantryAnswer) wanted.current = { id, answer: patch.pantryAnswer, card: document.activeElement?.closest("[data-aisle]") ?? null };
  }, []);
}
