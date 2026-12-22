import { type ImportBatch, type ImportItem, ImportLimits, type ImportToCheck, offersBookmark as bookmarkFrom, type RecipeBookmark, type RecipeDraft } from "@boh/contracts";
import { type QueryClient, useMutation, useQueryClient } from "@tanstack/react-query";
import { ExternalLink } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Button, ButtonLink } from "../../components/ui/Button.tsx";
import { Disclosure } from "../../components/ui/Disclosure.tsx";
import { Icon } from "../../components/ui/Icon.tsx";
import { RecipeArt } from "../../components/ui/RecipeArt.tsx";
import { api } from "../../lib/api.ts";
import { queryKeys } from "../../lib/queries.ts";
import { DOT, keepDots } from "../../lib/text.ts";
import f from "../forms.module.css";
import { AiKeyLink, needsAiKey } from "../settings/aiKey.tsx";
import { BookmarkActions } from "./Bookmarks.tsx";
import { DISCARD_LABEL, restorableDay, restoreRow } from "./Discard.tsx";
import styles from "./import.module.css";
import { ALREADY, draftState, outcomeOf, rowSource, rowTitle, withoutWaysOut } from "./importReport.ts";

/**
 * «Da controllare», «In lettura», «Non riuscite» (docs/algoritmi/import.md §4.2): what waits, from
 * every import, by what the person can do about it. A row just answered, by the person or by its
 * page (already a recipe), stays where it is for this visit, saying what happened.
 */

const GROUPS = ["ready", "pending", "failed"] as const;
export type Group = (typeof GROUPS)[number];

/** A row and its place, kept once answered: a discarded draft stays among the ones to check. */
export type PlacedRow = ImportToCheck & {
  group: Group;
  reading: boolean;
  /** It was being read when the list stopped having it, at this time: how it ended is still to know. */
  leftAt?: number;
};

export const isPending = (row: Pick<ImportItem, "status">) => row.status === "queued" || row.status === "running";
export const placed = (row: ImportToCheck): PlacedRow => ({ ...row, group: isPending(row) ? "pending" : row.status === "failed" ? "failed" : "ready", reading: row.status === "running" });

/** Rows the server no longer lists, answered during this visit or about to say how they ended. By item id. */
export type Answered = ReadonlyMap<string, PlacedRow>;

/** The server's rows and the ones just answered, in the server's order (api, `placesToCheck`); the newer of the two wins. */
export function withAnswered(rows: ImportToCheck[], answered: Answered): PlacedRow[] {
  const newer = (row: ImportToCheck, mine: ImportToCheck) => (row.draftVersion ?? -1) > (mine.draftVersion ?? -1) || Date.parse(row.updatedAt) > Date.parse(mine.updatedAt);
  const byId = new Map(answered);
  for (const row of rows) {
    const mine = byId.get(row.id);
    if (!mine || newer(row, mine)) byId.set(row.id, placed(row));
  }
  // The queue as it will be read, the oldest import first; the others from the newest.
  const byTime = (a: PlacedRow, b: PlacedRow) => (Date.parse(a.batchCreatedAt) - Date.parse(b.batchCreatedAt)) * (a.group === "pending" ? 1 : -1);
  return [...byId.values()].sort(
    (a, b) =>
      GROUPS.indexOf(a.group) - GROUPS.indexOf(b.group) || Number(b.reading) - Number(a.reading) || byTime(a, b) || a.batchId.localeCompare(b.batchId) || a.position - b.position,
  );
}

export const groupHeading = (group: Group) => document.getElementById(`to-check-${group}`);

/** The focus on a row; on the fold that hides it, if it is closed. False when the row is not here. */
export function focusRow(id: string): boolean {
  const row = document.querySelector<HTMLElement>(`[data-row="${id}"]`);
  const to = row?.closest("details:not([open])")?.querySelector("summary") ?? row;
  to?.focus({ preventScroll: true });
  return !!to;
}

