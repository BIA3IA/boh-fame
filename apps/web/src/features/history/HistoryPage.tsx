import { type CookFeedback, type CookingRecord, FEEDBACK_LABELS } from "@boh/contracts";
import { addDays, zonedDate } from "@boh/domain";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CookingPot, NotebookPen, Trash2 } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { Button, ButtonLink } from "../../components/ui/Button.tsx";
import { ActionMenu, type MenuAction } from "../../components/ui/Menu.tsx";
import { PageHeader, Reading } from "../../components/ui/Page.tsx";
import { RecipeArt } from "../../components/ui/RecipeArt.tsx";
import { SegmentedToggle } from "../../components/ui/Segmented.tsx";
import { Empty, ErrorState, Loading } from "../../components/ui/Status.tsx";
import { api, ApiError } from "../../lib/api.ts";
import { cookingRecordsQuery, queryKeys } from "../../lib/queries.ts";
import { cap, keepUnits } from "../../lib/text.ts";
import { AccountOnly, GATES } from "../account/AccountGate.tsx";
import { dayLong } from "../calendar/data.ts";
import f from "../forms.module.css";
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
  const [editingNote, setEditingNote] = useState(false);
  const [note, setNote] = useState(record.note ?? "");
  const noteId = useId();
  const noteField = useRef<HTMLTextAreaElement>(null);
  // The menu gives the focus back to its «⋯» a frame after it closes: the field takes it after that.
  useEffect(() => {
    if (!editingNote) return;
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => noteField.current?.focus());
    });
    return () => cancelAnimationFrame(frame);
  }, [editingNote]);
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
    setEditingNote(false);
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
        setNote(record.note ?? "");
        setEditingNote(true);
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
        <p>{record.servings ? `Per ${record.servings}` : "Dosi originali"}</p>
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
        <SegmentedToggle
          label={`Com'è andata: ${record.title}`}
          value={record.feedback}
          onChange={(feedback) => patch.mutate({ feedback })}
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

function Days({ records }: { records: CookingRecord[] }) {
  const today = zonedDate(new Date());
  const box = useRef<HTMLDivElement>(null);
  // After «Togli» the focus was in a row that is gone: it goes to the row that took its place.
  const removedAt = useRef<number | null>(null);
  useEffect(() => {
    if (removedAt.current === null) return;
    const menus = box.current?.querySelectorAll<HTMLElement>(MENU_BUTTON);
    if (menus?.length && (document.activeElement === document.body || !document.activeElement)) menus[Math.min(removedAt.current, menus.length - 1)]!.focus();
    removedAt.current = null;
  }, [records]);

  return (
    <div ref={box} className={styles.days}>
      {byDay(records).map(({ day, records: cooked }) => (
        <section key={day} aria-labelledby={`giorno-${day}`}>
          <h2 id={`giorno-${day}`} className={styles.day}>
            {dayTitle(day, today)}
          </h2>
          <ul className={styles.records}>
            {cooked.map((r) => (
              <RecordItem
                key={r.id}
                record={r}
                onRemoved={() => {
                  removedAt.current = records.findIndex((x) => x.id === r.id);
                }}
              />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function HistoryPageContent() {
  const records = useQuery(cookingRecordsQuery);
  return (
    <Reading>
      <PageHeader title="Boh, storico" lead="Cosa hai cucinato e com'è andata. Solo per te." />
      {records.isPending ? (
        <Loading />
      ) : records.isError ? (
        <ErrorState error={records.error} onRetry={() => void records.refetch()} />
      ) : records.data.length === 0 ? (
        <Empty title="Ancora niente qui" art="history">
          <p>Quando finisci una ricetta in modalità cucina, premi «Sì, ho cucinato»: la ritrovi qui con il tuo giudizio.</p>
          <ButtonLink to="/scegli">Trova cosa cucinare</ButtonLink>
        </Empty>
      ) : (
        <Days records={records.data} />
      )}
    </Reading>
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
