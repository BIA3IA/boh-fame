import { ALLERGEN_LABELS, CALENDAR_LIMITS, type Allergen, type IngredientRef, type Meal, type MealGuest, type MealGuestCreate, type TablePerson } from "@boh/contracts";
import { useMutation } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { AllergenChips, AvoidedIngredients } from "../../components/dietary/Dietary.tsx";
import { Button } from "../../components/ui/Button.tsx";
import { Chip } from "../../components/ui/Controls.tsx";
import { Badge } from "../../components/ui/Page.tsx";
import { api, newIdempotencyKey } from "../../lib/api.ts";
import f from "../forms.module.css";
import { type PanelNotice, noticeOf } from "./notice.ts";
import styles from "./calendar.module.css";

/**
 * «A tavola» of a house meal (docs/algoritmi/calendario.md §6, docs/algoritmi/calendario-giornaliero.md §3,
 * condivisione.md §7.1, §7.3): who is there as a status badge, the actions as explicit buttons
 * (`Ci sarò` / `Non ci sarò` for oneself, `Segna che …` for the others), the guests and their
 * needs, which only who wrote them sees. None of this touches the meal's version: no conflicts (§10).
 */

/** The badge that says who is there; it is a status, never a button (calendario-giornaliero.md §3.1). */
export function presenceLabel(p: TablePerson, present: boolean): string {
  if (!p.inHouse) return `${p.name} (non è più in casa)`;
  if (p.me) return present ? "Stato: sei a tavola" : "Stato: non sei a tavola";
  return present ? `${p.name}: a tavola` : `${p.name}: non c'è`;
}

