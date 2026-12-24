import { ALLERGEN_LABELS, CALENDAR_LIMITS, type Allergen, type IngredientRef, type Meal, type MealGuest, type MealGuestCreate, type MealTable, type TablePerson } from "@boh/contracts";
import { useMutation } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { AllergenChips, AvoidedIngredients } from "../../components/dietary/Dietary.tsx";
import { Button } from "../../components/ui/Button.tsx";
import { Switch } from "../../components/ui/Switch.tsx";
import { api, newIdempotencyKey } from "../../lib/api.ts";
import f from "../forms.module.css";
import { useDraft } from "./draft.ts";
import { Initial } from "./Initial.tsx";
import { type PanelNotice, noticeOf } from "./notice.ts";
import styles from "./calendar.module.css";
import own from "./MealPanel.module.css";

/**
 * «A tavola» of a house meal (docs/algoritmi/calendario.md §6, docs/algoritmi/calendario-giornaliero.md §3,
 * condivisione.md §7.1, §7.3): a row per person with one switch, its state in words next to it, then
 * the guests and their needs, which only who wrote them sees. None of this touches the meal's
 * version: no conflicts (§10).
 */

/** Everyone of the house in one order that a switch doesn't change: the reader, then by name. */
function peopleOf(table: MealTable): Array<{ person: TablePerson; present: boolean }> {
  return [...table.present.map((person) => ({ person, present: true })), ...table.absent.map((person) => ({ person, present: false }))].sort(
    (a, b) => Number(b.person.me) - Number(a.person.me) || a.person.name.localeCompare(b.person.name, "it") || a.person.memberId.localeCompare(b.person.memberId),
  );
}

/** «tu, Tommaso e 1 ospite», «nessuno»: who is there, on the closed row. */
export function tableSummary(table: MealTable): string {
  const names = peopleOf(table).flatMap(({ person, present }) => (present ? [person.me ? "tu" : person.name] : []));
  const guests = table.guests.length;
  if (guests > 0) names.push(guests === 1 ? "1 ospite" : `${guests} ospiti`);
  return names.length ? new Intl.ListFormat("it").format(names) : "nessuno";
}

/** Who is at the table, seen at once: the mark and the name of each; who isn't, in words. */
export function TablePeople({ table }: { table: MealTable }) {
  const here = [
    ...peopleOf(table).flatMap(({ person: p, present }) => (present ? [{ key: p.memberId, mark: p.name, name: p.me ? "Tu" : p.name }] : [])),
    ...table.guests.map((g) => ({ key: g.id, mark: g.name, name: guestLabel(g) })),
  ];
  const absent = absentLabel(table);
  return (
    <>
      {here.length ? (
        <ul className={own.people} aria-label="Chi è a tavola">
          {here.map((p) => (
            <li key={p.key}>
              <Initial name={p.mark} />
              {p.name}
            </li>
          ))}
        </ul>
      ) : (
        <p className={f.hint}>Nessuno a tavola.</p>
      )}
      {absent && here.length ? <p className={f.hint}>{absent}.</p> : null}
    </>
  );
}

/** «Luca (ospite)», or «Un ospite» without a name. */
export const guestLabel = (g: Pick<MealGuest, "name">) => (g.name ? `${g.name} (ospite)` : "Un ospite");

/** What a guest written by the reader can't eat: «glutine, coriandolo». */
export function needsLabel(g: MealGuest): string | null {
  if (!g.needs) return null;
  const all = [...g.needs.allergens.map((a) => ALLERGEN_LABELS[a]), ...g.needs.avoidedIngredients.map((i) => i.name)];
  return all.length ? all.join(", ") : null;
}

/** «Giulia non c'è», «Giulia e Marco non ci sono», «3 non ci sono»: the row's sign (§13.2). */
export function absentLabel(table: Meal["table"]): string | null {
  const absent = table?.absent ?? [];
  if (absent.length === 0) return null;
  const names = absent.map((p) => (p.me ? "tu" : p.name));
  if (absent.length === 1) return absent[0]!.me ? "Non ci sei" : `${names[0]} non c'è`;
  if (absent.length === 2) return `${names[0]} e ${names[1]} non ci sono`;
  return `${absent.length} non ci sono`;
}

