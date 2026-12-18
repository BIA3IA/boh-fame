import { type ImportBatch, type ImportBatchSummary, type ImportItem, ImportLimits } from "@boh/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, Fragment, useEffect, useId, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import { Link, useSearchParams } from "react-router";
import { Button, ButtonLink } from "../../components/ui/Button.tsx";
import { Icon } from "../../components/ui/Icon.tsx";
import { Badge, PageHeader } from "../../components/ui/Page.tsx";
import { ErrorState, Loading } from "../../components/ui/Status.tsx";
import { api, ApiError, newIdempotencyKey } from "../../lib/api.ts";
import { ensureGuestSession, importBatchesQuery, importBatchQuery, importedRecipesQuery, queryKeys, sourcesQuery } from "../../lib/queries.ts";
import f from "../forms.module.css";
import styles from "./import.module.css";
import recipeStyles from "./recipes.module.css";
import { AccountOnly, GATES } from "../account/AccountGate.tsx";
import { DuplicateNotice, duplicateOf } from "./DuplicateNotice.tsx";
import { RecipeCard } from "./RecipeCard.tsx";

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

/** Failures that are about the site, not about this page: nothing to retry («Scrivila tu»). */
const NOT_IMPORTABLE = new Set(["UNSUPPORTED_SOURCE", "SOURCE_DISABLED", "FETCH_BLOCKED"]);

type Outcome = "queued" | "running" | "ready" | "imported" | "yours" | "inCatalog" | "repeated" | "notLink" | "notImportable" | "failed" | "cancelled";

/** One outcome per report row (docs/algoritmi/import.md §4.2). */
export function outcomeOf(item: Pick<ImportItem, "status" | "errorCode">): Outcome {
  switch (item.status) {
    case "duplicate":
      return item.errorCode === "DUPLICATE_IN_BATCH" ? "repeated" : item.errorCode === "DUPLICATE_RECIPE" ? "inCatalog" : "yours";
    case "failed":
      return item.errorCode === "VALIDATION_FAILED" ? "notLink" : item.errorCode && NOT_IMPORTABLE.has(item.errorCode) ? "notImportable" : "failed";
    default:
      return item.status;
  }
}

/** What the row says: a short state, then (if any) what happened in a sentence. */
function rowText(item: ImportItem, outcome: Outcome): { label: string; detail: string | null } {
  switch (outcome) {
    case "queued":
      return {
        label: "In coda",
        detail: item.sourceName && item.sourceRatePerMinute ? `${item.sourceName} ne legge ${item.sourceRatePerMinute} al minuto` : null,
      };
    case "running":
      return { label: "Sto leggendo la pagina", detail: null };
    case "ready":
      return { label: "Pronta da controllare", detail: item.updatesExisting ? "aggiorna una ricetta che hai già" : null };
    case "imported":
      return { label: "Salvata", detail: null };
    case "yours":
      return { label: "È già tra le tue ricette, uguale", detail: null };
    case "inCatalog":
      return { label: "Già nel catalogo", detail: "Qualcuno l'ha importata prima di te" };
    case "repeated":
      return { label: "Ripetuta", detail: "Questo link c'è già più su" };
    case "notLink":
      return { label: "Questa riga non è un link", detail: null };
    case "notImportable":
      return { label: "Non importabile", detail: item.message };
    case "failed":
      return { label: "Non riuscita", detail: item.message };
    case "cancelled":
      return { label: "Fermata", detail: null };
  }
}

function ItemRow({ item, onRetry, retrying }: { item: ImportItem; onRetry: (id: string) => void; retrying: boolean }) {
  const title = item.title ?? shortUrl(item.url);
  const outcome = outcomeOf(item);
  const { label, detail } = rowText(item, outcome);
  return (
    <li className={styles.item} data-status={item.status} data-outcome={outcome}>
      <span className={styles.dot} aria-hidden="true" />
      <div className={styles.itemBody}>
        <p className={styles.itemTitle}>{title}</p>
        <p className={styles.itemMeta}>
          <span className={styles.statusText}>{label}</span>
          {detail ? <> · {detail}</> : null}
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
        {outcome === "ready" && item.draftId ? (
          <ButtonLink to={`/importazioni/${item.draftId}`} aria-label={`Controlla e salva: ${title}`}>
            Controlla
          </ButtonLink>
        ) : (outcome === "imported" || outcome === "yours" || outcome === "inCatalog") && item.recipeId ? (
          <ButtonLink to={`/ricette/${item.recipeId}`} variant="secondary" aria-label={`Apri: ${title}`}>
            {outcome === "inCatalog" ? "Apri la ricetta" : "Apri"}
          </ButtonLink>
        ) : outcome === "failed" && item.retryable ? (
          <Button variant="secondary" disabled={retrying} onClick={() => onRetry(item.id)} aria-label={`Riprova: ${title}`}>
            Riprova
          </Button>
        ) : outcome === "failed" || outcome === "notImportable" ? (
          <ButtonLink to="/ricette/nuova" variant="secondary" aria-label={`Scrivila a mano: ${title}`}>
            Scrivila tu
          </ButtonLink>
        ) : null}
      </div>
    </li>
  );
}