/** An import as the server just answered it, and everything that depends on it. */
export function refreshImport(qc: QueryClient, b: ImportBatch) {
  qc.setQueryData(queryKeys.importBatch(b.id), b);
  return qc.invalidateQueries({ queryKey: queryKeys.imports });
}

/** The source's own picture, linked and never copied; plain while the page is still to be read. */
function RowPhoto({ row }: { row: ImportToCheck }) {
  const [failed, setFailed] = useState<string | null>(null);
  if (isPending(row)) return <span className={styles.photo} aria-hidden="true" />;
  if (!row.imageUrl || failed === row.imageUrl) return <RecipeArt categories={[]} size="small" className={styles.photo} seed={row.id} />;
  return <img className={styles.photo} src={row.imageUrl} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(row.imageUrl)} />;
}

/** The site, as the link to the original page: small, because the row is about our copy. */
export function RowSource({ item, title }: { item: ImportItem | ImportToCheck; title: string }) {
  const parts = rowSource(item);
  if (!parts.length) return null;
  const text = parts.join(DOT);
  return (
    <p className={styles.rowSource}>
      <a href={item.url} target="_blank" rel="noopener noreferrer" className={styles.sourceLink} aria-label={`${text}, l'originale di ${title}`}>
        {text}
        <Icon as={ExternalLink} size={14} />
      </a>
    </p>
  );
}

type Tone = "muted" | "warning" | "danger";

/** «GialloZafferano ne legge 3 al minuto»: why a page waits. */
const pace = (row: ImportToCheck) => (row.sourceName && row.sourceRatePerMinute ? `${row.sourceName} ne legge ${row.sourceRatePerMinute} al minuto` : null);

/** Whether TikTok can be read with the account's AI key; undefined while it is not known yet. */
export type KeyWorks = boolean | undefined;

/** The buttons of a page we could not read: they are the ways out its message ends with. */
const offersBookmark = (row: ImportToCheck) => row.status === "failed" && bookmarkFrom(row.errorCode, !!row.sourceName);
const needsKey = (row: ImportToCheck, keyWorks: KeyWorks) => needsAiKey(row.errorCode) && !keyWorks;
const offersWriting = (row: ImportToCheck, keyWorks: KeyWorks) => offersBookmark(row) || (outcomeOf(row) === "failed" && !row.retryable && !needsKey(row, keyWorks));

/** The line under the source: what is missing, how it is going, or why it did not work. */
function stateOf(row: ImportToCheck, { undoDay, keyWorks, paceTold }: RowContext): { text: string; tone: Tone } {
  if (row.bookmarkId) return { text: "Tra i segnalibri: la trovi in «Da completare», tra le tue ricette", tone: "muted" };
  const why = row.message && offersWriting(row, keyWorks) ? withoutWaysOut(row.message) : row.message;
  const outcome = outcomeOf(row);
  switch (outcome) {
    case "imported":
    case "yours":
    case "inCatalog":
      return { text: ALREADY[outcome], tone: "muted" };
    case "running":
      return { text: row.message ?? "Ci vuole circa un minuto", tone: "muted" };
    case "queued": {
      // «Il sito non ha risposto: riproviamo tra poco» when the worker put it back in the queue.
      const wait = why ?? (paceTold ? null : pace(row));
      return { text: wait ? `In coda · ${wait}` : "In coda", tone: "muted" };
    }
    case "ready": {
      const { text, open } = draftState(row);
      return { text, tone: open ? "warning" : "muted" };
    }
    case "discarded": {
      const day = undoDay ? restorableDay(row.restorableUntil) : null;
      return { text: day ? `Scartata · puoi rimetterla fino al ${day}` : "Scartata", tone: "muted" };
    }
    case "cancelled":
      return { text: "Fermata", tone: "muted" };
    case "notLink":
      return { text: "Questa riga non è un link", tone: "danger" };
    // Nothing went wrong: the page has no recipe, or the site is one we do not read.
    case "titleOnly":
    case "notImportable":
      return { text: why ?? "Non importabile", tone: "muted" };
    default:
      return { text: why ?? "Non riuscita", tone: "danger" };
  }
}