/** The warning's lines, never naming who or what for the others (§6). */
export function warningLines(meal: Meal): string[] {
  const w = meal.warning;
  if (!w) return [];
  const lines: string[] = [];
  if (w.you) lines.push(`Non puoi mangiarla: contiene ${w.you.join(", ")}.`);
  for (const id of w.yourGuests) {
    const g = meal.table?.guests.find((x) => x.id === id);
    if (g) lines.push(`${guestLabel(g)} non può mangiarla.`);
  }
  if (w.someone) lines.push("Qualcuno a tavola non può mangiarla.");
  return lines;
}

/** The short sign on the row: the reader's own first, then «someone». */
export function warningSign(meal: Meal): string | null {
  const w = meal.warning;
  if (!w) return null;
  if (w.you) return "Non puoi mangiarla";
  if (!w.someone && w.yourGuests.length > 0) return w.yourGuests.length > 1 ? "I tuoi ospiti non possono mangiarla" : "Un tuo ospite non può mangiarla";
  return "Qualcuno non può mangiarla";
}

export function TableSection({
  meal,
  writable,
  onlyMe = false,
  onNotice,
  onChanged,
  onDraft,
}: {
  meal: Meal;
  /** In the write window and not read-only: everything can change. */
  writable: boolean;
  /** In «Mie», a house meal: only one's own presence. */
  onlyMe?: boolean;
  onNotice: (n: PanelNotice | null) => void;
  /** Resolves once the page has the meal as it is now. */
  onChanged: () => Promise<unknown>;
  /** A guest half written. */
  onDraft: (dirty: boolean) => void;
}) {
  const table = meal.table;
  const [adding, setAdding] = useState(false);
  // What was just pressed, until the page has it: the switch never goes back and forth.
  const [asked, setAsked] = useState<ReadonlyMap<string, boolean>>(new Map());
  const addButton = useRef<HTMLButtonElement>(null);
  const [focusAdd, setFocusAdd] = useState(false);
  // What had the focus (a guest's «Togli», the form) is gone: the button above it takes it.
  useEffect(() => {
    if (!focusAdd) return;
    if (document.activeElement === document.body) addButton.current?.focus();
    setFocusAdd(false);
  }, [focusAdd]);
  const setPresent = useMutation({
    mutationFn: ({ person, present }: { person: TablePerson; present: boolean }) =>
      api<Meal>(`/meals/${meal.id}/table/${person.me ? "me" : person.memberId}`, { method: "PUT", body: { present } }),
    onMutate: ({ person, present }) => setAsked((prev) => new Map(prev).set(person.memberId, present)),
    onSuccess: (_, { person, present }) =>
      // The switch says it already, except when the meal is about to leave the page.
      onNotice(onlyMe && person.me && !present ? { tone: "success", text: "Fatto: non ci sei. Il pasto esce dal tuo calendario: se cambi idea, lo trovi nel calendario di casa." } : null),
    onError: (err) => onNotice(noticeOf(err)),
    onSettled: async (_data, _err, { person }) => {
      await onChanged();
      setAsked((prev) => {
        const next = new Map(prev);
        next.delete(person.memberId);
        return next;
      });
    },
  });
  const removeGuest = useMutation({
    mutationFn: (g: MealGuest) => api(`/meals/${meal.id}/guests/${g.id}`, { method: "DELETE" }),
    onSuccess: (_, g) => onNotice({ tone: "success", text: `Tolto: ${guestLabel(g)}.` }),
    onError: (err) => onNotice(noticeOf(err)),
    onSettled: async () => {
      await onChanged();
      setFocusAdd(true);
    },
  });
  if (!table) return null;
  const full = table.guests.length >= CALENDAR_LIMITS.guestsPerMeal;

  return (
    <>
      <ul className={styles.tableList} aria-label="Chi è a tavola">
        {peopleOf(table).map(({ person: p, present }) => {
          const name = p.me ? "Tu" : p.name;
          const here = asked.get(p.memberId) ?? present;
          return (
            <li key={p.memberId}>
              {p.inHouse && (onlyMe ? p.me : writable) ? (
                <Switch
                  label={`${name} a tavola`}
                  lead={<Initial name={p.name} />}
                  word={here ? "A tavola" : "Non c'è"}
                  checked={here}
                  pending={asked.has(p.memberId)}
                  onChange={(next) => setPresent.mutate({ person: p, present: next })}
                >
                  {name}
                </Switch>
              ) : (
                <div className={styles.tableRow}>
                  <Initial name={p.name} />
                  <span className={styles.tableName}>{p.inHouse ? name : `${name} (non è più in casa)`}</span>
                  <span className={styles.tableWord}>{present ? "A tavola" : "Non c'è"}</span>
                </div>
              )}
            </li>
          );
        })}
        {table.guests.map((g) => {
          const needs = needsLabel(g);
          return (
            <li key={g.id} className={styles.tableRow}>
              <Initial name={g.name} />
              <span className={styles.tableName}>
                {guestLabel(g)}
                {needs ? <span className={styles.guestNeeds}>Non mangia: {needs}</span> : null}
              </span>
              {writable ? (
                <Button variant="secondary" className={styles.rowButton} disabled={removeGuest.isPending} onClick={() => removeGuest.mutate(g)} aria-label={`Togli ${guestLabel(g)}`}>
                  Togli
                </Button>
              ) : null}
            </li>
          );
        })}
      </ul>
      {table.present.length + table.guests.length === 0 ? <p className={f.hint}>Nessuno a tavola: rimetti qualcuno o elimina il pasto.</p> : null}
      {writable ? (
        adding ? (
          <GuestForm
            meal={meal}
            onNotice={onNotice}
            onDraft={onDraft}
            onDone={() => {
              setAdding(false);
              setFocusAdd(true);
              void onChanged();
            }}
            onCancel={() => {
              setAdding(false);
              setFocusAdd(true);
            }}
          />
        ) : full ? (
          <p className={f.hint}>A tavola ci sono già {CALENDAR_LIMITS.guestsPerMeal} ospiti.</p>
        ) : (
          <Button ref={addButton} variant="secondary" className={`${styles.addGuest} fill-narrow`} onClick={() => setAdding(true)}>
            Aggiungi un ospite
          </Button>
        )
      ) : null}
    </>
  );
}

