import type { RoomMode, RoomView } from "@boh/contracts";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown } from "lucide-react";
import { type FormEvent, useId, useState } from "react";
import { Button } from "../../components/ui/Button.tsx";
import { Icon } from "../../components/ui/Icon.tsx";
import { Select } from "../../components/ui/Select.tsx";
import { Chip, Stepper } from "../../components/ui/Controls.tsx";
import { api } from "../../lib/api.ts";
import { salesContextsQuery } from "../../lib/queries.ts";
import f from "../forms.module.css";
import { euro, parseEuroToCents } from "../pricing/format.ts";
import { ConstraintsEditor, type ConstraintsDraft, draftOf, toConstraints } from "./ConstraintsEditor.tsx";
import { MODE_LABELS } from "./data.ts";
import { useRoomAction, withRoomVersion } from "./hooks.ts";
import styles from "./rooms.module.css";

const TIMES: Array<number | null> = [null, 20, 30, 45, 60, 90];

const centsText = (c: number) => (c / 100).toFixed(2).replace(".", ",").replace(/,00$/, "");

/**
 * Host-only settings (spec §14.2): who eats, how long, where to shop, the
 * budget and the diners who do not vote. Changing them during a vote
 * invalidates the round: its quorum and quotes were frozen with the old ones.
 */
