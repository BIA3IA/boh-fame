import type { HistoricalOption, Meal, OptionHistory } from "@boh/contracts";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Disclosure } from "../../components/ui/Disclosure.tsx";
import { authorLabel } from "../houses/data.ts";
import { commentTime } from "./data.ts";
import { decidedLabel, optionHistoryQuery, optionUnavailable } from "./choice.ts";
import styles from "./calendar.module.css";
import own from "./options.module.css";

/**
 * «Opzioni scartate (3)» (docs/algoritmi/calendario-proposte.md §7, §12.5): closed until one
 * opens it, and only then read. A discarded option never comes back by itself: «Riproponi»
 * makes a new one.
 */
export function DiscardedOptions({ meal, today, canRepropose, busy, onRepropose }: { meal: Meal; today: string; canRepropose: boolean; busy: boolean; onRepropose: (option: HistoricalOption) => void }) {
  const [open, setOpen] = useState(false);
  const history = useQuery({ ...optionHistoryQuery(meal.id), enabled: open });
  // Missing from an API of before (an automatic rollback with the page open): nothing to show.
  if (!meal.discardedCount) return null;
  const row = (o: HistoricalOption) => (
    <li key={o.id} className={own.historyRow}>
      <span>
        {o.title}
        {o.proposedBy ? `, proposta da ${authorLabel(o.proposedBy)}` : ""}
        {o.status === "withdrawn" ? (o.withdrawnBy ? ` (${o.removed ? "tolta" : "ritirata"} da ${authorLabel(o.withdrawnBy)})` : " (ritirata)") : ""}
        {/* Missing from an API of before; null in one's own calendar, where nobody votes. */}
        {o.voters ? (o.voters.length ? `. Mi va: ${o.voters.map((v) => authorLabel(v)).join(", ")}` : ". Nessun voto") : ""}
      </span>
      {!o.selectable ? (
        <span>{optionUnavailable(o)}</span>
      ) : canRepropose ? (
        <button type="button" className={styles.linkButton} aria-label={`Riproponi: ${o.title}`} disabled={busy} onClick={() => onRepropose(o)}>
          Riproponi
        </button>
      ) : null}
    </li>
  );
  const round = (r: OptionHistory["rounds"][number]) => {
    const chosen = r.options.find((o) => o.id === r.chosenOptionId);
    const discarded = r.options.filter((o) => o.id !== r.chosenOptionId);
    if (discarded.length === 0) return null;
    return (
      <li key={r.round} className={own.historyRound}>
        <p className={own.historyHead}>
          {decidedLabel({ how: r.how, by: r.decidedBy }).replace(/\.$/, "")}, {commentTime(r.closedAt, today)}
          {chosen ? `. Scelta: ${chosen.title}${chosen.voters?.length ? ` · Mi va: ${chosen.voters.map((v) => authorLabel(v)).join(", ")}` : ""}` : ""}
        </p>
        <ul className={own.list}>{discarded.map(row)}</ul>
      </li>
    );
  };
  return (
    <Disclosure title={`Opzioni scartate (${meal.discardedCount})`} open={open} onOpenChange={setOpen} className={own.discarded}>
      {history.data ? (
        <ul className={own.list} aria-label="Opzioni scartate">
          {history.data.currentWithdrawn.length ? <li className={own.historyRound}><p className={own.historyHead}>{meal.houseId ? "Ritirate durante questo voto" : "Ritirate durante questa scelta"}</p><ul className={own.list}>{history.data.currentWithdrawn.map(row)}</ul></li> : null}
          {history.data.rounds.map(round)}
        </ul>
      ) : history.isError ? (
        <p>
          Non riusciamo a leggerle adesso.{" "}
          <button type="button" className={styles.linkButton} onClick={() => void history.refetch()}>
            Riprova
          </button>
        </p>
      ) : open ? (
        <p role="status">Un attimo…</p>
      ) : null}
    </Disclosure>
  );
}
