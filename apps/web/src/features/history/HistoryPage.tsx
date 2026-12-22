import { type CookFeedback, type CookingRecord, FEEDBACK_LABELS } from "@boh/contracts";
import { addDays, zonedDate } from "@boh/domain";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CookingPot, NotebookPen, Trash2 } from "lucide-react";
import { type RefObject, useEffect, useId, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { DietaryBadge } from "../../components/dietary/Dietary.tsx";
import { Button, ButtonLink } from "../../components/ui/Button.tsx";
import { ActionMenu, type MenuAction } from "../../components/ui/Menu.tsx";
import { PageHeader, Reading } from "../../components/ui/Page.tsx";
import { RecipeArt } from "../../components/ui/RecipeArt.tsx";
import { Segmented } from "../../components/ui/Segmented.tsx";
import { Empty, ErrorState, Loading } from "../../components/ui/Status.tsx";
import { api, ApiError } from "../../lib/api.ts";
import { cookingRecordsQuery, queryKeys } from "../../lib/queries.ts";
import { cap, keepUnits } from "../../lib/text.ts";
import { AccountOnly, GATES } from "../account/AccountGate.tsx";
import { dayLong } from "../calendar/data.ts";
import f from "../forms.module.css";
import { houseLabel } from "../houses/data.ts";
import { qtyLabel } from "../pricing/format.ts";
import styles from "./history.module.css";

/** The «⋯» of a row, where the focus goes back to. */
const MENU_BUTTON = '[data-part="record-menu"]';

/** «Oggi», «Ieri», «Domenica 20 dicembre», with the year when it isn't this one. */
export function dayTitle(day: string, today: string): string {
  if (day === today) return "Oggi";
  if (day === addDays(today, -1)) return "Ieri";
  const year = day.slice(0, 4);
  return cap(dayLong(day)) + (year === today.slice(0, 4) ? "" : ` ${year}`);
}

/** Today in Italy, looked at again when someone comes back to the page: left open overnight, «Oggi» was yesterday. */
function useToday(): string {
  const [today, setToday] = useState(() => zonedDate(new Date()));
  useEffect(() => {
    const look = () => setToday(zonedDate(new Date()));
    window.addEventListener("focus", look);
    document.addEventListener("visibilitychange", look);
    return () => {
      window.removeEventListener("focus", look);
      document.removeEventListener("visibilitychange", look);
    };
  }, []);
  return today;
}

/** The records come latest first: one group per day in Italy, in the same order. */
export function byDay(records: readonly CookingRecord[]): { day: string; records: CookingRecord[] }[] {
  const days: { day: string; records: CookingRecord[] }[] = [];
  for (const record of records) {
    const day = zonedDate(new Date(record.cookedAt));
    const last = days.at(-1);
    if (last?.day === day) last.records.push(record);
    else days.push({ day, records: [record] });
  }
  return days;
}

const FEEDBACK_OPTIONS = (Object.keys(FEEDBACK_LABELS) as CookFeedback[]).map((value) => ({ value, label: FEEDBACK_LABELS[value] }));

function Picture({ record }: { record: CookingRecord }) {
  const recipe = record.recipe;
  return recipe?.imageUrl ? (
    // Linked from the source, never copied (spec §8.3). The name beside it says what it is.
    <img className={styles.picture} src={recipe.imageUrl} alt="" loading="lazy" referrerPolicy="no-referrer" />
  ) : (
    <RecipeArt categories={recipe?.categories ?? []} size="small" className={styles.picture} seed={recipe?.id ?? record.id} />
  );
}

function RecordItem({ record, onRemoved }: { record: CookingRecord; onRemoved: () => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const item = useRef<HTMLLIElement>(null);
  // How many times the note was asked for since it was closed: again while it is open only takes
  // the focus back to the field, and what was being written stays.
  const [noteAsked, setNoteAsked] = useState(0);
  const editingNote = noteAsked > 0;
  const [note, setNote] = useState(record.note ?? "");
  const noteId = useId();
  const noteField = useRef<HTMLTextAreaElement>(null);
  // The menu gives the focus back to its «⋯» a frame after it closes: the field takes it after that.
  useEffect(() => {
    if (noteAsked === 0) return;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => noteField.current?.focus());
    });
    return () => cancelAnimationFrame(frame);
  }, [noteAsked]);
  const patch = useMutation({
    mutationFn: (body: { feedback?: CookFeedback | null; note?: string | null }) =>
      api<CookingRecord>(`/cooking-records/${record.id}`, { method: "PATCH", body: { ...body, expectedVersion: record.version } }),
    onSuccess: (next, body) => {
      qc.setQueryData<CookingRecord[]>(queryKeys.cookingRecords, (old) => old?.map((r) => (r.id === next.id ? next : r)));
      // A new «rifarei» or «non rifarei» changes the home's personal picks.
      void qc.invalidateQueries({ queryKey: queryKeys.today });
      if (body.note !== undefined) closeNote();
    },
    onError: (err) => {
      if (err instanceof ApiError && err.status === 409) void qc.invalidateQueries({ queryKey: queryKeys.cookingRecords });
    },
  });
  // The form goes away with the button that was pressed in it: the focus goes back to the «⋯».
  const closeNote = () => {
    setNoteAsked(0);
    item.current?.querySelector<HTMLElement>(MENU_BUTTON)?.focus();
  };
  const remove = useMutation({
    mutationFn: () => api(`/cooking-records/${record.id}`, { method: "DELETE" }),
    onSuccess: () => {
      onRemoved();
      qc.setQueryData<CookingRecord[]>(queryKeys.cookingRecords, (old) => old?.filter((r) => r.id !== record.id));
      void qc.invalidateQueries({ queryKey: queryKeys.today });
    },
  });
  const recipe = record.recipe;
  const c = record.consumption;
  const actions: MenuAction[] = [
    ...(recipe ? [{ id: "again", label: "Rifalla", icon: CookingPot, onAction: () => void navigate(`/cucina/${recipe.id}`) }] : []),
    {
      id: "note",
      label: record.note ? "Modifica la nota" : "Aggiungi una nota",
      icon: NotebookPen,
      onAction: () => {
        if (!editingNote) setNote(record.note ?? "");
        setNoteAsked((n) => n + 1);
      },
    },
    {
      id: "remove",
      label: "Togli",
      icon: Trash2,
      disabled: remove.isPending,
      onAction: () => {
        if (window.confirm(`Togliere «${record.title}» dallo storico? La dispensa non torna com'era.`)) remove.mutate();
      },
    },
  ];

  return (
    <li ref={item} className={styles.record}>
      <Picture record={record} />
      <h3 className={styles.title}>
        {recipe ? (
          <Link to={`/ricette/${recipe.id}/${recipe.slug}`} className={styles.link}>
            {record.title}
          </Link>
        ) : (
          <span className={styles.link}>{record.title}</span>
        )}
      </h3>
      <ActionMenu label={`Altro, ${record.title}`} items={actions} className={styles.menu} data-part="record-menu" />
      <div className={styles.details}>
        {/* Deleted, or made private by its owner: the name stays, with nothing to open. */}
        {recipe ? null : <p>Ricetta non più disponibile</p>}
        {/* «Rifalla» goes straight to the kitchen: what one doesn't eat is said here. */}
        <DietaryBadge check={recipe?.dietary} />
        <p>{record.servings ? `Per ${record.servings}` : "Dosi originali"}</p>
        {record.calendar ? <p>Dal {record.calendar.houseName ? `calendario di ${houseLabel(record.calendar.houseName)}` : "tuo calendario"}</p> : null}
        {c && c.adjustments.length > 0 ? (
          <p>
            Tolto dalla dispensa{c.pantryName ? ` «${c.pantryName}»` : ""}: {c.adjustments.map((a) => `${a.name} ${keepUnits(qtyLabel(a.quantity))}`).join(", ")}
          </p>
        ) : null}
        {record.note && !editingNote ? <p className={styles.note}>«{record.note}»</p> : null}
      </div>
      {editingNote ? (
        <form
          className={styles.noteForm}
          onSubmit={(e) => {
            e.preventDefault();
            if (!patch.isPending) patch.mutate({ note: note.trim() || null });
          }}
        >
          <label htmlFor={noteId} className={f.label}>
            Nota privata
          </label>
          <textarea id={noteId} className={`${f.input} ${styles.textarea}`} value={note} maxLength={2000} onChange={(e) => setNote(e.target.value)} ref={noteField} />
          <div className={f.actions}>
            <Button type="submit" aria-disabled={patch.isPending || undefined}>
              Salva
            </Button>
            <Button variant="secondary" onClick={closeNote}>
              Annulla
            </Button>
          </div>
        </form>
      ) : null}
      <div className={styles.verdict}>
        <Segmented
          fill="words"
          label={`Com'è andata: ${record.title}`}
          value={record.feedback}
          onChange={(feedback) => patch.mutate({ feedback })}
          onClear={() => patch.mutate({ feedback: null })}
          options={FEEDBACK_OPTIONS}
          pending={patch.isPending}
        />
      </div>
      {patch.isError || remove.isError ? (
        <p className={`${f.error} ${styles.error}`} role="alert">
          {((patch.error ?? remove.error) as Error).message}
        </p>
      ) : null}
    </li>
  );
}