export function SettingsPanel({ room }: { room: RoomView }) {
  const s = room.settings;
  const ids = { name: useId(), budget: useId() };
  const stores = useQuery(salesContextsQuery(""));
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(room.name ?? "");
  const [mode, setMode] = useState<RoomMode>(room.mode);
  // Unchecked: the diners follow who is in the room; checked: the host's own number.
  const [fixed, setFixed] = useState(s.peopleFixed);
  const [diners, setDiners] = useState(s.people);
  const [minutes, setMinutes] = useState<number | null>(s.maxTotalMinutes);
  const [store, setStore] = useState<string>(s.salesContextId ?? "");
  const [budget, setBudget] = useState(s.budget ? centsText(s.budget.amountCents) : "");
  const [strict, setStrict] = useState(s.budget?.strict ?? false);
  const [guests, setGuests] = useState<ConstraintsDraft>(() =>
    draftOf(s.representedGuestConstraints ?? { diet: null, excludedIngredientIds: [], allergens: [] }, room.ingredientNames),
  );
  const [budgetError, setBudgetError] = useState<string | null>(null);
  const [saved, setSaved] = useState("");

  const save = useRoomAction(
    room.id,
    (body: object) => withRoomVersion(room.version, (expectedVersion) => api<RoomView>(`/rooms/${room.id}`, { method: "PATCH", body: { ...body, expectedVersion } })),
    () => setSaved("Impostazioni salvate."),
  );

  const reset = () => {
    setName(room.name ?? "");
    setMode(room.mode);
    setFixed(s.peopleFixed);
    setDiners(s.people);
    setMinutes(s.maxTotalMinutes);
    setStore(s.salesContextId ?? "");
    setBudget(s.budget ? centsText(s.budget.amountCents) : "");
    setStrict(s.budget?.strict ?? false);
    setGuests(draftOf(s.representedGuestConstraints ?? { diet: null, excludedIngredientIds: [], allergens: [] }, room.ingredientNames));
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (save.isPending) return;
    setSaved("");
    const cents = budget.trim() ? parseEuroToCents(budget) : null;
    if (budget.trim() && cents === null) {
      setBudgetError("Scrivi una cifra in euro, per esempio 25 o 25,50.");
      return;
    }
    setBudgetError(null);
    save.mutate({
      name: name.trim() || null,
      mode,
      settings: {
        people: fixed ? diners : null,
        maxTotalMinutes: minutes,
        salesContextId: store || null,
        budget: cents === null ? null : { amountCents: cents, strict },
        representedGuestConstraints: toConstraints(guests),
      },
    });
  };

  const storeItems = stores.data?.items ?? [];
  const summary = [
    `${s.people} a tavola${s.peopleFixed ? "" : " (chi è nella stanza)"}`,
    s.maxTotalMinutes ? `max ${s.maxTotalMinutes} min` : null,
    s.storeName,
    s.budget ? `budget ${euro(s.budget.amountCents)}` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <details
      className={styles.settings}
      open={open}
      onToggle={(e) => {
        const isOpen = (e.currentTarget as HTMLDetailsElement).open;
        setOpen(isOpen);
        if (isOpen) reset();
      }}
    >
      <summary>
        <span className={styles.panelTitle}>
          Impostazioni <Icon as={ChevronDown} size={18} className={styles.summaryChevron} />
        </span>
        <span className={styles.summaryHint}>{summary}</span>
      </summary>
      <form onSubmit={submit} className={styles.stack} noValidate>
        <div className={`${f.field} ${styles.field}`}>
          <label className={f.label} htmlFor={ids.name}>
            Nome della stanza
          </label>
          <input id={ids.name} className={f.input} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
        </div>
        <fieldset className={styles.plainFieldset}>
          <legend className={f.label}>Come scegliete</legend>
          <div className={styles.segmented}>
            {(["vote", "wheel"] as const).map((m) => (
              <label key={m} className={styles.segment}>
                <input type="radio" name={`${ids.name}-mode`} checked={mode === m} onChange={() => setMode(m)} />
                <span>{MODE_LABELS[m]}</span>
              </label>
            ))}
          </div>
        </fieldset>
        <fieldset className={styles.plainFieldset}>
          <legend className={f.label}>Persone a tavola</legend>
          <label className={f.radio}>
            <input type="checkbox" checked={!fixed} onChange={(e) => setFixed(!e.target.checked)} />
            Come chi è nella stanza ({room.members.length})
          </label>
          {fixed ? (
            <Stepper label="Quante siete" value={diners} min={1} max={50} onChange={setDiners} />
          ) : (
            <p className={f.hint}>Mangia anche chi non entra nella stanza? Togli la spunta e scrivi quanti siete.</p>
          )}
        </fieldset>
        <fieldset className={styles.plainFieldset}>
          <legend className={f.label}>Tempo massimo</legend>
          <div className={styles.chips}>
            {TIMES.map((t) => (
              <Chip key={t ?? "any"} pressed={minutes === t} onClick={() => setMinutes(t)}>
                {t === null ? "Nessun limite" : `${t} min`}
              </Chip>
            ))}
          </div>
        </fieldset>
        <Select
          label="Dove fate la spesa"
          className={styles.field}
          value={store}
          onChange={setStore}
          options={[
            { value: "", label: "Nessun negozio: niente prezzi" },
            ...storeItems.map((c) => ({ value: c.id, label: [c.retailerName, c.storeName, c.city].filter(Boolean).join(" · ") })),
          ]}
        />
        <div className={`${f.field} ${styles.field}`}>
          <label className={f.label} htmlFor={ids.budget}>
            Budget per tutti, in euro <span className={styles.optional}>(facoltativo)</span>
          </label>
          <input
            id={ids.budget}
            className={f.input}
            inputMode="decimal"
            value={budget}
            onChange={(e) => setBudget(e.target.value)}
            aria-invalid={budgetError ? true : undefined}
            aria-describedby={budgetError ? `${ids.budget}-error` : undefined}
          />
          {budgetError ? (
            <p className={f.error} id={`${ids.budget}-error`}>
              {budgetError}
            </p>
          ) : null}
          <label className={f.radio}>
            <input type="checkbox" checked={strict} onChange={(e) => setStrict(e.target.checked)} disabled={!budget.trim()} />
            Rigido: non proporre niente che lo superi
          </label>
        </div>
        <details className={styles.disclosure}>
          <summary>Altri a tavola che non votano</summary>
          <ConstraintsEditor legend="Vincoli di chi non vota" anyLabel="Nessun vincolo" excludeLabel="Qualcuno non mangia…" value={guests} onChange={setGuests} />
        </details>
        {room.state === "voting" ? <p className={styles.warn}>Salvando, il voto in corso si annulla: serve un nuovo round con le nuove impostazioni.</p> : null}
        {save.error ? (
          <p className={f.error} role="alert">
            {(save.error as Error).message}
          </p>
        ) : null}
        <div className={styles.inline}>
          {/* aria-disabled, not disabled: the button keeps focus while the settings are saved. */}
          <Button type="submit" aria-disabled={save.isPending || undefined}>
            {save.isPending ? "Salvo…" : "Salva"}
          </Button>
        </div>
        <p role="status" className={styles.statusLine}>
          {saved}
        </p>
      </form>
    </details>
  );
}