/** Singular and plural of each count in the report's first line, in this order. */
const COUNT_WORDS: Array<[Outcome | "pending", string, string]> = [
  ["pending", "in coda", "in coda"],
  ["ready", "pronta", "pronte"],
  ["imported", "salvata", "salvate"],
  ["yours", "già tua", "già tue"],
  ["inCatalog", "già nel catalogo", "già nel catalogo"],
  ["repeated", "ripetuta", "ripetute"],
  ["notLink", "non è un link", "non sono link"],
  ["notImportable", "non importabile", "non importabili"],
  ["failed", "non riuscita", "non riuscite"],
  ["cancelled", "fermata", "fermate"],
];

/** «12 link: 8 pronte, 2 già nel catalogo, 1 non importabile, 1 non riuscita». */
export function reportCounts(items: Array<Pick<ImportItem, "status" | "errorCode">>): { total: string; parts: Array<{ key: string; text: string }> } {
  const n = new Map<string, number>();
  for (const i of items) {
    const o = outcomeOf(i);
    const key = o === "queued" || o === "running" ? "pending" : o;
    n.set(key, (n.get(key) ?? 0) + 1);
  }
  return {
    total: `${items.length} link`,
    parts: COUNT_WORDS.filter(([k]) => n.get(k)).map(([k, one, many]) => ({ key: k, text: `${n.get(k)} ${n.get(k) === 1 ? one : many}` })),
  };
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
  const report = reportCounts(b.items);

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
        <strong>{report.total}</strong>
        {report.parts.length ? ": " : null}
        {report.parts.map((p, i) => (
          <Fragment key={p.key}>
            {i > 0 ? ", " : null}
            <span className={p.key === "ready" ? styles.sumReady : p.key === "failed" ? styles.sumFailed : undefined}>{p.text}</span>
          </Fragment>
        ))}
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

/** How to find the link, per source: one block each (owner's request, issue #31). */
const SOURCE_HOWTO: Record<string, string> = {
  tiktok: "Il link del video, anche quello corto di «Condividi».",
};
const DEFAULT_HOWTO = "Il link della pagina della ricetta.";

/** Every link in a paste: split on spaces and line breaks, and where the browser glued two together. */
export function splitLinks(text: string): string[] {
  return text
    .split(/\s+/)
    .flatMap((w) => w.split(/(?=https?:\/\/)/i))
    .map((w) => w.trim())
    .filter(Boolean);
}

function LinkForm({ onStarted, onSeveral }: { onStarted: (b: ImportBatch) => void; onSeveral: (links: string[]) => void }) {
  const [url, setUrl] = useState("");
  const intentKey = useRef(newIdempotencyKey());
  const ids = { input: useId(), help: useId(), error: useId() };
  const link = url.trim();
  // A single-line field still takes a paste of several links: joined by spaces, or glued
  // together when the browser drops the line breaks.
  const several = /\s/.test(link) || (link.match(/https?:\/\//gi)?.length ?? 0) > 1;
  const start = useMutation({
    mutationFn: async () => {
      await ensureGuestSession();
      return api<ImportBatch>("/recipe-imports", { method: "POST", body: { urls: [link] }, idempotencyKey: intentKey.current });
    },
    onSuccess: (b) => {
      intentKey.current = newIdempotencyKey();
      setUrl("");
      onStarted(b);
    },
  });
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (link && !several && !start.isPending) start.mutate();
  };
  return (
    <form className={styles.linkForm} onSubmit={onSubmit} noValidate>
      <label htmlFor={ids.input} className={styles.cardTitle}>
        Incolla il link
      </label>
      <p id={ids.help} className={f.hint}>
        Una ricetta alla volta: la pagina della ricetta o il video.
      </p>
      <div className={styles.linkRow}>
        <input
          id={ids.input}
          type="url"
          inputMode="url"
          className={`${f.input} ${styles.linkInput}`}
          value={url}
          autoComplete="off"
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          placeholder="https://ricette.giallozafferano.it/…"
          aria-describedby={several ? `${ids.help} ${ids.error}` : ids.help}
          aria-invalid={several}
          onChange={(e) => setUrl(e.target.value)}
        />
        <Button type="submit" disabled={start.isPending || !link || several}>
          {start.isPending ? "Avvio…" : "Importa"}
        </Button>
      </div>
      {several ? (
        <div className={styles.several}>
          <p id={ids.error} className={f.error} aria-live="polite">
            Un link alla volta: lascia solo il primo, oppure incollali in «Hai tanti link?».
          </p>
          <Button
            variant="secondary"
            onClick={() => {
              onSeveral(splitLinks(link));
              setUrl("");
            }}
          >
            Spostali in «Hai tanti link?»
          </Button>
        </div>
      ) : null}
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

/** Lines of the box: one per pasted link, blank lines left out (the report has one row each). */
export function pastedLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
}

/**
 * «Hai tanti link?» (docs/algoritmi/import.md §4.1): a closed row under the single-link field
 * that opens a box for up to 20 links, one per line. Secondary on purpose: the everyday case is
 * one link. No «Salva tutte»: every draft is checked and saved one by one (§4.2).
 */
function BatchForm({ open, onOpenChange, text, onText, onStarted }: { open: boolean; onOpenChange: (open: boolean) => void; text: string; onText: (t: string) => void; onStarted: (b: ImportBatch) => void }) {
  const ids = { panel: useId(), input: useId(), help: useId(), count: useId() };
  const intentKey = useRef(newIdempotencyKey());
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const lines = pastedLines(text);
  const max = ImportLimits.urlsPerBatch;
  const tooMany = lines.length > max;
  const start = useMutation({
    mutationFn: async () => {
      await ensureGuestSession();
      return api<ImportBatch>("/recipe-imports", { method: "POST", body: { urls: lines }, idempotencyKey: intentKey.current });
    },
    onSuccess: (b) => {
      intentKey.current = newIdempotencyKey();
      onText("");
      onOpenChange(false);
      onStarted(b);
    },
  });
  useEffect(() => {
    if (open && text) fieldRef.current?.focus();
    // Only when the box opens with links moved from the single field.
  }, [open]);
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (lines.length && !tooMany && !start.isPending) start.mutate();
  };
  return (
    <section className={styles.batch} data-open={open || undefined}>
      <h2 className={styles.batchHeading}>
        <button type="button" className={styles.batchToggle} aria-expanded={open} aria-controls={ids.panel} onClick={() => onOpenChange(!open)}>
          <span>Hai tanti link?</span>
          <Icon as={ChevronDown} size={18} className={styles.batchChevron} />
        </button>
      </h2>
      {open ? (
        <form id={ids.panel} className={styles.batchBody} onSubmit={onSubmit} noValidate>
          <label htmlFor={ids.input} className={f.label}>
            Incolla i link, uno per riga
          </label>
          <p id={ids.help} className={f.hint}>
            Fino a {max}. Per ogni riga ti diciamo com'è andata; le bozze poi le controlli e le salvi una per una.
          </p>
          <textarea
            ref={fieldRef}
            id={ids.input}
            className={`${f.input} ${styles.batchInput}`}
            rows={6}
            value={text}
            autoComplete="off"
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            aria-describedby={`${ids.help} ${ids.count}`}
            aria-invalid={tooMany}
            onChange={(e) => onText(e.target.value)}
          />
          <p id={ids.count} className={tooMany ? f.error : f.hint} aria-live="polite">
            {tooMany ? `${lines.length} righe: al massimo ${max} per volta. Togline ${lines.length - max}.` : lines.length === 1 ? "1 riga" : `${lines.length} righe`}
          </p>
          <div className={f.actions}>
            <Button type="submit" variant="secondary" disabled={start.isPending || lines.length === 0 || tooMany}>
              {start.isPending ? "Avvio…" : lines.length > 1 ? `Importa tutti (${lines.length})` : "Importa"}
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
      ) : null}
    </section>
  );
}

/** Where links come from: one block per importable source, then everything else. */
function SourceList({ sources }: { sources: Array<{ key: string; name: string }> }) {
  return (
    <section aria-labelledby="sources-title">
      <h2 id="sources-title" className={styles.sectionTitle}>
        Da dove si importa
      </h2>
      <ul className={styles.sourceList}>
        {sources.map((src) => (
          <li key={src.key} className={styles.sourceRow}>
            <h3 className={styles.sourceRowName}>{src.name}</h3>
            <p className={f.hint}>{SOURCE_HOWTO[src.key] ?? DEFAULT_HOWTO}</p>
          </li>
        ))}
        <li className={styles.sourceRow}>
          <h3 className={styles.sourceRowName}>{sources.length ? "Altri siti" : "Nessun sito, per ora"}</h3>
          <p className={f.hint}>{sources.length ? "Non li leggiamo ancora: la ricetta puoi scriverla tu, qui sotto." : "Al momento nessun sito è importabile: scrivila tu, qui sotto."}</p>
        </li>
      </ul>
    </section>
  );
}

/**
 * Imports with something left to do (drafts to check, pages still being read): the only way
 * back to them once the page has lost its ?lotto=. Finished ones are not listed (issue #31).
 */
function PendingBatches({ items, current }: { items: ImportBatchSummary[]; current: string | null }) {
  const pending = items.filter((b) => b.id !== current && (b.status === "running" || b.counts.ready > 0));
  if (pending.length === 0) return null;
  return (
    <section aria-labelledby="pending-title" className={styles.pending}>
      <h2 id="pending-title" className={styles.sectionTitle}>
        Da finire
      </h2>
      <ul className={styles.pendingList}>
        {pending.map((b) => (
          <li key={b.id}>
            <Link to={`/importa?lotto=${b.id}`} className={styles.pendingLink}>
              <span className={styles.pendingTitle}>
                {b.counts.ready ? `${b.counts.ready} da controllare` : "La sto leggendo…"}
              </span>
              <span className={f.hint}>
                {b.selection ? "Selezione consigliata · " : ""}
                {dateLabel(b.createdAt)}
                {b.status === "running" && b.counts.ready ? " · ancora in corso" : ""}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The account's last imported recipes, as the same cards as the catalog. */
function RecentImports() {
  const imported = useQuery(importedRecipesQuery);
  if (!imported.data || imported.data.items.length === 0) return null;
  const { items, total } = imported.data;
  return (
    <section aria-labelledby="recent-title" className={styles.recent}>
      <div className={styles.recentHead}>
        <h2 id="recent-title" className={styles.sectionTitle}>
          Le ultime che hai importato
        </h2>
        {total > items.length ? (
          <Link to="/ricette?mie=1" className={styles.seeAll}>
            Vedi tutte
          </Link>
        ) : null}
      </div>
      <ul className={recipeStyles.grid}>
        {items.map((r) => (
          <RecipeCard key={r.id} recipe={r} />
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
  const batches = useQuery(importBatchesQuery);
  const progressRef = useRef<HTMLDivElement>(null);
  const [batchOpen, setBatchOpen] = useState(false);
  const [batchText, setBatchText] = useState("");

  const supported = (sources.data?.recipeSources ?? []).filter(
    (src) => src.status === "enabled" && src.permissions.fetchAllowed && src.allowedHosts.length > 0,
  );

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
        lead="Incolla un link: leggiamo la ricetta e te la prepariamo come bozza. La controlli, la sistemi e la salvi nel catalogo: la leggono tutti, con il link all'originale."
      />

      <div className={styles.grid}>
        <div className={styles.main}>
          <div className={styles.forms}>
            <LinkForm
              onStarted={onStarted}
              onSeveral={(links) => {
                setBatchText((prev) => [prev.trimEnd(), ...links].filter(Boolean).join("\n"));
                setBatchOpen(true);
              }}
            />
            <BatchForm open={batchOpen} onOpenChange={setBatchOpen} text={batchText} onText={setBatchText} onStarted={onStarted} />
          </div>
          <div ref={progressRef} className={styles.progressAnchor}>
            {validId ? <BatchProgress key={validId} batchId={validId} /> : null}
          </div>
          {batches.data ? <PendingBatches items={batches.data.items} current={validId} /> : null}
          <RecentImports />
        </div>

        <aside className={styles.side} aria-label="Altri modi per aggiungere ricette">
          {sources.isPending ? <Loading /> : sources.isError ? <ErrorState error={sources.error} onRetry={() => void sources.refetch()} /> : <SourceList sources={supported} />}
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