interface RowContext {
  keyWorks: KeyWorks;
  /** A discarded row says until when it can come back: only where it is still here after a reload. */
  undoDay: boolean;
  /** The fold of the queue says how fast each site is read: its rows do not repeat it. */
  paceTold: boolean;
}

export interface RowEvents {
  /** The answer to a row, to keep on screen. null: the row is back as the server says. */
  onAnswered: (id: string, row: PlacedRow | null) => void;
  /** «Riprova» was pressed: the row is in the queue again, in another place. */
  onRetried: (title: string) => void;
  /** «Toglila» was pressed: the row is gone, and the focus with it. */
  onDismissed: (title: string) => void;
  /** «Rimettila» on a page imported again later: the row does not come back, the newer one counts. */
  onReplaced: (title: string) => void;
}

function Row({ row, context, onAnswered, onRetried, onDismissed, onReplaced }: { row: PlacedRow; context: RowContext } & RowEvents) {
  const qc = useQueryClient();
  const outcome = outcomeOf(row);
  const title = rowTitle(row);
  const state = stateOf(row, context);
  // The button that was pressed is gone: its row, which says what happened, takes the focus. After
  // the next paint, because the row may be moving to another group.
  const settle = () => requestAnimationFrame(() => focusRow(row.id));
  const refresh = () => void qc.invalidateQueries({ queryKey: queryKeys.imports });

  const discard = useMutation({
    mutationFn: () => api<RecipeDraft>(`/recipe-drafts/${row.draftId}/discard`, { method: "POST", body: { expectedVersion: row.draftVersion } }),
    onSuccess: (d) => {
      onAnswered(row.id, { ...row, status: "cancelled", errorCode: "DISCARDED", draftVersion: d.version, restorableUntil: d.restorableUntil });
      refresh();
      settle();
    },
    onError: refresh,
  });
  const restore = useMutation({
    mutationFn: () => restoreRow(qc, row, row.batchId),
    onSuccess: (now) => {
      // Saved meanwhile, by you or by someone else: the row says so, with the way to the recipe.
      onAnswered(row.id, now?.status === "duplicate" ? { ...row, ...now } : null);
      if (now === null) onReplaced(title);
      else settle();
    },
    onError: refresh,
  });
  const ask = useMutation({
    mutationFn: (what: "stop" | "dismiss" | "retry") =>
      what === "retry"
        ? api<ImportBatch>(`/recipe-imports/${row.batchId}/retry`, { method: "POST", body: { itemIds: [row.id] } })
        : api<ImportBatch>(`/recipe-imports/items/${row.id}/${what}`, { method: "POST", body: {} }),
    onSuccess: async (b, what) => {
      const now = b.items.find((i) => i.id === row.id);
      // Read in the meantime: then there is nothing to stop, and the list says how it ended.
      if (what === "stop" && now?.status === "cancelled") onAnswered(row.id, { ...row, ...now });
      await refreshImport(qc, b);
      if (what === "dismiss") return onDismissed(title);
      if (what === "retry") onRetried(title);
      settle();
    },
    onError: refresh,
  });
  const busy = discard.isPending || restore.isPending || ask.isPending;
  const error = discard.error ?? restore.error ?? ask.error;

  const no = (
    <Button variant="quiet" disabled={busy} onClick={() => discard.mutate()} aria-label={`${DISCARD_LABEL}: ${title}`}>
      {discard.isPending ? "La scarto…" : DISCARD_LABEL}
    </Button>
  );
  const away = (
    <Button variant="quiet" disabled={busy} onClick={() => ask.mutate("dismiss")} aria-label={`Toglila: ${title}`}>
      Toglila
    </Button>
  );
  const actions = (): ReactNode => {
    switch (outcome) {
      case "ready":
        return (
          <>
            <ButtonLink to={`/importazioni/${row.draftId}`} aria-label={`Controlla e salva: ${title}`}>
              Controlla
            </ButtonLink>
            {no}
          </>
        );
      case "queued":
      case "running":
        return (
          <Button variant="quiet" disabled={busy} onClick={() => ask.mutate("stop")} aria-label={`Ferma: ${title}`}>
            {ask.isPending ? "La fermo…" : "Ferma"}
          </Button>
        );
      case "discarded":
        return (
          <Button variant="secondary" disabled={busy} onClick={() => restore.mutate()} aria-label={`Rimettila: ${title}`}>
            {restore.isPending ? "La rimetto…" : "Rimettila"}
          </Button>
        );
      case "imported":
      case "yours":
      case "inCatalog":
        return row.recipeId ? (
          <ButtonLink to={`/ricette/${row.recipeId}`} variant="secondary" aria-label={`Apri la ricetta: ${title}`}>
            Apri la ricetta
          </ButtonLink>
        ) : null;
      case "notLink":
        return away;
      case "failed":
        return (
          <>
            {needsAiKey(row.errorCode) && context.keyWorks === undefined ? null : needsKey(row, context.keyWorks) ? (
              <AiKeyLink label={`Aggiungi la chiave AI per: ${title}`} className="">
                Aggiungi la chiave
              </AiKeyLink>
            ) : row.retryable ? (
              <Button variant="secondary" disabled={busy} onClick={() => ask.mutate("retry")} aria-label={`Riprova: ${title}`}>
                Riprova
              </Button>
            ) : (
              <ButtonLink to="/ricette/nuova" variant="secondary" aria-label={`Scrivila tu: ${title}`}>
                Scrivila tu
              </ButtonLink>
            )}
            {away}
          </>
        );
      default:
        return null;
    }
  };
  return (
    <li className={styles.row} data-outcome={outcome}>
      <RowPhoto row={row} />
      <div data-row={row.id} tabIndex={-1} className={styles.rowBody}>
        <p className={styles.rowTitle}>{outcome === "running" ? "La sto leggendo…" : title}</p>
        <RowSource item={row} title={title} />
        <p className={styles.rowState} data-tone={state.tone}>
          {keepDots(state.text)}
        </p>
        {error ? (
          <p className={f.error} role="alert">
            {error.message}
          </p>
        ) : null}
      </div>
      <div className={styles.rowActions}>
        {offersBookmark(row) ? (
          <BookmarkActions
            item={row}
            title={title}
            onSaved={(b: RecipeBookmark) => {
              onAnswered(row.id, { ...row, bookmarkId: b.id, bookmarkTitle: b.title });
              refresh();
              settle();
            }}
            discard={row.draftId ? no : away}
          />
        ) : (
          actions()
        )}
      </div>
    </li>
  );
}

