import type { ImportBatch, ImportBatchSummary, ImportItem, ImportSelection } from "@boh/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { Button, ButtonLink } from "../../components/ui/Button.tsx";
import { Badge, PageHeader } from "../../components/ui/Page.tsx";
import { ErrorState, Loading } from "../../components/ui/Status.tsx";
import { api, ApiError, newIdempotencyKey } from "../../lib/api.ts";
import { ensureGuestSession, importBatchesQuery, importBatchQuery, importSelectionsQuery, queryKeys, sourcesQuery } from "../../lib/queries.ts";
import f from "../forms.module.css";
import styles from "./import.module.css";
import { AccountOnly, GATES } from "../account/AccountGate.tsx";
import { DuplicateNotice, duplicateOf } from "./DuplicateNotice.tsx";

const MAX_URLS = 20;

function splitUrls(text: string): string[] {
  return text
    .split(/\s+/)
    .map((u) => u.trim())
    .filter(Boolean);
}

/** Short readable form of a link: host + path, no protocol. */
function shortUrl(url: string): string {
  try {
    const u = new URL(url);
    const path = decodeURIComponent(u.pathname).replace(/\.html?$/, "").replace(/[-_]+/g, " ");
    return `${u.hostname.replace(/^www\./, "")}${path === "/" ? "" : ` · ${path.replace(/^\//, "")}`}`;
  } catch {
    return url;
  }
}

const dateLabel = (iso: string) => new Date(iso).toLocaleString("it-IT", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

const STATUS_LABEL: Record<ImportItem["status"], string> = {
  queued: "In coda",
  running: "La sto leggendo…",
  ready: "Da controllare",
  imported: "Salvata",
  duplicate: "Ce l'hai già",
  failed: "Non riuscita",
  cancelled: "Fermata",
};

function ItemRow({ item, onRetry, retrying }: { item: ImportItem; onRetry: (id: string) => void; retrying: boolean }) {
  const title = item.title ?? shortUrl(item.url);
  // Someone else made this page public first: link to theirs (docs/decisions.md, 18/12/2026).
  const inCatalog = item.status === "duplicate" && item.errorCode === "DUPLICATE_RECIPE";
  return (
    <li className={styles.item} data-status={item.status}>
      <span className={styles.dot} aria-hidden="true" />
      <div className={styles.itemBody}>
        <p className={styles.itemTitle}>{title}</p>
        <p className={styles.itemMeta}>
          <span className={styles.statusText}>{inCatalog ? "Già nel catalogo" : STATUS_LABEL[item.status]}</span>
          {item.status === "ready" && item.updatesExisting ? <> · aggiorna una ricetta che hai già</> : null}
          {item.message && item.status !== "ready" ? <> · {item.message}</> : null}
        </p>
        {item.title ? (
          <p className={styles.itemUrl}>
            <a href={item.url} target="_blank" rel="noopener noreferrer">
              {shortUrl(item.url)}
            </a>
          </p>
        ) : null}
      </div>
      <div className={styles.itemAction}>
        {item.status === "ready" && item.draftId ? (
          <ButtonLink to={`/importazioni/${item.draftId}`} aria-label={`Controlla e salva: ${title}`}>
            Controlla
          </ButtonLink>
        ) : (item.status === "imported" || item.status === "duplicate") && item.recipeId ? (
          <ButtonLink to={`/ricette/${item.recipeId}`} variant="secondary" aria-label={`Apri: ${title}`}>
            {inCatalog ? "Apri la ricetta" : "Apri"}
          </ButtonLink>
        ) : item.status === "failed" && item.retryable ? (
          <Button variant="secondary" disabled={retrying} onClick={() => onRetry(item.id)} aria-label={`Riprova: ${title}`}>
            Riprova
          </Button>
        ) : item.status === "failed" ? (
          <ButtonLink to="/ricette/nuova" variant="secondary" aria-label={`Scrivila a mano: ${title}`}>
            Scrivila tu
          </ButtonLink>
        ) : null}
      </div>
    </li>
  );
}

function BatchProgress({ batchId }: { batchId: string }) {
  const qc = useQueryClient();
  const batch = useQuery(importBatchQuery(batchId));
  const headingRef = useRef<HTMLHeadingElement>(null);
  const update = (b: ImportBatch) => {
    qc.setQueryData(queryKeys.importBatch(batchId), b);
    void qc.invalidateQueries({ queryKey: queryKeys.imports, exact: true });
  };
  const retry = useMutation({
    mutationFn: (itemIds?: string[]) => api<ImportBatch>(`/recipe-imports/${batchId}/retry`, { method: "POST", body: itemIds ? { itemIds } : {} }),
    onSuccess: update,
  });
  const cancel = useMutation({
    mutationFn: () => api<ImportBatch>(`/recipe-imports/${batchId}/cancel`, { method: "POST", body: {} }),
    onSuccess: update,
  });
  const wasRunning = useRef(false);
  useEffect(() => {
    if (batch.data?.status === "running") wasRunning.current = true;
    else if (wasRunning.current && batch.data) {
      wasRunning.current = false;
      void qc.invalidateQueries({ queryKey: queryKeys.imports, exact: true });
    }
  }, [batch.data, qc]);

  if (batch.isPending) return <Loading label="Carico l'importazione…" />;
  if (batch.isError) {
    if (batch.error instanceof ApiError && (batch.error.status === 404 || batch.error.status === 401)) {
      return (
        <div className={styles.panel}>
          <p className={f.rowTitle}>Importazione non trovata</p>
          <p className={f.hint}>Forse è di un altro browser, oppure il link è sbagliato.</p>
        </div>
      );
    }
    return <ErrorState error={batch.error} onRetry={() => void batch.refetch()} />;
  }
  const b = batch.data;
  const c = b.counts;
  const done = c.total - c.pending;
  const retryable = b.items.filter((i) => i.status === "failed" && i.retryable).length;
  const pct = c.total === 0 ? 100 : Math.round((done / c.total) * 100);
  const actionError = (retry.error ?? cancel.error) as Error | null;

  return (
    <section className={styles.panel} aria-labelledby="batch-title">
      <div className={styles.panelHead}>
        <div>
          <h2 id="batch-title" ref={headingRef} tabIndex={-1} className={styles.panelTitle}>
            {b.selection ? "Selezione consigliata" : "La tua importazione"}
          </h2>
          <p className={f.hint}>Iniziata il {dateLabel(b.createdAt)}</p>
        </div>
        <Badge tone={b.status === "running" ? "warning" : b.status === "done" ? "success" : "muted"}>
          {b.status === "running" ? "In corso" : b.status === "done" ? "Finita" : "Fermata"}
        </Badge>
      </div>

      <div
        className={styles.progress}
        role="progressbar"
        aria-label="Pagine lette"
        aria-valuemin={0}
        aria-valuemax={c.total}
        aria-valuenow={done}
        aria-valuetext={`${done} di ${c.total}`}
      >
        <span className={styles.progressBar} style={{ width: `${pct}%` }} />
      </div>
      <p className={styles.summary} aria-live="polite">
        <strong>
          {done} di {c.total}
        </strong>{" "}
        lette
        {c.ready ? <> · <span className={styles.sumReady}>{c.ready} da controllare</span></> : null}
        {c.imported ? <> · {c.imported} salvate</> : null}
        {c.duplicate ? <> · {c.duplicate} già nel catalogo o tra le tue</> : null}
        {c.failed ? <> · <span className={styles.sumFailed}>{c.failed} non riuscite</span></> : null}
        {c.cancelled ? <> · {c.cancelled} fermate</> : null}
      </p>
      {b.status === "running" ? (
        <p className={f.hint}>Leggiamo le pagine con calma, poche al minuto, per non disturbare i siti. Puoi chiudere la pagina: l'importazione continua.</p>
      ) : null}

      {retryable > 0 || c.pending > 0 ? (
        <div className={f.actions}>
          {retryable > 0 ? (
            <Button variant="secondary" disabled={retry.isPending} onClick={() => retry.mutate(undefined)}>
              {retry.isPending ? "Riprovo…" : `Riprova le non riuscite (${retryable})`}
            </Button>
          ) : null}
          {c.pending > 0 ? (
            <Button variant="secondary" disabled={cancel.isPending} onClick={() => cancel.mutate()}>
              {cancel.isPending ? "Fermo…" : "Ferma quelle in coda"}
            </Button>
          ) : null}
        </div>
      ) : null}
      {actionError ? (
        <p className={f.error} role="alert">
          {actionError.message}
        </p>
      ) : null}

      <ul className={styles.items}>
        {b.items.map((item) => (
          <ItemRow key={item.id} item={item} retrying={retry.isPending} onRetry={(id) => retry.mutate([id])} />
        ))}
      </ul>
    </section>
  );
}

function PasteForm({ onStarted, supported }: { onStarted: (b: ImportBatch) => void; supported: string[] }) {
  const [text, setText] = useState("");
  const intentKey = useRef(newIdempotencyKey());
  const ids = { area: useId(), help: useId(), count: useId() };
  const urls = splitUrls(text);
  const tooMany = urls.length > MAX_URLS;
  const start = useMutation({
    mutationFn: async () => {
      await ensureGuestSession();
      return api<ImportBatch>("/recipe-imports", { method: "POST", body: { urls }, idempotencyKey: intentKey.current });
    },
    onSuccess: (b) => {
      intentKey.current = newIdempotencyKey();
      setText("");
      onStarted(b);
    },
  });
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (urls.length > 0 && !tooMany) start.mutate();
  };
  return (
    <form className={styles.paste} onSubmit={onSubmit} noValidate>
      <label htmlFor={ids.area} className={styles.cardTitle}>
        Incolla i link
      </label>
      <p id={ids.help} className={f.hint}>
        Uno per riga, fino a {MAX_URLS}.{" "}
        {supported.length ? (
          <>
            Oggi si importa da: <strong>{supported.join(", ")}</strong>.
            {supported.includes("TikTok") ? " Per TikTok incolla il link del video, anche quello corto di «Condividi»." : null}
          </>
        ) : (
          "Al momento nessun sito è importabile."
        )}
      </p>
      <textarea
        id={ids.area}
        className={`${f.input} ${styles.textarea}`}
        rows={5}
        value={text}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        placeholder={"https://ricette.giallozafferano.it/…\nhttps://vm.tiktok.com/…"}
        aria-describedby={`${ids.help} ${ids.count}`}
        aria-invalid={tooMany}
        onChange={(e) => setText(e.target.value)}
      />
      <div className={styles.pasteFoot}>
        <p id={ids.count} className={tooMany ? f.error : f.hint} aria-live="polite">
          {urls.length === 0 ? "Nessun link" : urls.length === 1 ? "1 link" : `${urls.length} link`}
          {tooMany ? ` · massimo ${MAX_URLS}: togline qualcuno` : ""}
        </p>
        <Button type="submit" disabled={start.isPending || urls.length === 0 || tooMany}>
          {start.isPending ? "Avvio…" : "Importa"}
        </Button>
      </div>
      {start.isError ? (
        duplicateOf(start.error) ? (
          <DuplicateNotice duplicate={duplicateOf(start.error)!}>Qualcuno l'ha importata prima di te: è nel catalogo per tutti.</DuplicateNotice>
        ) : (
          <p className={f.error} role="alert">
            {(start.error as Error).message}
          </p>
        )
      ) : null}
    </form>
  );
}

function SelectionCard({ selection, onStarted }: { selection: ImportSelection; onStarted: (b: ImportBatch) => void }) {
  const intentKey = useRef(newIdempotencyKey());
  const start = useMutation({
    mutationFn: async () => {
      await ensureGuestSession();
      return api<ImportBatch>("/recipe-imports", { method: "POST", body: { selection: selection.key }, idempotencyKey: intentKey.current });
    },
    onSuccess: (b) => {
      intentKey.current = newIdempotencyKey();
      onStarted(b);
    },
  });
  return (
    <section className={styles.selection} aria-labelledby={`sel-${selection.key}`}>
      <p className={styles.eyebrow}>Non sai da dove partire?</p>
      <h2 id={`sel-${selection.key}`} className={styles.cardTitle}>
        {selection.title}
      </h2>
      <p className={styles.selectionText}>{selection.description}</p>
      <p className={f.hint}>
        {selection.recipes.length} ricette da {selection.sourceName} · nel catalogo per tutti · con link e autore dell'originale
      </p>
      <details className={styles.details}>
        <summary>Vedi l'elenco</summary>
        <ul className={styles.selectionList}>
          {selection.recipes.map((r) => (
            <li key={r.url}>{r.title}</li>
          ))}
        </ul>
      </details>
      {selection.available ? (
        // Several selections share the button text: its description names which one.
        <Button size="large" className={styles.selectionButton} aria-describedby={`sel-${selection.key}`} disabled={start.isPending} onClick={() => start.mutate()}>
          {start.isPending ? "Avvio…" : "Importa la selezione consigliata"}
        </Button>
      ) : (
        <p className={f.hint}>Le importazioni da {selection.sourceName} sono sospese: per ora puoi inserire le ricette a mano.</p>
      )}
      {start.isError ? (
        <p className={f.error} role="alert">
          {(start.error as Error).message}
        </p>
      ) : null}
    </section>
  );
}

function RecentBatches({ items, current }: { items: ImportBatchSummary[]; current: string | null }) {
  const others = items.filter((b) => b.id !== current);
  if (others.length === 0) return null;
  return (
    <section aria-labelledby="recent-title" className={styles.recent}>
      <h2 id="recent-title" className={styles.sectionTitle}>
        Importazioni recenti
      </h2>
      <ul className={styles.recentList}>
        {others.map((b) => (
          <li key={b.id}>
            <Link to={`/importa?lotto=${b.id}`} className={styles.recentLink}>
              <span className={styles.recentTitle}>{b.selection ? "Selezione consigliata" : `${b.counts.total} ${b.counts.total === 1 ? "link" : "link"}`}</span>
              <span className={f.hint}>
                {dateLabel(b.createdAt)}
                {b.status === "running" ? " · in corso" : ""}
                {b.counts.ready ? ` · ${b.counts.ready} da controllare` : ""}
                {b.counts.failed ? ` · ${b.counts.failed} non riuscite` : ""}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

function ImportPageContent() {
  const [params, setParams] = useSearchParams();
  const qc = useQueryClient();
  const batchId = params.get("lotto");
  const validId = batchId && /^[0-9a-f-]{36}$/i.test(batchId) ? batchId : null;
  const sources = useQuery(sourcesQuery);
  const selections = useQuery(importSelectionsQuery);
  const recent = useQuery(importBatchesQuery);
  const progressRef = useRef<HTMLDivElement>(null);

  const supported = (sources.data?.recipeSources ?? [])
    .filter((src) => src.status === "enabled" && src.permissions.fetchAllowed && src.allowedHosts.length > 0)
    .map((src) => src.name);

  const onStarted = (b: ImportBatch) => {
    qc.setQueryData(queryKeys.importBatch(b.id), b);
    void qc.invalidateQueries({ queryKey: queryKeys.imports, exact: true });
    void qc.invalidateQueries({ queryKey: queryKeys.me });
    setParams({ lotto: b.id });
    requestAnimationFrame(() => {
      progressRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      progressRef.current?.querySelector<HTMLElement>("h2")?.focus({ preventScroll: true });
    });
  };

  return (
    <>
      <PageHeader
        title="Boh, importa ricette"
        lead="Incolla dei link: leggiamo la ricetta e te la prepariamo come bozza. La controlli, la sistemi e la salvi nel catalogo: la leggono tutti, con il link all'originale."
      />

      <div className={styles.grid}>
        <div className={styles.main}>
          <PasteForm onStarted={onStarted} supported={supported} />
          <div ref={progressRef} className={styles.progressAnchor}>
            {validId ? <BatchProgress key={validId} batchId={validId} /> : null}
          </div>
          {recent.data ? <RecentBatches items={recent.data.items} current={validId} /> : null}
        </div>

        <aside className={styles.side} aria-label="Altri modi per aggiungere ricette">
          {selections.isPending ? (
            <Loading />
          ) : selections.isError ? (
            <ErrorState error={selections.error} onRetry={() => void selections.refetch()} />
          ) : (
            selections.data.items.map((sel) => <SelectionCard key={sel.key} selection={sel} onStarted={onStarted} />)
          )}
          <section className={styles.ownCard} aria-labelledby="own-title">
            <h2 id="own-title" className={styles.cardTitle}>
              Scrivila tu
            </h2>
            <p className={f.hint}>Per le ricette di casa o dei siti che non importiamo: titolo, dosi, ingredienti e passaggi.</p>
            <ButtonLink to="/ricette/nuova" variant="secondary">
              Nuova ricetta
            </ButtonLink>
          </section>
          <p className={styles.fineprint}>
            Importiamo solo dai siti verificati nella pagina <Link to="/fonti">Fonti</Link>. Le foto restano sul sito originale: le mostriamo
            con un link, senza copiarle.
          </p>
        </aside>
      </div>
    </>
  );
}

/** Needs an account (docs/decisions.md, «Cosa serve l'account»); guests see the sign-in panel. */
export function ImportPage() {
  return (
    <AccountOnly title="Boh, importa ricette" gate={GATES.recipes}>
      <ImportPageContent />
    </AccountOnly>
  );
}
