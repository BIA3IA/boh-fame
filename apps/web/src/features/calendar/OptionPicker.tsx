import type { MealOption, MealSlot, OptionInput } from "@boh/contracts";
import { CALENDAR_LIMITS } from "@boh/contracts";
import { Check } from "lucide-react";
import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Button } from "../../components/ui/Button.tsx";
import { Icon } from "../../components/ui/Icon.tsx";
import f from "../forms.module.css";
import { houseLabel } from "../houses/data.ts";
import { type RecipePick, useRecipeSearch } from "./recipe-search.ts";
import { SlotSuggestions } from "./SlotSuggestions.tsx";
import styles from "./calendar.module.css";
import own from "./options.module.css";

/** What one picked: the option, its title for the message, and whether to share the recipe with the house first. */
export type PickedOption = { option: OptionInput; title: string; share: boolean };

/**
 * «Aggiungi un'opzione» and «Proponi un altro piatto» (docs/algoritmi/calendario-proposte.md
 * §12.4): three recipes from the engine for that place, a free text or a recipe one looks for, each row with its own button. Several options can go in
 * without closing; the ones already there say «Aggiunta». `mode` alternative: the first pick
 * opens the choice, and the sheet goes.
 */
export function OptionPicker({
  mode,
  place,
  house,
  title,
  level,
  open,
  room,
  message,
  busy,
  blocked,
  focusTitle,
  onPick,
  onPickAll,
  onClose,
}: {
  mode: "option" | "alternative";
  /** The meal and where it is, for «Proposte per questo posto»: its own table counts. */
  place: { calendarId: string; date: string; slot: MealSlot; mealId: string };
  house: { id: string; name: string } | null;
  title: string;
  /** The heading its title is; «Proposte per questo posto» is the one below. */
  level: 4 | 5;
  /** The options already open. */
  open: readonly MealOption[];
  /** How many more can go in. */
  room: number;
  /** What just happened, said next to the buttons: the top of the panel may be out of sight. */
  message: { tone: "success" | "error"; text: string } | null;
  busy: boolean;
  /** Why nothing more can be added; the list stays, its buttons don't. */
  blocked: string | null;
  /** Opened by a button of the panel: focus comes here. */
  focusTitle: boolean;
  onPick: (picked: PickedOption, done: () => void) => void;
  /** «Aggiungi tutte e tre»: the engine's recipes in one tap (§9.1). */
  onPickAll: (recipes: Array<{ id: string; title: string }>, done: () => void) => void;
  onClose: () => void;
}) {
  const [q, setQ] = useState("");
  const [text, setText] = useState("");
  const headingId = useId();
  const Title = `h${level}` as const;
  const Subtitle = level === 4 ? "h5" : "h6";
  const searchId = useId();
  const textId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const wantsFocus = useRef(focusTitle);
  useEffect(() => {
    if (wantsFocus.current) heading.current?.focus();
  }, []);
  // The button of a row goes when its recipe is added: focus stays on that row, on «Aggiunta».
  // Never on a field: on a phone it would open the keyboard.
  const lastAdded = useRef<string | null>(null);
  const onAdded = (row: string) => (el: HTMLSpanElement | null) => {
    if (!el || lastAdded.current !== row) return;
    lastAdded.current = null;
    if (document.activeElement === document.body) el.focus();
  };
  const textField = useRef<HTMLInputElement>(null);
  const textAdded = () => {
    setText("");
    // With an empty text the button is off. Whoever pressed Enter stays in the field, to write the next one.
    if (document.activeElement !== textField.current) heading.current?.focus();
  };
  const { results, options } = useRecipeSearch(house?.id ?? null, q);
  const verb = mode === "option" ? "Aggiungi come opzione" : house ? "Proponi" : "Aggiungi";
  const already = new Set(open.flatMap((o) => (o.recipe?.id ? [o.recipe.id] : [])));

  const onText = (e: FormEvent) => {
    e.preventDefault();
    const value = text.trim();
    if (value && !busy && !blocked) onPick({ option: { kind: "free", text: value }, title: value, share: false }, textAdded);
  };
  /** `list`: the same recipe can be both among the suggestions and among the found ones. */
  const action = (list: "suggested" | "found", r: RecipePick): ReactNode => {
    const row = `${list}:${r.id}`;
    if (already.has(r.id)) {
      return (
        <span ref={onAdded(row)} tabIndex={-1} className={own.added}>
          <Icon as={Check} size={16} /> Aggiunta
        </span>
      );
    }
    const label = r.needsShare && house ? `Condividi con ${houseLabel(house.name)} e proponi` : verb;
    return (
      <Button variant="secondary" aria-label={`${label}: ${r.title}`} disabled={busy || blocked !== null} onClick={() => onPick({ option: { kind: "recipe", recipeId: r.id }, title: r.title, share: r.needsShare }, () => (lastAdded.current = row))}>
        {label}
      </Button>
    );
  };

  return (
    <section className={own.picker} aria-labelledby={headingId}>
      <Title id={headingId} ref={heading} tabIndex={-1} className={styles.sectionTitle}>
        {title}
      </Title>
      {message ? (
        <p className={message.tone === "error" ? styles.noticeError : styles.notice} role={message.tone === "error" ? "alert" : "status"}>
          {message.text}
        </p>
      ) : null}
      {blocked ? <p className={f.hint}>{blocked}</p> : null}
      <div className={own.suggested}>
        <Subtitle className={f.label}>Proposte per questo posto</Subtitle>
        <SlotSuggestions
          key={`${place.date}:${place.slot}:${place.mealId}`}
          {...place}
          busy={busy}
          action={(r) => action("suggested", { id: r.id, title: r.title, tag: null, needsShare: false })}
          footer={(recipes, switching) => {
            const left = recipes.filter((r) => !already.has(r.id));
            if (mode !== "option" || left.length < 2 || left.length > room) return null;
            return (
              <Button variant="secondary" disabled={busy || switching} onClick={() => onPickAll(left, () => heading.current?.focus())}>
                {left.length === 3 ? "Aggiungi tutte e tre" : "Aggiungi tutte e due"}
              </Button>
            );
          }}
        />
      </div>
      <form className={styles.inlineForm} onSubmit={onText} noValidate>
        <div className={`${f.field} ${styles.shortField}`}>
          <label htmlFor={textId} className={f.label}>
            Voce libera
          </label>
          <input ref={textField} id={textId} className={f.input} value={text} maxLength={CALENDAR_LIMITS.freeText} onChange={(e) => setText(e.target.value)} placeholder="Es. pizza fuori, da mamma" autoComplete="off" />
          <p className={f.hint}>Non è una ricetta: non entra nella spesa.</p>
        </div>
        <Button type="submit" variant="secondary" disabled={!text.trim() || busy || blocked !== null}>
          {verb}
        </Button>
      </form>
      <div className={`${f.field} ${styles.shortField}`}>
        <label htmlFor={searchId} className={f.label}>
          Cerca tra le ricette
        </label>
        <input id={searchId} type="search" className={f.input} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Es. carbonara" autoComplete="off" />
      </div>
      {results.data ? (
        options.length === 0 ? (
          <p className={f.hint}>Nessuna ricetta con queste parole.</p>
        ) : (
          <ul className={own.list} aria-label="Ricette da proporre">
            {options.map((r) => (
              <li key={r.id} className={own.found}>
                <span className={own.foundTitle}>
                  {r.title}
                  {r.tag ? <span className={styles.resultTag}>{r.tag}</span> : null}
                </span>
                {action("found", r)}
                {r.needsShare && house ? <p className={f.hint}>È una tua ricetta privata: chi è in {houseLabel(house.name)} potrà aprirla, non modificarla.</p> : null}
              </li>
            ))}
          </ul>
        )
      ) : results.isError ? (
        <p className={f.hint}>Non riusciamo a cercare adesso. Riprova tra poco.</p>
      ) : null}
      <div className={`${styles.formActions} fill-rows`}>
        <Button variant="secondary" onClick={onClose}>
          {mode === "option" ? "Fatto" : "Lascia stare"}
        </Button>
      </div>
    </section>
  );
}
