import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { ButtonLink } from "../../components/ui/Button.tsx";
import { ConnectionBanner } from "../../components/ui/Controls.tsx";
import { PageHeader } from "../../components/ui/Page.tsx";
import { Empty, ErrorState, Loading } from "../../components/ui/Status.tsx";
import { listsQuery } from "../../lib/queries.ts";
import styles from "./lists.module.css";
import { AccountOnly, GATES } from "../account/AccountGate.tsx";

const dateLabel = (iso: string) => new Date(iso).toLocaleDateString("it-IT", { day: "numeric", month: "short", timeZone: "Europe/Rome" });

function ListsPageContent() {
  const lists = useQuery(listsQuery);
  return (
    <>
      <PageHeader title="Boh, lista della spesa" lead="Quello che manca, in confezioni vere, raggruppato per reparto." />
      <ConnectionBanner />
      {lists.isPending ? (
        <Loading />
      ) : lists.isError ? (
        <ErrorState error={lists.error} onRetry={() => void lists.refetch()} />
      ) : lists.data.length === 0 ? (
        <Empty title="Nessuna lista per ora" art="list">
          <p>Apri una ricetta e premi «Crea la lista»: calcoliamo cosa manca rispetto alla tua dispensa, nel negozio che hai scelto.</p>
          <div className={styles.emptyActions}>
            <ButtonLink to="/scegli">Trova una ricetta</ButtonLink>
            <ButtonLink to="/ricette" variant="secondary">
              Sfoglia il catalogo
            </ButtonLink>
          </div>
        </Empty>
      ) : (
        <ul className={styles.summaries}>
          {lists.data.map((l) => {
            const done = l.itemCount > 0 && l.checkedCount === l.itemCount;
            const pct = l.itemCount ? Math.round((l.checkedCount / l.itemCount) * 100) : 0;
            return (
              <li key={l.id} className={styles.summary}>
                <Link to={`/liste/${l.id}`} className={styles.summaryLink}>
                  {l.name}
                </Link>
                <p className={styles.summaryMeta}>
                  {l.recipeTitles.join(" · ") || "Solo righe a mano"} · aggiornata il {dateLabel(l.updatedAt)}
                </p>
                <div className={styles.progressRow}>
                  <span className={styles.progress} aria-hidden="true">
                    <span style={{ width: `${pct}%` }} />
                  </span>
                  <span className={styles.progressText}>
                    {done ? "Tutto preso" : `${l.checkedCount} di ${l.itemCount} presi`}
                  </span>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

/** Needs an account (docs/decisions.md, «Cosa serve l'account»); guests see the sign-in panel. */
export function ListsPage() {
  return (
    <AccountOnly title="Boh, lista della spesa" gate={GATES.lists}>
      <ListsPageContent />
    </AccountOnly>
  );
}
