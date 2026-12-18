import { type CookFeedback, type CookingRecord, FEEDBACK_LABELS } from "@boh/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { Button, ButtonLink } from "../../components/ui/Button.tsx";
import { Chip } from "../../components/ui/Controls.tsx";
import { PageHeader } from "../../components/ui/Page.tsx";
import { Empty, ErrorState, Loading } from "../../components/ui/Status.tsx";
import { api, ApiError } from "../../lib/api.ts";
import { cookingRecordsQuery, queryKeys } from "../../lib/queries.ts";
import { cap } from "../../lib/text.ts";
import f from "../forms.module.css";
import { qtyLabel } from "../pricing/format.ts";
import { RecipeArt } from "../../components/ui/RecipeArt.tsx";
import { RecipeCard } from "../recipes/RecipeCard.tsx";
import rs from "../recipes/recipes.module.css";
import styles from "./history.module.css";
import { AccountOnly, GATES } from "../account/AccountGate.tsx";

const when = (iso: string) =>
  new Date(iso).toLocaleDateString("it-IT", { weekday: "short", day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Rome" });

function RecordItem({ record }: { record: CookingRecord }) {
  const qc = useQueryClient();
  const [editingNote, setEditingNote] = useState(false);
  const [note, setNote] = useState(record.note ?? "");
  const noteId = useId();
  const patch = useMutation({
    mutationFn: (body: { feedback?: CookFeedback | null; note?: string | null }) =>
      api<CookingRecord>(`/cooking-records/${record.id}`, { method: "PATCH", body: { ...body, expectedVersion: record.version } }),
    onSuccess: (next) => {
      qc.setQueryData<CookingRecord[]>(queryKeys.cookingRecords, (old) => old?.map((r) => (r.id === next.id ? next : r)));
      // A new «rifarei» or «non rifarei» changes the home's personal picks.
      void qc.invalidateQueries({ queryKey: queryKeys.today });
      setEditingNote(false);
    },
    onError: (err) => {
      if (err instanceof ApiError && err.status === 409) void qc.invalidateQueries({ queryKey: queryKeys.cookingRecords });
    },
  });
  const remove = useMutation({
    mutationFn: () => api(`/cooking-records/${record.id}`, { method: "DELETE" }),
    onSuccess: () => {
      qc.setQueryData<CookingRecord[]>(queryKeys.cookingRecords, (old) => old?.filter((r) => r.id !== record.id));
      void qc.invalidateQueries({ queryKey: queryKeys.today });
    },
  });
  const c = record.consumption;

  const extra = (
    <>
      <p className={styles.meta}>
          {record.servings ? `${record.servings} ${record.servings === 1 ? "persona" : "persone"}` : "dosi originali"}
          {c && c.adjustments.length > 0
            ? ` · tolto dalla dispensa${c.pantryName ? ` «${c.pantryName}»` : ""}: ${c.adjustments.map((a) => `${cap(a.name)} ${qtyLabel(a.quantity)}`).join(", ")}`
            : " · dispensa non toccata"}
      </p>

      <div className={styles.feedback} role="group" aria-label={`Com'è andata: ${record.title}`}>
        {(Object.keys(FEEDBACK_LABELS) as CookFeedback[]).map((k) => (
          <Chip key={k} pressed={record.feedback === k} disabled={patch.isPending} onClick={() => patch.mutate({ feedback: record.feedback === k ? null : k })}>
            {FEEDBACK_LABELS[k]}
          </Chip>
        ))}
      </div>

      {editingNote ? (
        <form
          className={styles.noteForm}
          onSubmit={(e) => {
            e.preventDefault();
            patch.mutate({ note: note.trim() || null });
          }}
        >
          <label htmlFor={noteId} className={f.label}>
            Nota privata
          </label>
          <textarea id={noteId} className={`${f.input} ${styles.textarea}`} value={note} maxLength={2000} onChange={(e) => setNote(e.target.value)} autoFocus />
          <div className={f.actions}>
            <Button type="submit" disabled={patch.isPending}>
              Salva
            </Button>
            <Button variant="secondary" onClick={() => setEditingNote(false)}>
              Annulla
            </Button>
          </div>
        </form>
      ) : record.note ? (
        <p className={styles.note}>«{record.note}»</p>
      ) : null}

      <div className={styles.actions}>
        {record.recipe ? (
          <ButtonLink to={`/cucina/${record.recipe.id}`} variant="secondary">
            Rifalla
          </ButtonLink>
        ) : null}
        {!editingNote ? (
          <Button
            variant="secondary"
            onClick={() => {
              setNote(record.note ?? "");
              setEditingNote(true);
            }}
          >
            {record.note ? "Modifica la nota" : "Aggiungi una nota"}
          </Button>
        ) : null}
        <Button
          variant="danger"
          disabled={remove.isPending}
          onClick={() => {
            if (window.confirm(`Togliere «${record.title}» dallo storico? La dispensa non torna com'era.`)) remove.mutate();
          }}
        >
          Togli
        </Button>
      </div>
      {patch.isError || remove.isError ? (
        <p className={f.error} role="alert">
          {((patch.error ?? remove.error) as Error).message}
        </p>
      ) : null}
    </>
  );

  // The same card as the favourites, with the day, the verdict and the actions under it. A
  // recipe you can no longer open (deleted, or made private by its owner) keeps its title, with
  // the drawing in place of the picture and nothing to open.
  return record.recipe ? (
    <RecipeCard recipe={record.recipe} eyebrow={when(record.cookedAt)} level={2}>
      {extra}
    </RecipeCard>
  ) : (
    <li className={rs.card} data-static="">
      <RecipeArt categories={[]} className={rs.cardPlaceholder} seed={record.id} />
      <div className={rs.cardBody}>
        <p className={rs.cardEyebrow}>{when(record.cookedAt)}</p>
        <h2 className={rs.cardTitle}>{record.title}</h2>
        <p className={rs.cardMeta}>Ricetta non più disponibile</p>
      </div>
      <div className={rs.cardExtra}>{extra}</div>
    </li>
  );
}

function HistoryPageContent() {
  const records = useQuery(cookingRecordsQuery);
  return (
    <>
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
        <ul className={`${rs.grid} ${styles.grid}`}>
          {records.data.map((r) => (
            <RecordItem key={r.id} record={r} />
          ))}
        </ul>
      )}
    </>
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
