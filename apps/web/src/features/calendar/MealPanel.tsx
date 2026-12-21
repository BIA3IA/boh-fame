import type { HouseSummary, Meal, MealSlot, RecipeList } from "@boh/contracts";
import { CALENDAR_LIMITS, MEAL_SLOTS } from "@boh/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Sparkles, X } from "lucide-react";
import { type FormEvent, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router";
import { Button } from "../../components/ui/Button.tsx";
import { Stepper } from "../../components/ui/Controls.tsx";
import { DateField } from "../../components/ui/DateField.tsx";
import { Icon } from "../../components/ui/Icon.tsx";
import { Select } from "../../components/ui/Select.tsx";
import { api, ApiError, newIdempotencyKey } from "../../lib/api.ts";
import { useSearchContext } from "../../lib/context.ts";
import { useDebounced } from "../../lib/hooks.ts";
import f from "../forms.module.css";
import { authorLabel } from "../houses/data.ts";
import { calendarKeys, commentsLabel, dayLong, houseCalendarHref, peopleLabel, recipeSharesQuery, SLOT_AT_HOUSE, SLOT_IN_SENTENCE, SLOT_LABEL, SLOT_OF_YOURS, weekdayOf } from "./data.ts";
import { InLists } from "./ShoppingDialog.tsx";
import { noticeOf, type PanelNotice } from "./notice.ts";
import { SlotSuggestions } from "./SlotSuggestions.tsx";
import { TableSection, warningLines } from "./TableSection.tsx";
import { MealComments } from "./MealComments.tsx";
import styles from "./calendar.module.css";

export { noticeOf, type PanelNotice } from "./notice.ts";

const SLOT_OPTIONS = MEAL_SLOTS.map((s) => ({ value: s, label: SLOT_LABEL[s] }));

/**
 * The panel of a meal or of an empty place: a sheet from the bottom on phones, a column
 * on the right on desktop that leaves the grid usable (§13.2, §13.3). Escape closes it and
 * gives focus back to what opened it.
 */
function Panel({ title, wide, onClose, children }: { title: string; wide: boolean; onClose: () => void; children: ReactNode }) {
  const headingId = useId();
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    ref.current?.focus();
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  // The phone sheet is modal: Tab cycles inside it instead of reaching the week behind.
  const onKeyDown = (e: ReactKeyboardEvent<HTMLElement>) => {
    if (wide || e.key !== "Tab") return;
    const focusable = [...e.currentTarget.querySelectorAll<HTMLElement>("a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex='-1'])")];
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (!first || !last) return;
    if (e.shiftKey && (document.activeElement === first || document.activeElement === ref.current)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };
  return (
    <>
      {wide ? null : <div className={styles.backdrop} onClick={onClose} aria-hidden="true" />}
      <aside className={wide ? styles.side : styles.sheet} aria-labelledby={headingId} role={wide ? "complementary" : "dialog"} aria-modal={wide ? undefined : true} onKeyDown={onKeyDown}>
        <header className={styles.panelHeader}>
          <h2 id={headingId} ref={ref} tabIndex={-1} className={styles.panelTitle}>
            {title}
          </h2>
          <button type="button" className={styles.iconButton} onClick={onClose} aria-label="Chiudi">
            <Icon as={X} size={20} />
          </button>
        </header>
        <div className={styles.panelBody}>{children}</div>
      </aside>
    </>
  );
}

/**
 * An Idempotency-Key per body: a retry of the same request reuses it, a different request
 * (another recipe, other people, the other form) gets a new one instead of a 422. `done()`
 * after a success, so adding the same thing again on purpose is a new request.
 */
function useIdempotencyKey(): { keyFor: (body: unknown) => string; done: () => void } {
  const last = useRef<{ body: string; key: string } | null>(null);
  return {
    keyFor: (body) => {
      const json = JSON.stringify(body);
      if (last.current?.body !== json) last.current = { body: json, key: newIdempotencyKey() };
      return last.current.key;
    },
    done: () => {
      last.current = null;
    },
  };
}

/** The notice line, with its action when it has one; the panel's and the week's. */
export function Notice({ notice }: { notice: PanelNotice | null }) {
  if (!notice) return null;
  const tone = notice.tone === "error" ? styles.noticeError : styles.notice;
  if (!notice.action) {
    return (
      <p className={tone} role={notice.tone === "error" ? "alert" : "status"}>
        {notice.text}
      </p>
    );
  }
  return (
    <div className={`${tone} ${styles.noticeWithAction}`}>
      <p role="status">{notice.text}</p>
      <Button variant="secondary" onClick={notice.action.run}>
        {notice.action.label}
      </Button>
    </div>
  );
}

/** «Marco e Sara», «Luca e un ospite», «2 ospiti»: the guests a move takes along (§4.4). */
export function guestsPhrase(guests: ReadonlyArray<{ name: string | null }>): string {
  const named = guests.flatMap((g) => (g.name ? [g.name] : []));
  const unnamed = guests.length - named.length;
  const parts = [...named, ...(unnamed === 1 ? ["un ospite"] : unnamed > 1 ? [`${unnamed} ospiti`] : [])];
  const phrase = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} e ${parts.at(-1)}` : (parts[0] ?? "");
  return phrase.charAt(0).toUpperCase() + phrase.slice(1);
}

type Move = "move" | "copy" | null;

export function MealPanel({
  meal,
  slotSize,
  window,
  today,
  wide,
  notice,
  onNotice,
  onClose,
  onChanged,
  onDeleted,
  onSwap,
  ownInSlot = false,
  inline = false,
}: {
  meal: Meal;
  /** How many meals share its place, for «Prima» and «Dopo». */
  slotSize: number;
  window: { from: string; to: string };
  /** Today in Rome, as the server said it with the week. */
  today: string;
  wide: boolean;
  notice: PanelNotice | null;
  onNotice: (n: PanelNotice | null) => void;
  onClose: () => void;
  onChanged: () => void;
  onDeleted: (meal: Meal) => void;
  onSwap: (meal: Meal) => void;
  /** In «Mie», a house meal in a place where one has a meal of one's own too (§3.1). */
  ownInSlot?: boolean;
  inline?: boolean;
}) {
  const [servings, setServings] = useState(meal.servings ?? 2);
  const [text, setText] = useState(meal.kind === "free" ? meal.title : "");
  const [note, setNote] = useState(meal.note ?? "");
  const [move, setMove] = useState<Move>(null);
  // A meal with comments asks before going: they go with it (§4.4).
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [changing, setChanging] = useState(false);
  const noteId = useId();
  const textId = useId();
  const undecided = meal.kind === "undecided";
  const inWindow = meal.date >= window.from && meal.date <= window.to;
  const writable = inWindow && !meal.readOnly && !undecided;

  // The meal changed on the server (a move, a save, another tab, or `Non ci sarò`, which changes
  // the people without the version): each field follows it, unless it holds an edit not saved
  // yet, which stays.
  const server = useRef({ version: meal.version, servings: meal.servings ?? 2, text: meal.kind === "free" ? meal.title : "", note: meal.note ?? "" });
  useEffect(() => {
    const before = server.current;
    const next = { version: meal.version, servings: meal.servings ?? 2, text: meal.kind === "free" ? meal.title : "", note: meal.note ?? "" };
    if (next.version === before.version && next.servings === before.servings && next.text === before.text && next.note === before.note) return;
    server.current = next;
    setServings((v) => (v === before.servings ? next.servings : v));
    setText((v) => (v === before.text ? next.text : v));
    setNote((v) => (v === before.note ? next.note : v));
  }, [meal]);

  const save = useMutation({
    mutationFn: (body: Record<string, unknown>) => api<Meal>(`/meals/${meal.id}`, { method: "PATCH", body: { expectedVersion: meal.version, ...body } }),
    onSuccess: () => onNotice({ tone: "success", text: "Salvato." }),
    onError: (err) => onNotice(noticeOf(err)),
    onSettled: onChanged,
  });
  const reorder = useMutation({
    mutationFn: (position: number) => api<Meal>(`/meals/${meal.id}`, { method: "PATCH", body: { expectedVersion: meal.version, position } }),
    onSuccess: (_, position) => onNotice({ tone: "success", text: position < meal.position ? "Spostato prima." : "Spostato dopo." }),
    onError: (err) => onNotice(noticeOf(err)),
    onSettled: onChanged,
  });
  const follow = useMutation({
    mutationFn: () => api<Meal>(`/meals/${meal.id}`, { method: "PATCH", body: { expectedVersion: meal.version, followTable: true } }),
    onSuccess: () => onNotice({ tone: "success", text: "Le persone seguono chi è a tavola." }),
    onError: (err) => onNotice(noticeOf(err)),
    onSettled: onChanged,
  });
  const changeRecipe = useMutation({
    mutationFn: (recipeId: string) => api<Meal>(`/meals/${meal.id}`, { method: "PATCH", body: { expectedVersion: meal.version, recipeId } }),
    onSuccess: () => {
      setChanging(false);
      onNotice({ tone: "success", text: "Ricetta cambiata." });
    },
    onError: (err) => onNotice(noticeOf(err)),
    onSettled: onChanged,
  });
  const remove = useMutation({
    mutationFn: () => api(`/meals/${meal.id}?expectedVersion=${meal.version}`, { method: "DELETE" }),
    onSuccess: () => onDeleted(meal),
    onError: (err) => {
      onNotice(noticeOf(err));
      onChanged();
    },
  });

  const dirty =
    (meal.kind === "recipe" && servings !== meal.servings) || (meal.kind === "free" && text.trim() !== meal.title) || (note.trim() || null) !== meal.note;
  const onSave = (e: FormEvent) => {
    e.preventDefault();
    const body: Record<string, unknown> = {};
    if (meal.kind === "recipe" && servings !== meal.servings) body.servings = servings;
    if (meal.kind === "free" && text.trim() !== meal.title) body.text = text.trim();
    if ((note.trim() || null) !== meal.note) body.note = note.trim() || null;
    if (Object.keys(body).length) save.mutate(body);
  };

  const title = `${SLOT_LABEL[meal.slot]}, ${dayLong(meal.date)}`;
  const table = meal.table;
  const warnings = warningLines(meal);
  // §3.3: a house recipe meal follows the table, or says how many are at it when it doesn't.
  const peopleNote =
    table && meal.kind === "recipe" && meal.servings !== null
      ? meal.followTable
        ? table.size === 0
          ? `Nessuno a tavola: restano ${peopleLabel(meal.servings)}.`
          : "Le persone seguono chi è a tavola."
        : table.size > 0 && table.size !== meal.servings
          ? `${peopleLabel(meal.servings)}, a tavola siete in ${table.size}.`
          : null
      : null;
  const canFollow = writable && table !== null && meal.kind === "recipe" && !meal.followTable;
  return (
    <MealFrame title={title} wide={wide} onClose={onClose} inline={inline}>
      <Notice notice={notice} />
      {warnings.length ? (
        <div className={styles.warningBox} role="note">
          {warnings.map((w) => (
            <p key={w} className={styles.warn}>
              {w}
            </p>
          ))}
          {writable ? <p className={f.hint}>Puoi togliere qualcuno da «A tavola» o cambiare ricetta.</p> : null}
        </div>
      ) : null}
      {meal.kind === "recipe" ? (
        <div className={styles.recipeLine}>
          {!inline ? <p className={styles.mealName}>{meal.title}</p> : null}
          {meal.recipe?.available && meal.recipe.id ? (
            <Link to={`/ricette/${meal.recipe.id}${meal.recipe.slug ? `/${meal.recipe.slug}` : ""}`} className={styles.textLink}>
              Apri la ricetta
            </Link>
          ) : meal.recipe?.unavailable === "not_shared" ? (
            <p className={styles.warn}>Ricetta non più condivisa con la casa: resta il titolo, e il pasto non entra nella spesa.</p>
          ) : (
            <p className={styles.warn}>Ricetta non più disponibile: resta il titolo, e il pasto non entra nella spesa.</p>
          )}
          <InLists meal={meal} />
          {meal.recipe?.available && !meal.recipe.yieldInServings ? <p className={f.hint}>La resa non è in persone: dosi originali.</p> : null}
        </div>
      ) : null}

      {writable ? (
        <form className={styles.editForm} onSubmit={onSave} noValidate>
          {meal.kind === "recipe" ? (
            <div className={styles.peopleField}>
              <Stepper label="Persone" value={servings} min={CALENDAR_LIMITS.servingsMin} max={CALENDAR_LIMITS.servingsMax} onChange={setServings} unit={peopleLabel} />
              {peopleNote ? <p className={f.hint}>{peopleNote}</p> : null}
              {meal.followTable && servings !== meal.servings ? <p className={f.hint}>Salvando, restano {peopleLabel(servings)} anche se cambia chi è a tavola.</p> : null}
              {canFollow ? (
                <div className={styles.formActions}>
                  <Button variant="secondary" onClick={() => follow.mutate()} disabled={follow.isPending}>
                    Segui chi è a tavola
                  </Button>
                </div>
              ) : null}
            </div>
          ) : (
            <div className={`${f.field} ${styles.shortField}`}>
              <label htmlFor={textId} className={f.label}>
                Voce libera
              </label>
              <input id={textId} className={f.input} value={text} maxLength={CALENDAR_LIMITS.freeText} onChange={(e) => setText(e.target.value)} autoComplete="off" />
              <p className={f.hint}>Non entra nella spesa.</p>
            </div>
          )}
          <div className={`${f.field} ${styles.shortField}`}>
            <label htmlFor={noteId} className={f.label}>
              Nota
            </label>
            <textarea id={noteId} className={`${f.input} ${styles.textarea}`} value={note} maxLength={CALENDAR_LIMITS.note} rows={2} placeholder="Es. scongela il pesce la sera prima" onChange={(e) => setNote(e.target.value)} />
          </div>
          <div className={styles.formActions}>
            <Button type="submit" variant={inline ? "secondary" : "primary"} disabled={!dirty || save.isPending || (meal.kind === "free" && !text.trim())}>
              {save.isPending ? "Salvo…" : "Salva"}
            </Button>
          </div>
        </form>
      ) : (
        <>
          {undecided ? <p className={`${styles.mealName} ${styles.mealTitleUndecided}`}>Da decidere</p> : null}
          {meal.servings !== null ? <p className="num">{peopleLabel(meal.servings)}</p> : null}
          {meal.note ? <p className={styles.noteText}>{meal.note}</p> : null}
          {undecided ? <p className={styles.readOnlyLine}>Questo pasto è ancora da decidere e non si può modificare in questa versione.</p> : null}
          {meal.readOnly && ownInSlot && meal.houseName && !undecided ? (
            <p className={styles.readOnlyLine}>
              Hai anche {SLOT_OF_YOURS[meal.slot]} {weekdayOf(meal.date)}: ci sei {SLOT_AT_HOUSE[meal.slot]} di casa?
            </p>
          ) : null}
          {meal.readOnly && meal.houseId && meal.houseName ? (
            <p className={styles.readOnlyLine}>
              Pasto di {meal.houseName}: si cambia nel calendario della casa
              {meal.comments?.count ? ` (${commentsLabel(meal.comments.count)}: si leggono lì)` : ""}.{" "}
              <Link to={houseCalendarHref(meal.houseId, meal.date)} className={styles.textLink}>
                Apri in {meal.houseName}
              </Link>
            </p>
          ) : !undecided ? (
            <p className={f.hint}>{inWindow ? "Questo pasto non si cambia da qui." : "Questo giorno non si cambia più."}</p>
          ) : null}
        </>
      )}
      {meal.createdBy ? <p className={f.hint}>Messo da {authorLabel(meal.createdBy)}.</p> : null}
      {table ? <TableSection meal={meal} writable={writable} onlyMe={meal.readOnly && inWindow && !undecided} onNotice={onNotice} onChanged={onChanged} /> : null}

      {writable ? (
        <section className={styles.actions} aria-label="Cambia, sposta, riordina, scambia, copia, elimina">
          <div className={styles.actionRow}>
            {meal.kind === "recipe" ? (
              <Button variant="secondary" aria-expanded={changing} onClick={() => setChanging((v) => !v)}>
                Cambia
              </Button>
            ) : null}
            <Button variant="secondary" aria-expanded={move === "move"} onClick={() => setMove(move === "move" ? null : "move")}>
              Sposta
            </Button>
            <Button variant="secondary" onClick={() => onSwap(meal)}>
              Scambia con…
            </Button>
            <Button variant="secondary" aria-expanded={move === "copy"} onClick={() => setMove(move === "copy" ? null : "copy")}>
              Copia in…
            </Button>
            <Button variant="danger" aria-expanded={meal.comments?.count ? confirmDelete : undefined} onClick={() => (meal.comments?.count ? setConfirmDelete(!confirmDelete) : remove.mutate())} disabled={remove.isPending}>
              Elimina
            </Button>
          </div>
          {confirmDelete && meal.comments?.count ? (
            <div className={styles.commentConfirm} role="group" aria-label="Eliminare il pasto">
              <p className={styles.readOnlyLine}>
                {meal.comments.count === 1 ? "C'è 1 commento: sparisce con il pasto." : `Ci sono ${meal.comments.count} commenti: spariscono con il pasto.`} Con «Annulla» tornano anche loro.
              </p>
              <div className={styles.actionRow}>
                <Button variant="danger" onClick={() => remove.mutate()} disabled={remove.isPending}>
                  Elimina comunque
                </Button>
                <Button variant="secondary" onClick={() => setConfirmDelete(false)}>
                  Lascia stare
                </Button>
              </div>
            </div>
          ) : null}
          {changing && meal.kind === "recipe" ? (
            <section className={styles.addSection} aria-label="Proposte per questo posto">
              <h3 className={styles.sectionTitle}>Proposte per questo posto</h3>
              <SlotSuggestions
                key={`${meal.date}:${meal.slot}:${meal.id}`}
                calendarId={meal.calendarId}
                date={meal.date}
                slot={meal.slot}
                mealId={meal.id}
                busy={changeRecipe.isPending}
                onPick={(recipe) => changeRecipe.mutate(recipe.id)}
              />
            </section>
          ) : null}
          {slotSize > 1 ? (
            <div className={styles.actionRow} role="group" aria-label={`Ordine ${SLOT_IN_SENTENCE[meal.slot]}`}>
              <Button variant="secondary" onClick={() => reorder.mutate(meal.position - 1)} disabled={meal.position === 0 || reorder.isPending}>
                Prima
              </Button>
              <Button variant="secondary" onClick={() => reorder.mutate(meal.position + 1)} disabled={meal.position >= slotSize - 1 || reorder.isPending}>
                Dopo
              </Button>
            </div>
          ) : null}
          {move ? <MoveForm key={move} meal={meal} mode={move} window={window} onNotice={onNotice} onDone={onChanged} /> : null}
        </section>
      ) : null}
      {/* Comments live on the house meals, in the house calendar (§7.1); in «Mie» they are read there. */}
      {!inline && meal.comments && !meal.readOnly ? <MealComments meal={meal} today={today} onChanged={onChanged} /> : null}
    </MealFrame>
  );
}

function MealFrame({ inline, children, ...props }: { inline: boolean; children: ReactNode; title: string; wide: boolean; onClose: () => void }) {
  return inline ? <div className={styles.inlineMealBody}>{children}</div> : <Panel {...props}>{children}</Panel>;
}

/** «Sposta» and «Copia in…»: a day and a place; the meal goes at the end of it (§4.4). */
function MoveForm({ meal, mode, window, onNotice, onDone }: { meal: Meal; mode: "move" | "copy"; window: { from: string; to: string }; onNotice: (n: PanelNotice | null) => void; onDone: () => void }) {
  const [date, setDate] = useState(meal.date);
  const [slot, setSlot] = useState<MealSlot>(meal.slot);
  const idem = useIdempotencyKey();
  const run = useMutation({
    mutationFn: () =>
      mode === "move"
        ? api<Meal>(`/meals/${meal.id}`, { method: "PATCH", body: { expectedVersion: meal.version, date, slot } })
        : api<Meal>(`/meals/${meal.id}/copy`, { method: "POST", body: { date, slot }, idempotencyKey: idem.keyFor({ date, slot }) }),
    onSuccess: () => {
      idem.done();
      const where = `${SLOT_IN_SENTENCE[slot]} di ${dayLong(date)}`;
      if (mode === "copy") return onNotice({ tone: "success", text: `Copiato ${where}.` });
      // Who is at the table is a fact of the day: on another day everyone is back, and the guests
      // come along with a question (§4.4).
      const table = date !== meal.date ? meal.table : null;
      if (!table) return onNotice({ tone: "success", text: `Spostato ${where}.` });
      const back = table.absent.length > 0 ? `Spostato ${where}: a tavola tornano tutti, controlla chi c'è.` : `Spostato ${where}.`;
      const guests = table.guests;
      if (guests.length === 0) return onNotice({ tone: "success", text: back });
      onNotice({
        tone: "success",
        text: `${back} ${guestsPhrase(guests)} ${guests.length > 1 ? "vengono" : "viene"} anche ${weekdayOf(date)}?`,
        action: {
          label: guests.length > 1 ? "Toglili" : "Togli l'ospite",
          run: () => {
            onNotice(null);
            void Promise.all(guests.map((g) => api(`/meals/${meal.id}/guests/${g.id}`, { method: "DELETE" })))
              .then(() => onNotice({ tone: "success", text: guests.length > 1 ? "Ospiti tolti." : "Ospite tolto." }))
              .catch((err: unknown) => onNotice(noticeOf(err)))
              .finally(onDone);
          },
        },
      });
    },
    onError: (err) => onNotice(noticeOf(err)),
    onSettled: onDone,
  });
  const same = mode === "move" && date === meal.date && slot === meal.slot;
  const valid = !!date && date >= window.from && date <= window.to;
  return (
    <form
      className={styles.moveForm}
      onSubmit={(e) => {
        e.preventDefault();
        if (valid && !same) run.mutate();
      }}
      noValidate
    >
      <DateField label="Giorno" value={date} onChange={setDate} min={window.from} max={window.to} className={styles.dateField} />
      <Select label="Pasto" value={slot} onChange={(v) => setSlot(v as MealSlot)} options={SLOT_OPTIONS} className={styles.slotField} />
      <div className={styles.formActions}>
        <Button type="submit" variant="secondary" disabled={!valid || same || run.isPending}>
          {mode === "move" ? "Sposta qui" : "Copia qui"}
        </Button>
      </div>
    </form>
  );
}

