import type { ImportBatch, ImportItem, ImportToCheck } from "@boh/contracts";
import { ImportLimits } from "@boh/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useSearchParams } from "react-router";
import { ButtonLink } from "../../components/ui/Button.tsx";
import { PageHeader } from "../../components/ui/Page.tsx";
import { RecipeArt } from "../../components/ui/RecipeArt.tsx";
import { ErrorState } from "../../components/ui/Status.tsx";
import { ApiError } from "../../lib/api.ts";
import { aiKeyQuery, importBatchQuery, importedRecipesQuery, importsToCheckQuery, meQuery, queryKeys } from "../../lib/queries.ts";
import { DOT } from "../../lib/text.ts";
import { AccountOnly, GATES } from "../account/AccountGate.tsx";
import f from "../forms.module.css";
import { aiKeyWorks, needsAiKey } from "../settings/aiKey.tsx";
import { type DiscardedState, DiscardNotice } from "./Discard.tsx";
import { totalTimeLabel, yieldLabel } from "./format.ts";
import { ImportForm, ImportSources } from "./ImportForm.tsx";
import styles from "./import.module.css";
import { ImportReport, settledRows } from "./ImportReport.tsx";
import { type Outcome, outcomeOf, rowTitle } from "./importReport.ts";
import { keepPastedLinks, readPastedLinks } from "./pastedLinks.ts";
import { type Answered, groupHeading, type PlacedRow, ToCheck, withAnswered } from "./ToCheck.tsx";

