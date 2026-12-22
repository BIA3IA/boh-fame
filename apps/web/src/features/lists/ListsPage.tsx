import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { ButtonLink } from "../../components/ui/Button.tsx";
import { ConnectionBanner } from "../../components/ui/Controls.tsx";
import { PageHeader } from "../../components/ui/Page.tsx";
import { Empty, ErrorState, Loading } from "../../components/ui/Status.tsx";
import { listsQuery } from "../../lib/queries.ts";
import { DOT } from "../../lib/text.ts";
import styles from "./lists.module.css";
import { AccountOnly, GATES } from "../account/AccountGate.tsx";
import { houseLabel, houseListsQuery, useScope } from "../houses/data.ts";
import { ScopePicker } from "../houses/ScopePicker.tsx";

const dateLabel = (iso: string) => new Date(iso).toLocaleDateString("it-IT", { day: "numeric", month: "short", timeZone: "Europe/Rome" });

function ListsPageContent() {
  const { scope, houses, setScope, ready } = useScope();
  const house = scope.kind === "house" ? scope.house : null;
  const mine = useQuery({ ...listsQuery, enabled: ready && !house });
  const ofHouse = useQuery({ ...houseListsQuery(house?.id ?? ""), enabled: house !== null });
  const lists = house ? ofHouse : mine;
  return (
    <>
      <PageHeader title="Boh, lista della spesa" lead="Quello che manca, in confezioni vere, raggruppato per reparto." />
      <ScopePicker scope={scope} houses={houses} onChange={setScope} label="Di chi sono le liste" mine="Le mie" />
      <ConnectionBanner />
      {!ready || lists.isPending ? (
        <Loading />
      ) : lists.isError ? (
        <ErrorState error={lists.error} onRetry={() => void lists.refetch()} />
      ) : lists.data.length === 0 && house ? (
        <Empty title={`${houseLabel(house.name)} non ha ancora liste`} art="list">
          <p>
            Apri una ricetta, premi «In lista» e scegli «{houseLabel(house.name)}»: chi è in casa la vede, la spunta e la cambia. Oppure apri una delle tue liste e
            premi «Porta in casa».
          </p>
          <div className={styles.emptyActions}>
            <ButtonLink to="/scegli">Trova una ricetta</ButtonLink>
          </div>
        </Empty>
      ) : lists.data.length === 0 ? (
        <Empty title="Nessuna lista per ora" art="list">
          <p>Apri una ricetta e premi «In lista»: calcoliamo cosa manca rispetto alla tua dispensa, nel negozio che hai scelto.</p>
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
                  {l.recipeTitles.join(DOT) || "Solo righe a mano"}
                  {DOT}aggiornata il {dateLabel(l.updatedAt)}
                  {l.status === "archived" ? `${DOT}archiviata` : ""}
                </p>
                <div className={styles.progressRow}>
                  <span className={styles.progress} aria-hidden="true">
                    <span style={{ transform: `scaleX(${pct / 100})` }} />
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