/** More than these in the queue and the ones after the page being read are folded away. */
const QUEUE_SHOWN = 3;

const TITLES: Record<Group, string> = { ready: "Da controllare", pending: "In lettura", failed: "Non riuscite" };

export interface More {
  /** The rows asked for so far, in each group. */
  limit: number;
  ask: (limit: number) => void;
  pending: boolean;
}

/** Under a group longer than what was asked: the rest, or as many as the page can hold. */
function MoreRows({ over, listed, lastId, more }: { over: number; listed: number; lastId: string | undefined; more: More }) {
  if (over <= 0) return null;
  const next = Math.min(over, ImportLimits.toCheckMax - listed);
  if (next <= 0) return <p className={f.hint}>{over === 1 ? "Ce n'è un'altra: compare" : `Ce ne sono altre ${over}: compaiono`} quando hai risposto a queste.</p>;
  return (
    <Button
      variant="secondary"
      className={`${styles.more} fill-narrow`}
      disabled={more.pending}
      onClick={() => {
        // The button goes away or moves: from the last row, the next step is the first new one.
        if (lastId) focusRow(lastId);
        more.ask(Math.min(ImportLimits.toCheckMax, Math.max(more.limit + ImportLimits.toCheckPage, listed + next)));
      }}
    >
      {more.pending ? "Un attimo…" : next < over ? `Mostrane altre ${next}` : over === 1 ? "Mostra l'altra" : `Mostra le altre ${over}`}
    </Button>
  );
}