/** The account's last imported recipes: photo, name, time and servings; the rest is on their page. */
function RecentImports() {
  const imported = useQuery(importedRecipesQuery);
  if (!imported.data || imported.data.items.length === 0) return null;
  const { items, total } = imported.data;
  return (
    <section aria-labelledby="recent-title" className={styles.section}>
      <div className={styles.headRow}>
        <h2 id="recent-title" className={styles.heading}>
          Le ultime che hai importato
        </h2>
        {total > items.length ? (
          <ButtonLink variant="secondary" to="/ricette?mie=1">
            Vedi tutte
          </ButtonLink>
        ) : null}
      </div>
      <ul className={styles.recents}>
        {items.map((r) => (
          <li key={r.id} className={styles.recentCard}>
            {r.imageUrl ? (
              <img className={styles.recentPhoto} src={r.imageUrl} alt="" loading="lazy" referrerPolicy="no-referrer" />
            ) : (
              <RecipeArt categories={r.categories} className={styles.recentPhoto} seed={r.id} />
            )}
            <h3 className={styles.recentTitle}>
              <Link to={`/ricette/${r.id}/${r.slug}`} className={styles.recentLink}>
                {r.title}
              </Link>
            </h3>
            <p className={f.hint}>
              {totalTimeLabel(r.times)}
              {DOT}
              {yieldLabel(r.yield)}
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** What is said aloud when a page has been read: nobody is looking at its row by then. */
const READ: Partial<Record<Outcome, string>> = {
  ready: "Pronta da controllare",
  yours: "È già tra le tue ricette",
  inCatalog: "Già nel catalogo",
  titleOnly: "Solo titolo",
  notImportable: "Non importabile",
  failed: "Non riuscita",
};

const isPending = (i: ImportItem) => i.status === "queued" || i.status === "running";

function ImportPageContent() {
  const [params, setParams] = useSearchParams();
  const qc = useQueryClient();
  const { state } = useLocation();
  const lotto = params.get("lotto");
  const batchId = lotto && /^[0-9a-f-]{36}$/i.test(lotto) ? lotto : null;
  const discarded = (state as DiscardedState | null)?.discarded;
  // The page is only for accounts, so who you are is already known here.
  const owner = useQuery(meQuery).data?.principalId;
  const [text, setText] = useState(() => readPastedLinks(owner));
  useEffect(() => keepPastedLinks(owner, text), [owner, text]);

  const [limit, setLimit] = useState<number>(ImportLimits.toCheckPage);
  const list = useQuery(importsToCheckQuery(limit));
  const batch = useQuery({ ...importBatchQuery(batchId ?? ""), enabled: !!batchId });
  const [answered, setAnswered] = useState<Answered>(new Map());
  // Put in the address only so that «Rimettila» is still there after a reload: its report would
  // repeat what the row above already says.
  const [quiet, setQuiet] = useState<string | null>(null);
  const [said, setSaid] = useState("");
  const [started, setStarted] = useState<string | null>(null);

  const reportHeading = useRef<HTMLHeadingElement>(null);
  const top = useRef<HTMLDivElement>(null);
  /** After the next paint: what has to take the focus may be appearing now. */
  const goTo = (scroll: boolean, ...targets: Array<() => HTMLElement | null | undefined>) =>
    requestAnimationFrame(() => {
      const to = targets.map((t) => t()).find(Boolean);
      if (scroll) to?.scrollIntoView?.({ behavior: "smooth", block: "start" });
      to?.focus({ preventScroll: true });
    });
  const field = () => top.current?.querySelector("textarea");
  const listHeading = () => groupHeading("ready") ?? groupHeading("pending") ?? groupHeading("failed");

  const rows = withAnswered(list.data?.items ?? [], answered);
  const totalOf = (group: "ready" | "pending" | "failed") => ({
    all: list.data?.[group] ?? 0,
    listed: (list.data?.items ?? []).filter((i) => (isPending(i) ? "pending" : i.status) === group).length,
  });
  const totals = { ready: totalOf("ready"), pending: totalOf("pending"), failed: totalOf("failed") };
  // TikTok rows stopped by the AI key: Settings first, then «Riprova».
  const keyRows = rows.filter((i) => i.status === "failed" && needsAiKey(i.errorCode)).length;
  const keyWorks = aiKeyWorks(useQuery({ ...aiKeyQuery, enabled: keyRows > 0 }).data);
  useEffect(() => {
    // The worker may have just found out that the key is refused: what this browser knew is old.
    if (keyRows > 0) void qc.invalidateQueries({ queryKey: queryKeys.aiKey });
  }, [keyRows, qc]);

  const b = batch.data;
  const shown = new Set(rows.map((r) => r.id));
  const settled = b ? settledRows(b, (i) => shown.has(i.id) || (!!discarded && i.draftId === discarded.id)) : [];
  const report = b && b.id !== quiet && (b.items.length > 1 || settled.length > 0) ? b : null;

  // Pages that were being read and no longer are: said aloud, since their row changes by itself.
  const reading = useRef(new Map<string, ImportToCheck>());
  useEffect(() => {
    if (!list.data) return;
    const now = new Map<string, ImportItem>([...(b?.items ?? []), ...list.data.items].map((i) => [i.id, i]));
    const still = (was: ImportToCheck) => now.has(was.id) && isPending(now.get(was.id)!);
    const before = [...reading.current.values()].filter((was) => !answered.has(was.id));
    const ended = before.filter((was) => !still(was));
    // The import on screen is asked on its own: it may say a moment later what the list already knows.
    reading.current = new Map([...before.filter(still), ...list.data.items.filter(isPending)].map((i) => [i.id, i]));
    if (!ended.length) return;
    if (!reading.current.size) {
      void qc.invalidateQueries({ queryKey: queryKeys.aiKey });
      if (batchId) void qc.invalidateQueries({ queryKey: queryKeys.importBatch(batchId) });
    }
    // Neither here nor in the import on screen: saved by somebody else meanwhile. Its own import says so.
    const gone = ended.find((was) => !now.has(was.id));
    if (gone && !batchId) setParams({ lotto: gone.batchId }, { replace: true, preventScrollReset: true, state });
    const news = ended.flatMap((was) => {
      const item = now.get(was.id);
      const what = item && READ[outcomeOf(item)];
      // An import of many links has its own line, read aloud as it changes.
      return what && !(report && report.items.length > 1 && was.batchId === report.id) ? [`${what}: ${rowTitle(item)}.`] : [];
    });
    if (news.length) setSaid(news.join(" "));
  });

  const onStarted = async (next: ImportBatch) => {
    qc.setQueryData(queryKeys.importBatch(next.id), next);
    setQuiet(null);
    // The result is scrolled into view below: the router must not reset to the top.
    setParams({ lotto: next.id }, { preventScrollReset: true });
    void qc.invalidateQueries({ queryKey: queryKeys.me });
    await qc.invalidateQueries({ queryKey: queryKeys.importsToCheck });
    setStarted(next.id);
  };
  // Once the address and the list are about the import just started: to how it is going.
  useEffect(() => {
    if (!started || started !== batchId) return;
    setStarted(null);
    const mine = rows.find((row) => row.batchId === started);
    goTo(true, () => reportHeading.current, () => mine && groupHeading(mine.group), listHeading);
  }, [started, batchId, rows]);

  const onAnswered = (id: string, row: PlacedRow | null) => {
    setAnswered((prev) => {
      const next = new Map(prev);
      if (row) next.set(id, row);
      else next.delete(id);
      return next;
    });
    if (row && outcomeOf(row) === "discarded" && !batchId) {
      setQuiet(row.batchId);
      setParams({ lotto: row.batchId }, { replace: true, preventScrollReset: true, state });
    }
  };

  const notFound = batch.error instanceof ApiError && (batch.error.status === 404 || batch.error.status === 401);
  return (
    <>
      <PageHeader title="Boh, importa ricette" lead="Incolla il link: noi leggiamo la ricetta, tu la controlli e la salvi." />

      {/* First on the page: on a phone «Annulla» must be there without scrolling. */}
      {discarded ? <DiscardNotice discarded={discarded} batchId={batchId} /> : null}

      <div ref={top} className={styles.top}>
        <div className={styles.heroField}>
          <section className={`${styles.hero} brand-surface`} aria-label="Importa da un link">
            <ImportForm text={text} onText={setText} onStarted={(next) => void onStarted(next)} />
            <ImportSources />
          </section>
        </div>
        <section className={styles.ownCard} aria-labelledby="own-title">
          <div>
            <h2 id="own-title" className={styles.heading}>
              Scrivila tu
            </h2>
            <p className={f.hint}>Per le ricette di casa, o dei siti che non leggiamo ancora.</p>
          </div>
          <ButtonLink to="/ricette/nuova" variant="secondary">
            Nuova ricetta
          </ButtonLink>
        </section>
      </div>

      <p className="visually-hidden" role="status">
        {said}
      </p>
      {report ? (
        <ImportReport
          key={report.id}
          batch={report}
          rows={settled}
          keyWorks={keyWorks}
          headingRef={reportHeading}
          onRestored={(title) => {
            setSaid(`Rimessa tra quelle da controllare: ${title}.`);
            goTo(false, listHeading);
          }}
        />
      ) : batch.isError ? (
        <div className={styles.section}>
          {notFound ? (
            <>
              <p className={f.rowTitle}>Importazione non trovata</p>
              <p className={f.hint}>Forse è di un altro account, oppure il link è sbagliato.</p>
            </>
          ) : (
            <ErrorState error={batch.error} onRetry={() => void batch.refetch()} />
          )}
        </div>
      ) : null}

      {list.isError && !list.data ? (
        <div className={styles.section}>
          <ErrorState error={list.error} onRetry={() => void list.refetch()} />
        </div>
      ) : rows.length ? (
        <ToCheck
          rows={rows}
          totals={totals}
          more={{ limit, ask: setLimit, pending: list.isPlaceholderData }}
          keyWorks={keyWorks}
          batchId={batchId}
          onAnswered={onAnswered}
          onRetried={(title) => setSaid(`Di nuovo in coda: ${title}.`)}
          onDismissed={(title) => {
            setSaid(`Tolta: ${title}.`);
            goTo(false, () => groupHeading("failed"), listHeading, field);
          }}
        />
      ) : null}
      <RecentImports />

      <p className={styles.fineprint}>
        Importiamo solo dai siti verificati nella pagina <Link to="/fonti">Fonti</Link>. Le foto restano sul sito originale: le mostriamo con un link, senza copiarle. Le ricette
        che salvi le leggono tutti, con il link all'originale.
      </p>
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