function Days({ records, onRemoved }: { records: CookingRecord[]; onRemoved: (index: number) => void }) {
  const today = useToday();
  return (
    <div className={styles.days}>
      {byDay(records).map(({ day, records: cooked }) => (
        <section key={day} aria-labelledby={`giorno-${day}`}>
          <h2 id={`giorno-${day}`} className={styles.day}>
            {dayTitle(day, today)}
          </h2>
          <ul className={styles.records}>
            {cooked.map((r) => (
              <RecordItem key={r.id} record={r} onRemoved={() => onRemoved(records.findIndex((x) => x.id === r.id))} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

/**
 * After «Togli» the focus was in a row that is gone: it goes to the row that took its place, or
 * to the page's title when that was the last one. Returns what to call with the row's index.
 */
function useFocusAfterRemoval(page: RefObject<HTMLElement | null>, records: CookingRecord[] | undefined) {
  const removedAt = useRef<number | null>(null);
  useEffect(() => {
    if (removedAt.current === null) return;
    const menus = [...(page.current?.querySelectorAll<HTMLElement>(MENU_BUTTON) ?? [])];
    const next = menus[Math.min(removedAt.current, menus.length - 1)] ?? page.current?.querySelector("h1");
    if (document.activeElement === document.body || !document.activeElement) next?.focus();
    removedAt.current = null;
  }, [page, records]);
  return (index: number) => {
    removedAt.current = index;
  };
}

function HistoryPageContent() {
  const records = useQuery(cookingRecordsQuery);
  const page = useRef<HTMLDivElement>(null);
  const onRemoved = useFocusAfterRemoval(page, records.data);
  return (
    <div ref={page}>
      <Reading>
        <PageHeader title="Boh, storico" lead="Cosa hai cucinato e com'è andata. Solo per te." />
        {records.isPending ? (
          <Loading />
        ) : records.isError ? (
          <ErrorState error={records.error} onRetry={() => void records.refetch()} />
        ) : records.data.length === 0 ? (
          <Empty title="Ancora niente qui" art="history">
            <p>Quando finisci una ricetta in modalità cucina, premi «Sì, ho cucinato», oppure segna un pasto del calendario: la ritrovi qui con il tuo giudizio.</p>
            <ButtonLink to="/scegli">Trova cosa cucinare</ButtonLink>
          </Empty>
        ) : (
          <Days records={records.data} onRemoved={onRemoved} />
        )}
      </Reading>
    </div>
  );
}

/** Needs an account (docs/decisions.md, «Cosa serve l'account»); guests see the sign-in panel. */
export function HistoryPage() {
  return (
    <AccountOnly title="Boh, storico" gate={GATES.history}>
      <HistoryPageContent />
    </AccountOnly>
  );
}
