import type { ImportBatch, ImportItem } from "@boh/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Fragment, type RefObject, useRef, useState } from "react";
import { Button, ButtonLink } from "../../components/ui/Button.tsx";
import { Badge } from "../../components/ui/Page.tsx";
import { api } from "../../lib/api.ts";
import { queryKeys } from "../../lib/queries.ts";
import f from "../forms.module.css";
import { needsAiKey } from "../settings/aiKey.tsx";
import { BookmarkActions } from "./Bookmarks.tsx";
import { Outcome as OutcomeNotice, restorableDay, restoreRow } from "./Discard.tsx";
import styles from "./import.module.css";
import { ALREADY, type Outcome, outcomeOf, reportCounts, rowTitle } from "./importReport.ts";
import { focusRow, type KeyWorks, refreshImport, RowSource } from "./ToCheck.tsx";

/**
 * How one import is going (docs/algoritmi/import.md §4.2): the line that counts them all, and the
 * links with nothing left to check. The others are in «Da controllare», under it.
 */

const dateLabel = (iso: string) => new Date(iso).toLocaleString("it-IT", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/** What became of a link that has nothing left to check; null for one that is in «Da controllare», or put away. */
export function settledText(item: ImportItem): string | null {
  const outcome = outcomeOf(item);
  switch (outcome) {
    case "imported":
    case "yours":
    case "inCatalog":
      return ALREADY[outcome];
    case "repeated":
      return "Ripetuta · questo link c'è già più su";
    case "cancelled":
      return "Fermata";
    case "discarded": {
      const day = restorableDay(item.restorableUntil);
      return !item.draftId ? "Scartata" : day ? `Scartata · puoi rimetterla fino al ${day}` : "Scartata · puoi ancora rimetterla";
    }
    case "titleOnly":
    case "notImportable":
      return item.bookmarkId ? "Tra i segnalibri · la trovi in «Da completare», tra le tue ricette" : null;
    default:
      return null;
  }
}

/** The links of an import that only the report shows. `elsewhere`: the ones already told on this page. */
export const settledRows = (b: ImportBatch, elsewhere: (item: ImportItem) => boolean) => b.items.filter((i) => settledText(i) !== null && !elsewhere(i));

interface Restoring {
  /** «Rimettila»: the row is among the ones to check again. */
  onRestored: (title: string) => void;
  /** The same, on a page imported again later: the newer row counts. */
  onReplaced: (title: string) => void;
}

function SettledRow({ item, batchId, onRestored, onReplaced }: { item: ImportItem; batchId: string } & Restoring) {
  const qc = useQueryClient();
  const title = rowTitle(item);
  const outcome = outcomeOf(item);
  const restore = useMutation({
    mutationFn: () => restoreRow(qc, item, batchId),
    onSuccess: (now) => {
      if (now === null) onReplaced(title);
      // Saved meanwhile, by you or by someone else: the row stays here and says so, with the way to it.
      else if (now?.status === "duplicate") requestAnimationFrame(() => focusRow(item.id));
      else onRestored(title);
    },
    onError: () => void qc.invalidateQueries({ queryKey: queryKeys.imports }),
  });
  return (
    <li className={styles.settled} data-outcome={outcome}>
      <div data-row={item.id} tabIndex={-1} className={styles.rowBody}>
        <p className={styles.settledTitle}>{title}</p>
        <RowSource item={item} title={title} />
        <p className={styles.rowState}>{settledText(item)}</p>
        {restore.isError ? (
          <p className={f.error} role="alert">
            {restore.error.message}
          </p>
        ) : null}
      </div>
      <div className={styles.rowActions}>
        {outcome === "discarded" && item.draftId ? (
          <Button variant="secondary" disabled={restore.isPending} onClick={() => restore.mutate()} aria-label={`Rimettila: ${title}`}>
            {restore.isPending ? "La rimetto…" : "Rimettila"}
          </Button>
        ) : (outcome === "imported" || outcome === "yours" || outcome === "inCatalog") && item.recipeId ? (
          <ButtonLink to={`/ricette/${item.recipeId}`} variant="secondary" aria-label={`Apri la ricetta: ${title}`}>
            Apri la ricetta
          </ButtonLink>
        ) : item.bookmarkId ? (
          <BookmarkActions item={item} title={title} onSaved={() => undefined} />
        ) : null}
      </div>
    </li>
  );
}

export function ImportReport({
  batch: b,
  rows,
  keyWorks,
  headingRef,
  ...restoring
}: {
  batch: ImportBatch;
  rows: ImportItem[];
  keyWorks: KeyWorks;
  headingRef: RefObject<HTMLHeadingElement | null>;
} & Restoring) {
  const qc = useQueryClient();
  const act = useMutation({
    mutationFn: (what: "retry" | "cancel") => api<ImportBatch>(`/recipe-imports/${b.id}/${what}`, { method: "POST", body: {} }),
    onSuccess: async (next) => {
      await refreshImport(qc, next);
      // The button pressed is gone with what it was for.
      headingRef.current?.focus({ preventScroll: true });
    },
  });
  // «Scarta le N da controllare»: the ones on screen, at the version on screen.
  const [together, setTogether] = useState<{ ids: string[]; kept: number; restored?: number } | null>(null);
  const outcomeRef = useRef<HTMLDivElement>(null);
  const decideAll = useMutation({
    mutationFn: ({ action, items }: { action: "discard" | "restore"; items: ImportItem[] }) =>
      api<ImportBatch>(`/recipe-imports/${b.id}/${action}`, { method: "POST", body: { drafts: items.map((i) => ({ id: i.draftId, expectedVersion: i.draftVersion })) } }),
    onSuccess: (next, { action, items }) => {
      void refreshImport(qc, next);
      const ids = items.map((i) => i.draftId!);
      const done = next.items.filter((i) => i.draftId && ids.includes(i.draftId) && outcomeOf(i) === (action === "discard" ? "discarded" : "ready")).length;
      // All of them saved or changed in another tab: the lists say how they are now.
      if (!done) throw new Error("Nel frattempo sono cambiate tutte: qui vedi come sono adesso.");
      setTogether({ ids, kept: ids.length - done, ...(action === "restore" ? { restored: done } : {}) });
      outcomeRef.current?.focus();
    },
    onError: () => void qc.invalidateQueries({ queryKey: queryKeys.imports }),
  });

  const pending = b.counts.pending;
  const done = b.counts.total - pending;
  // Without a key, trying the TikTok ones again would only fail again.
  const retryable = b.items.filter((i) => i.status === "failed" && i.retryable && !(needsAiKey(i.errorCode) && !keyWorks)).length;
  const toCheck = b.items.filter((i) => outcomeOf(i) === "ready" && i.draftId);
  // Those still discarded: some may have been put back from their row.
  const ofTogether = (o: Outcome) => b.items.filter((i) => i.draftId && together?.ids.includes(i.draftId) && outcomeOf(i) === o);
  const undoable = ofTogether("discarded");
  const report = reportCounts(b.items);
  const several = b.items.length > 1;
  // «Ferma» on the only link stops the import too, whatever the server calls it.
  const stopped = b.status === "cancelled" || b.items.every((i) => outcomeOf(i) === "cancelled");

  return (
    <section className={styles.section} aria-labelledby="batch-title">
      <div className={styles.headRow}>
        <div>
          <h2 id="batch-title" ref={headingRef} tabIndex={-1} className={styles.heading}>
            {b.selection ? "Selezione consigliata" : "La tua importazione"}
          </h2>
          <p className={f.hint}>Iniziata il {dateLabel(b.createdAt)}</p>
        </div>
        <Badge tone={b.status === "running" ? "warning" : stopped ? "muted" : "success"}>
          {b.status === "running" ? "In corso" : stopped ? "Fermata" : "Finita"}
        </Badge>
      </div>
      {several && pending > 0 ? (
        <div
          className={styles.progress}
          role="progressbar"
          aria-label="Pagine lette"
          aria-valuemin={0}
          aria-valuemax={b.counts.total}
          aria-valuenow={done}
          aria-valuetext={`${done} di ${b.counts.total}`}
        >
          <span className={styles.progressBar} style={{ transform: `scaleX(${done / b.counts.total})` }} />
        </div>
      ) : null}
      {several ? (
        <p className={styles.summary} aria-live="polite">
          <strong>{report.total}</strong>
          {report.parts.length ? ": " : null}
          {report.parts.map((p, i) => (
            <Fragment key={p.key}>
              {i > 0 ? ", " : null}
              <span className={p.key === "ready" ? styles.sumReady : p.key === "failed" ? styles.sumFailed : undefined}>{p.text}</span>
            </Fragment>
          ))}
        </p>
      ) : null}
      {several && pending > 0 ? (
        <p className={f.hint}>Leggiamo le pagine con calma, poche al minuto, per non disturbare i siti. Puoi chiudere la pagina: l'importazione continua.</p>
      ) : null}
      {several && (retryable > 1 || pending > 1) ? (
        <div className="fill-rows">
          {retryable > 1 ? (
            <Button variant="secondary" disabled={act.isPending} onClick={() => act.mutate("retry")}>
              Riprova le non riuscite ({retryable})
            </Button>
          ) : null}
          {pending > 1 ? (
            <Button variant="secondary" disabled={act.isPending} onClick={() => act.mutate("cancel")}>
              Ferma quelle in coda
            </Button>
          ) : null}
        </div>
      ) : null}
      {act.error ? (
        <p className={f.error} role="alert">
          {act.error.message}
        </p>
      ) : null}
      {rows.length ? (
        <ul className={styles.rows}>
          {rows.map((item) => (
            <SettledRow key={item.id} item={item} batchId={b.id} {...restoring} />
          ))}
        </ul>
      ) : null}
      {together?.restored && ofTogether("ready").length >= together.restored ? (
        <OutcomeNotice focusRef={outcomeRef}>{together.restored === 1 ? "Rimessa una ricetta" : `Rimesse ${together.restored} ricette`} tra quelle da controllare.</OutcomeNotice>
      ) : together && undoable.length ? (
        <OutcomeNotice
          focusRef={outcomeRef}
          action={
            <Button variant="secondary" disabled={decideAll.isPending} onClick={() => decideAll.mutate({ action: "restore", items: undoable })} aria-label="Annulla: rimettile tra quelle da controllare">
              {decideAll.isPending ? "Le rimetto…" : "Annulla"}
            </Button>
          }
        >
          {undoable.length === 1 ? "Scartata una ricetta." : `Scartate ${undoable.length} ricette.`}
          {together.kept ? (together.kept === 1 ? " Una nel frattempo è cambiata ed è rimasta com'è." : ` ${together.kept} nel frattempo sono cambiate e sono rimaste come sono.`) : null}
        </OutcomeNotice>
      ) : null}
      {toCheck.length > 1 ? (
        <Button
          variant="quiet"
          className={`${styles.more} fill-narrow`}
          disabled={decideAll.isPending}
          onClick={() => {
            if (window.confirm(`Scartare tutte le ${toCheck.length} ricette ancora da controllare di questa importazione? Per qualche giorno puoi rimetterle.`)) decideAll.mutate({ action: "discard", items: toCheck });
          }}
        >
          {decideAll.isPending ? "Un attimo…" : `Scarta le ${toCheck.length} da controllare`}
        </Button>
      ) : null}
      {decideAll.error ? (
        <p className={f.error} role="alert">
          {decideAll.error.message}
        </p>
      ) : null}
    </section>
  );
}
