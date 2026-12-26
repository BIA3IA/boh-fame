import type { IngredientRef } from "@boh/contracts";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useDebounced } from "../../lib/hooks.ts";
import { suggestQuery } from "../../lib/queries.ts";
import f from "../../features/forms.module.css";
import { quoted } from "../../features/foods/copy.ts";
import { Button } from "../ui/Button.tsx";
import styles from "./IngredientPicker.module.css";
import { NewFoodWindow } from "./NewFoodWindow.tsx";

/**
 * Combobox over /ingredients/suggest (ARIA 1.2 pattern): type, move with the
 * arrows, Enter to choose. Choosing is explicit: a typed name alone is never
 * turned into an ingredient (spec §9.6).
 */
export function IngredientPicker({
  label,
  value,
  onChange,
  required,
  trailing,
  exclude,
  autoFocus,
  canAdd,
}: {
  label: string;
  value: IngredientRef | null;
  onChange: (v: IngredientRef | null) => void;
  required?: boolean;
  /** A button on the field's own line, such as the barcode. */
  trailing?: ReactNode;
  /** A food that makes no sense here (it is the other one of the pair): never proposed. */
  exclude?: IngredientRef;
  /** Takes the focus when it appears. */
  autoFocus?: boolean;
  /** Where an account picks a food for itself: one we don't know can be added on the spot. */
  canAdd?: boolean;
}) {
  const inputId = useId();
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [text, setText] = useState(value?.name ?? "");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [adding, setAdding] = useState<string | null>(null);
  const q = useDebounced(text.trim(), 200);
  const suggest = useQuery({ ...suggestQuery(q), placeholderData: keepPreviousData });
  const found = q.length >= 2 ? (suggest.data?.items ?? []) : [];
  const items = exclude ? found.filter((i) => i.id !== exclude.id) : found;
  const shown = open && items.length > 0 && value?.name !== text;
  // The list on screen is for an older text (debounce running, or the previous answer kept
  // while the new one comes): Enter must not pick from it, and «Non conosciamo» must wait.
  const stale = q !== text.trim() || suggest.isPlaceholderData;

  const choose = (item: IngredientRef) => {
    onChange(item);
    setText(item.name);
    setOpen(false);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setOpen(true);
      setActive((a) => Math.max(0, Math.min(a + 1, items.length - 1)));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => Math.max(a - 1, 0));
    } else if (e.key === "Enter" && shown) {
      e.preventDefault();
      const item = items[active];
      if (item && !stale) choose(item);
    } else if (e.key === "Escape") {
      // It closed the list: a panel around it stays.
      if (shown) e.preventDefault();
      setOpen(false);
    }
  };

  return (
    <div className={`${f.field} ${styles.wrap}`}>
      <label htmlFor={inputId} className={f.label}>
        {label}
      </label>
      <div className={styles.line}>
        <input
          ref={inputRef}
          id={inputId}
          className={f.input}
          role="combobox"
          aria-expanded={shown}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={shown && items[active] ? `${listId}-${active}` : undefined}
          aria-required={required}
          aria-busy={stale && text.trim().length >= 2 ? true : undefined}
          autoComplete="off"
          autoFocus={autoFocus}
          value={text}
          maxLength={80}
          placeholder="Scrivi almeno 2 lettere, es. spaghetti"
          onChange={(e) => {
            setText(e.target.value);
            setActive(0);
            setOpen(true);
            if (value && e.target.value !== value.name) onChange(null);
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 150)}
          onKeyDown={onKeyDown}
        />
        {trailing}
      </div>
      <ul id={listId} role="listbox" aria-label={label} className={styles.list} hidden={!shown} aria-busy={stale || undefined}>
        {items.map((item, i) => (
          <li
            key={item.id}
            id={`${listId}-${i}`}
            role="option"
            aria-selected={i === active}
            className={styles.option}
            onMouseDown={(e) => {
              e.preventDefault();
              choose(item);
            }}
          >
            {item.name}
          </li>
        ))}
      </ul>
      {q.length >= 2 && !stale && suggest.isSuccess && items.length === 0 && value === null ? (
        <>
          <p className={f.hint} role="status">
            {exclude && found.length > 0
              ? `Con «${q}» troviamo solo «${exclude.name}», che hai già scelto. Cerca un altro alimento.`
              : `Non conosciamo «${q}». Prova con un nome più semplice, ad esempio «farina» o «pomodoro»${canAdd ? ", oppure aggiungilo tu" : ""}.`}
          </p>
          {canAdd ? (
            <Button
              variant="secondary"
              className={styles.add}
              onClick={() => {
                // The button goes away once a food is chosen: the window gives the focus back to the field.
                inputRef.current?.focus();
                setAdding(q);
              }}
            >
              Aggiungi {quoted({ name: q })}
            </Button>
          ) : null}
        </>
      ) : null}
      {adding !== null ? (
        <NewFoodWindow
          name={adding}
          onAdded={(food) => {
            choose(food);
            setAdding(null);
          }}
          onUse={(food) => {
            choose(food);
            setAdding(null);
          }}
          onClose={() => setAdding(null)}
        />
      ) : null}
    </div>
  );
}