type Pick = { id: string; title: string; tag: string | null; needsShare: boolean };

/**
 * «Aggiungi» on a place: a recipe from the catalog and your own, or a free text (§4.1). In a
 * house calendar the recipes shared with the house are there too, and one's own private
 * recipe goes in with «Condividi con Casa Milano e metti in calendario» (§3.4): the house
 * calendar takes only what everyone in the house can open.
 */
export function AddPanel({
  calendarId,
  house,
  tableSize,
  date,
  slot,
  wide,
  onClose,
  onAdded,
}: {
  calendarId: string;
  house: HouseSummary | null;
  /** Who is at the house's table that day, from the week on screen; null in the personal calendar. */
  tableSize: number | null;
  date: string;
  slot: MealSlot;
  wide: boolean;
  onClose: () => void;
  onAdded: () => void;
}) {
  const [context] = useSearchContext();
  const qc = useQueryClient();
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState<Pick | null>(null);
  // In a house the people start from who is at the table that day (§3.3): the meal is everyone's.
  const [servings, setServings] = useState(house && tableSize ? tableSize : context.people);
  // In a house the people follow who is at the table until they are changed by hand (§3.3).
  const [servingsTouched, setServingsTouched] = useState(false);
  const follows = house !== null && !!tableSize && !servingsTouched;
  const [text, setText] = useState("");
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [notice, setNotice] = useState<PanelNotice | null>(null);
  const suggestionsId = useId();
  const searchId = useId();
  const textId = useId();
  const idem = useIdempotencyKey();
  const query = useDebounced(q.trim(), 250);
  const results = useQuery({
    queryKey: ["calendar-recipe-search", query],
    queryFn: ({ signal }) => api<RecipeList>(`/recipes?limit=8${query ? `&q=${encodeURIComponent(query)}` : ""}`, { signal }),
    placeholderData: (previous) => previous,
  });
  const shares = useQuery({ ...recipeSharesQuery(house?.id ?? ""), enabled: house !== null });
  const sharedIds = new Set((shares.data ?? []).map((s) => s.recipeId));

  // What the list offers: the search, then (in a house) the shared recipes of the others that match.
  const needle = query.toLocaleLowerCase("it");
  const options: Pick[] = [
    ...(results.data?.items ?? []).map((r) => {
      const privateOwn = r.isOwn && r.visibility === "private";
      const needsShare = house !== null && privateOwn && !sharedIds.has(r.id);
      return { id: r.id, title: r.title, tag: r.isOwn ? (house && privateOwn ? (needsShare ? "tua, privata" : "tua, condivisa") : "tua") : null, needsShare };
    }),
    ...(shares.data ?? [])
      .filter((s) => !s.mine && (!needle || s.title.toLocaleLowerCase("it").includes(needle)) && !(results.data?.items ?? []).some((r) => r.id === s.recipeId))
      .slice(0, 8)
      .map((s) => ({ id: s.recipeId, title: s.title, tag: `di ${authorLabel(s.sharedBy)}`, needsShare: false })),
  ];

  // The share went through but the meal didn't (a full place, say): the notice says the recipe
  // is shared now, since that stays.
  const sharedNow = useRef(false);
  const add = useMutation({
    mutationFn: async ({ body, share }: { body: Record<string, unknown>; share?: string }) => {
      sharedNow.current = false;
      // Sharing twice changes nothing, so a retry after a network error is safe.
      if (share && house) {
        await api(`/houses/${encodeURIComponent(house.id)}/recipe-shares/${encodeURIComponent(share)}`, { method: "PUT" });
        sharedNow.current = true;
        void qc.invalidateQueries({ queryKey: calendarKeys.shares(house.id) });
      }
      const full = { date, slot, ...body };
      return api<Meal>(`/calendars/${calendarId}/meals`, { method: "POST", body: full, idempotencyKey: idem.keyFor(full) });
    },
    onSuccess: (_, { share }) => {
      idem.done();
      if (share && house) void qc.invalidateQueries({ queryKey: calendarKeys.shares(house.id) });
      onAdded();
    },
    onError: (err, { body }) => {
      const shared = sharedNow.current && house ? ` La ricetta ora è condivisa con ${house.name}.` : "";
      if (err instanceof ApiError && err.status === 404 && house) {
        // Either the recipe isn't shared (any more) or the house is gone: the week asks again, and
        // a house that answers 404 takes the page back to «Mie».
        void qc.invalidateQueries({ queryKey: calendarKeys.shares(house.id) });
        void qc.invalidateQueries({ queryKey: calendarKeys.daysOf(calendarId) });
        setNotice({
          tone: "error",
          text:
            body.kind === "recipe"
              ? `Non troviamo questa ricetta per ${house.name}: se è privata, chi l'ha scritta può condividerla con la casa dalla sua pagina.`
              : noticeOf(err).text,
        });
      } else {
        const n = noticeOf(err);
        setNotice({ ...n, text: n.text + shared });
      }
    },
  });

  return (
    <Panel title={`Aggiungi ${SLOT_IN_SENTENCE[slot]}, ${dayLong(date)}`} wide={wide} onClose={onClose}>
      <Notice notice={notice} />
      <section className={styles.addSection} aria-label="Proposte per questo posto">
        <div className={styles.formActions}>
          <Button variant="secondary" aria-expanded={showSuggestions} aria-controls={suggestionsId} onClick={() => setShowSuggestions((v) => !v)}>
            <Icon as={Sparkles} size={18} />
            Proposte per questo posto
          </Button>
        </div>
        {showSuggestions ? (
          <div id={suggestionsId}>
            <SlotSuggestions
              key={`${date}:${slot}:`}
              calendarId={calendarId}
              date={date}
              slot={slot}
              busy={add.isPending}
              onPick={(recipe) => add.mutate({ body: { kind: "recipe", recipeId: recipe.id, servings: follows ? null : servings } })}
            />
          </div>
        ) : null}
      </section>
      <section className={styles.addSection} aria-labelledby={`${searchId}-h`}>
        <h3 id={`${searchId}-h`} className={styles.sectionTitle}>
          Una ricetta
        </h3>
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
            <ul className={styles.results} aria-label="Ricette trovate">
              {options.map((r) => (
                <li key={r.id}>
                  <button type="button" className={styles.result} aria-pressed={picked?.id === r.id} onClick={() => setPicked(r)}>
                    {r.title}
                    {r.tag ? <span className={styles.resultTag}>{r.tag}</span> : null}
                  </button>
                </li>
              ))}
            </ul>
          )
        ) : results.isError ? (
          <p className={f.hint}>Non riusciamo a cercare adesso. Riprova tra poco.</p>
        ) : null}
        {picked ? (
          <form
            className={styles.editForm}
            onSubmit={(e) => {
              e.preventDefault();
              add.mutate({ body: { kind: "recipe", recipeId: picked.id, servings: follows ? null : servings }, ...(picked.needsShare ? { share: picked.id } : {}) });
            }}
          >
            <p className={styles.mealName}>{picked.title}</p>
            <Stepper
              label="Persone"
              value={servings}
              min={CALENDAR_LIMITS.servingsMin}
              max={CALENDAR_LIMITS.servingsMax}
              onChange={(v) => {
                setServings(v);
                setServingsTouched(true);
              }}
              unit={peopleLabel}
            />
            {house && tableSize ? (
              <p className={f.hint}>
                {follows ? "Seguono chi è a tavola: se qualcuno non c'è, scendono da sole." : "Restano queste, anche se cambia chi è a tavola."}
              </p>
            ) : null}
            {picked.needsShare && house ? (
              <p className={f.hint}>
                È una tua ricetta privata: per metterla nel calendario di {house.name} la condividi con la casa. Chi è in casa potrà aprirla, non modificarla; la
                condivisione si toglie dalla pagina della ricetta.
              </p>
            ) : null}
            <div className={styles.formActions}>
              <Button type="submit" disabled={add.isPending}>
                {add.isPending ? "Metto…" : picked.needsShare && house ? `Condividi con ${house.name} e metti in calendario` : "Metti in calendario"}
              </Button>
            </div>
          </form>
        ) : null}
      </section>

      <section className={styles.addSection} aria-labelledby={`${textId}-h`}>
        <h3 id={`${textId}-h`} className={styles.sectionTitle}>
          Voce libera
        </h3>
        <form
          className={styles.inlineForm}
          onSubmit={(e) => {
            e.preventDefault();
            if (text.trim()) add.mutate({ body: { kind: "free", text: text.trim() } });
          }}
        >
          <div className={`${f.field} ${styles.shortField}`}>
            <label htmlFor={textId} className={f.label}>
              Cosa mangiate
            </label>
            <input id={textId} className={f.input} value={text} maxLength={CALENDAR_LIMITS.freeText} onChange={(e) => setText(e.target.value)} placeholder="Es. pizza fuori, da mamma" autoComplete="off" />
            <p className={f.hint}>Non è una ricetta: non entra nella spesa.</p>
          </div>
          <div className={styles.formActions}>
            <Button type="submit" variant="secondary" disabled={!text.trim() || add.isPending}>
              Aggiungi
            </Button>
          </div>
        </form>
      </section>
    </Panel>
  );
}