export function ToCheck({
  rows,
  totals,
  more,
  keyWorks,
  batchId,
  ...events
}: {
  rows: PlacedRow[];
  /** The rows the server has in each group, and how many of them it sent. */
  totals: Record<Group, { all: number; listed: number }>;
  more: More;
  keyWorks: KeyWorks;
  /** The import in the address: only its discarded rows are still here after a reload. */
  batchId: string | null;
} & RowEvents) {
  // A row that changes group, or leaves the fold, is drawn anew: the focus that was in it follows it.
  const held = useRef<string | null>(null);
  useEffect(() => {
    if (held.current && document.activeElement === document.body && !focusRow(held.current)) held.current = null;
  });

  const of = (group: Group) => rows.filter((row) => row.group === group);
  const pending = of("pending");
  // Shown: what is being read, else the next one, with the rows stopped before it.
  const shown = Math.max(pending.findIndex(isPending), pending.findLastIndex((row) => row.status === "running")) + 1;
  const waiting = totals.pending.all - pending.slice(0, shown).filter(isPending).length;
  // Once folded it stays so while it empties: the list does not open by itself at the third row.
  const [folded, setFolded] = useState(false);
  const fold = waiting > 0 && (folded || pending.length > QUEUE_SHOWN);
  if (fold !== folded) setFolded(fold);

  const list = (some: PlacedRow[]) => (
    <ul className={styles.rows}>
      {some.map((row) => (
        <Row key={row.id} row={row} context={{ keyWorks, undoDay: row.batchId === batchId, paceTold: fold }} {...events} />
      ))}
    </ul>
  );
  const moreOf = (group: Group, some: PlacedRow[]) => <MoreRows over={totals[group].all - totals[group].listed} listed={totals[group].listed} lastId={some.at(-1)?.id} more={more} />;

  const section = (group: Group, count: number, children: ReactNode) => (
    <section className={styles.group} aria-labelledby={`to-check-${group}`}>
      <h2 id={`to-check-${group}`} tabIndex={-1} className={styles.heading}>
        {group === "pending" && !pending.some(isPending) ? "Appena finite" : TITLES[group]}
        {count ? " " : null}
        {count ? <span className={styles.count}>{count}</span> : null}
      </h2>
      {children}
    </section>
  );
  const plain = (group: "ready" | "failed", counts: (row: PlacedRow) => boolean) => {
    const some = of(group);
    if (!some.length) return null;
    return section(
      group,
      some.filter(counts).length,
      <>
        {list(some)}
        {moreOf(group, some)}
      </>,
    );
  };
  const paces = [...new Set(pending.filter(isPending).map(pace))].filter((p) => p !== null);

  return (
    <div
      className={styles.groups}
      onFocus={(e) => {
        held.current = e.target.closest("li")?.querySelector<HTMLElement>("[data-row]")?.dataset.row ?? null;
      }}
      onBlur={() => {
        held.current = null;
      }}
    >
      {plain("ready", (row) => outcomeOf(row) === "ready")}
      {pending.length
        ? section(
            "pending",
            totals.pending.all,
            fold ? (
              <div className={styles.queue}>
                {list(pending.slice(0, shown))}
                <Disclosure title={waiting === 1 ? "Un'altra in coda" : `Altre ${waiting} in coda`} hint={paces.length ? paces.join(DOT) : undefined}>
                  {list(pending.slice(shown))}
                  {moreOf("pending", pending)}
                </Disclosure>
              </div>
            ) : (
              <>
                {list(pending)}
                {moreOf("pending", pending)}
              </>
            ),
          )
        : null}
      {plain("failed", (row) => row.status === "failed" && !row.bookmarkId)}
    </div>
  );
}