/** «Bianca (tu)», «Giulia (non è più in casa)». */
export function personLabel(p: TablePerson): string {
  if (p.me) return `${p.name} (tu)`;
  return p.inHouse ? p.name : `${p.name} (non è più in casa)`;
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
}: {
  meal: Meal;
  /** In the write window and not read-only: everything can change. */
  writable: boolean;
  /** In «Mie», a house meal: only one's own presence. */
  onlyMe?: boolean;
  onNotice: (n: PanelNotice | null) => void;
  onChanged: () => void;
}) {
  const table = meal.table;
  const headingId = useId();
  const [adding, setAdding] = useState(false);
  // Changing presence moves the person between the present and absent lists: the row is rebuilt,
  // so put focus back on the action the reader chose instead of losing it to <body>.
  const actionRefs = useRef(new Map<string, HTMLButtonElement>());
  const focusKey = useRef<string | null>(null);
  useEffect(() => {
    const key = focusKey.current;
    if (!key) return;
    focusKey.current = null;
    actionRefs.current.get(key)?.focus();
  }, [table]);
  const setPresent = useMutation({
    mutationFn: ({ person, present }: { person: TablePerson; present: boolean }) =>
      api<Meal>(`/meals/${meal.id}/table/${person.me ? "me" : person.memberId}`, { method: "PUT", body: { present } }),
    onSuccess: (_, { person, present }) =>
      onNotice({
        tone: "success",
        text: person.me
          ? present
            ? "Ci sei."
            : onlyMe
              ? "Fatto: non ci sei. Il pasto esce da «Mie»: se cambi idea, «Ci sarò» è nel calendario di casa."
              : "Fatto: non ci sei."
          : present
            ? `${person.name} c'è.`
            : `${person.name} non c'è.`,
      }),
    onError: (err) => {
      focusKey.current = null;
      onNotice(noticeOf(err));
    },
    onSettled: onChanged,
  });
  const removeGuest = useMutation({
    mutationFn: (g: MealGuest) => api(`/meals/${meal.id}/guests/${g.id}`, { method: "DELETE" }),
    onSuccess: (_, g) => onNotice({ tone: "success", text: `Tolto: ${guestLabel(g)}.` }),
    onError: (err) => onNotice(noticeOf(err)),
    onSettled: onChanged,
  });
  if (!table) return null;
  const canToggle = (p: TablePerson) => (onlyMe ? p.me : writable);
  const full = table.guests.length >= CALENDAR_LIMITS.guestsPerMeal;

  const actionRef = (key: string) => (el: HTMLButtonElement | null) => {
    if (el) actionRefs.current.set(key, el);
    else actionRefs.current.delete(key);
  };

  const row = (p: TablePerson, present: boolean) => {
    const pending = setPresent.isPending && setPresent.variables?.person.memberId === p.memberId;
    const change = (next: boolean) => {
      focusKey.current = p.me ? (next ? `${p.memberId}:present` : `${p.memberId}:absent`) : `${p.memberId}:other`;
      setPresent.mutate({ person: p, present: next });
    };
    return (
      <li key={p.memberId} className={styles.tableRow}>
        <div className={styles.presence}>
          <Badge>{presenceLabel(p, present)}</Badge>
          {canToggle(p) && p.inHouse ? (
            <div className={styles.presenceActions}>
              {p.me ? (
                <>
                  <Chip
                    ref={actionRef(`${p.memberId}:present`)}
                    pressed={present}
                    pending={pending}
                    onClick={() => {
                      if (!present) change(true);
                    }}
                  >
                    Ci sarò
                  </Chip>
                  <Chip
                    ref={actionRef(`${p.memberId}:absent`)}
                    pressed={!present}
                    pending={pending}
                    onClick={() => {
                      if (present) change(false);
                    }}
                  >
                    Non ci sarò
                  </Chip>
                </>
              ) : (
                <Button
                  ref={actionRef(`${p.memberId}:other`)}
                  variant="secondary"
                  className={styles.smallButton}
                  aria-disabled={pending || undefined}
                  onClick={() => {
                    if (!pending) change(!present);
                  }}
                >
                  {present ? `Segna che ${p.name} non c'è` : `Segna che ${p.name} c'è`}
                </Button>
              )}
            </div>
          ) : null}
        </div>
      </li>
    );
  };

  return (
    <section className={styles.tableSection} aria-labelledby={headingId}>
      <h3 id={headingId} className={styles.sectionTitle}>
        A tavola <span className="num">({table.size})</span>
      </h3>
      <ul className={styles.tableList}>
        {table.present.map((p) => row(p, true))}
        {table.absent.map((p) => row(p, false))}
        {table.guests.map((g) => {
          const needs = needsLabel(g);
          return (
            <li key={g.id} className={styles.tableRow}>
              <span>
                {guestLabel(g)}
                {needs ? <span className={styles.guestNeeds}>Non mangia: {needs}</span> : null}
              </span>
              {writable && !onlyMe ? (
                <Button variant="secondary" className={styles.smallButton} disabled={removeGuest.isPending} onClick={() => removeGuest.mutate(g)} aria-label={`Togli ${guestLabel(g)}`}>
                  Togli
                </Button>
              ) : null}
            </li>
          );
        })}
      </ul>
      {table.present.length + table.guests.length === 0 ? <p className={f.hint}>Nessuno a tavola: rimetti qualcuno o elimina il pasto.</p> : null}
      {writable && !onlyMe ? (
        adding ? (
          <GuestForm
            meal={meal}
            onNotice={onNotice}
            onDone={() => {
              setAdding(false);
              onChanged();
            }}
            onCancel={() => setAdding(false)}
          />
        ) : full ? (
          <p className={f.hint}>A tavola ci sono già {CALENDAR_LIMITS.guestsPerMeal} ospiti.</p>
        ) : (
          <div className={styles.formActions}>
            <Button variant="secondary" onClick={() => setAdding(true)}>
              Aggiungi un ospite
            </Button>
          </div>
        )
      ) : null}
    </section>
  );
}

/**
 * A guest without an account (condivisione.md §7.3): an optional name and what they don't eat,
 * from the list of the settings, never free text about health. Only who writes them sees them.
 */
function GuestForm({ meal, onNotice, onDone, onCancel }: { meal: Meal; onNotice: (n: PanelNotice | null) => void; onDone: () => void; onCancel: () => void }) {
  const [name, setName] = useState("");
  const [allergens, setAllergens] = useState<Allergen[]>([]);
  const [avoided, setAvoided] = useState<IngredientRef[]>([]);
  const nameId = useId();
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
      <div className={styles.formActions}>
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