/**
 * A guest without an account (condivisione.md §7.3): an optional name and what they don't eat,
 * from the list of the settings, never free text about health. Only who writes them sees them.
 */
function GuestForm({ meal, onNotice, onDraft, onDone, onCancel }: { meal: Meal; onNotice: (n: PanelNotice | null) => void; onDraft: (dirty: boolean) => void; onDone: () => void; onCancel: () => void }) {
  const [name, setName] = useState("");
  const [allergens, setAllergens] = useState<Allergen[]>([]);
  const [avoided, setAvoided] = useState<IngredientRef[]>([]);
  const nameId = useId();
  useDraft(name.trim() !== "" || allergens.length > 0 || avoided.length > 0, onDraft);
  // One key per body: a retry after a network error doesn't add the guest twice.
  const key = useRef<{ body: string; key: string } | null>(null);
  const add = useMutation({
    mutationFn: (body: MealGuestCreate) => {
      const json = JSON.stringify(body);
      if (key.current?.body !== json) key.current = { body: json, key: newIdempotencyKey() };
      return api<Meal>(`/meals/${meal.id}/guests`, { method: "POST", body, idempotencyKey: key.current.key });
    },
    onSuccess: (_, body) => {
      key.current = null;
      onNotice({ tone: "success", text: `A tavola: ${guestLabel({ name: body.name?.trim() || null })}.` });
      onDone();
    },
    onError: (err) => onNotice(noticeOf(err)),
  });
  return (
    <form
      className={styles.editForm}
      onSubmit={(e) => {
        e.preventDefault();
        add.mutate({ name: name.trim() || null, allergens, avoidedIngredientIds: avoided.map((i) => i.id) });
      }}
      noValidate
    >
      <div className={`${f.field} ${styles.shortField}`}>
        <label htmlFor={nameId} className={f.label}>
          Nome (se vuoi)
        </label>
        <input id={nameId} className={f.input} value={name} maxLength={CALENDAR_LIMITS.guestName} onChange={(e) => setName(e.target.value)} placeholder="Es. Luca" autoComplete="off" />
      </div>
      <AllergenChips value={allergens} onChange={setAllergens} legend="Allergie" />
      <div className={styles.shortField}>
        <AvoidedIngredients value={avoided} onChange={setAvoided} label="Cibi che non mangia" />
      </div>
      <p className={f.hint}>Le sue esigenze le vedi solo tu; gli altri vedono il nome e l'effetto sulle ricette. Si cancellano {CALENDAR_LIMITS.guestNeedsDays} giorni dopo il pasto.</p>
      <div className={`${styles.formActions} fill-rows`}>
        <Button type="submit" variant="secondary" disabled={add.isPending}>
          {add.isPending ? "Aggiungo…" : "Aggiungi a tavola"}
        </Button>
        <Button variant="secondary" onClick={onCancel}>
          Lascia stare
        </Button>
      </div>
    </form>
  );
}
