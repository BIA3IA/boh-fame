import type { HistoricalOption, Meal, MealWheelDraw, OptionHistory } from "@boh/contracts";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "../../components/ui/Button.tsx";
import { Disclosure } from "../../components/ui/Disclosure.tsx";
import { authorLabel } from "../houses/data.ts";
import { commentTime } from "./data.ts";
import { decidedLabel, drawLine, optionHistoryQuery, optionUnavailable } from "./choice.ts";
import own from "./options.module.css";

/**
 * «Opzioni scartate (3)» (docs/algoritmi/calendario-proposte.md §7, §12.5): closed until one
 * opens it, and only then read. A discarded option never comes back by itself: «Riproponi»
 * makes a new one. After them the spins of the wheel, also when nothing was discarded: a result
 * undone doesn't disappear (§7.1).
 */
export function DiscardedOptions({ meal, today, canRepropose, busy, onRepropose }: { meal: Meal; today: string; canRepropose: boolean; busy: boolean; onRepropose: (option: HistoricalOption) => void }) {
  const [open, setOpen] = useState(false);
  const history = useQuery({ ...optionHistoryQuery(meal.id), enabled: open });
  // Missing from an API of before (an automatic rollback with the page open): nothing to show.
  if (!meal.discardedCount && !meal.wheel) return null;
  const spins = (draws: MealWheelDraw[] | undefined) =>
    draws?.length ? (
      <div className={own.historySpins}>
        <p className={own.historyHead}>I giri della ruota</p>
        <ul className={own.list}>
          {draws.map((d) => (
            <li key={d.id} className={own.historySpin}>
              {drawLine(d)}: {d.entries[d.winnerIndex]?.title}
              {d.undone ? " (annullato)" : ""}
            </li>
          ))}
        </ul>
      </div>
    ) : null;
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
        <Button variant="secondary" className={own.repropose} aria-label={`Riproponi: ${o.title}`} disabled={busy} onClick={() => onRepropose(o)}>
          Riproponi
        </Button>
      ) : null}
    </li>
  );
  const round = (r: OptionHistory["rounds"][number]) => {
    const chosen = r.options.find((o) => o.id === r.chosenOptionId);
    const discarded = r.options.filter((o) => o.id !== r.chosenOptionId);
    if (discarded.length === 0 && !r.draws?.length) return null;
    return (
      <li key={r.round} className={own.historyRound}>
        <p className={own.historyHead}>
          {decidedLabel({ how: r.how, by: r.decidedBy }).replace(/\.$/, "")}, {commentTime(r.closedAt, today)}
          {chosen ? `. Scelta: ${chosen.title}${chosen.voters?.length ? ` · Mi va: ${chosen.voters.map((v) => authorLabel(v)).join(", ")}` : ""}` : ""}
        </p>
        {discarded.length ? <ul className={own.list}>{discarded.map(row)}</ul> : null}
        {spins(r.draws)}
      </li>
    );
  };
  return (
    <Disclosure title={meal.discardedCount ? `Opzioni scartate (${meal.discardedCount})` : "Opzioni scartate"} open={open} onOpenChange={setOpen} className={own.discarded}>
      {history.data ? (
        <ul className={own.list} aria-label="Opzioni scartate">
          {history.data.currentWithdrawn.length || history.data.currentDraws?.length ? (
            <li className={own.historyRound}>
              {history.data.currentWithdrawn.length ? (
                <>
                  <p className={own.historyHead}>{meal.houseId ? "Ritirate durante questo voto" : "Ritirate durante questa scelta"}</p>
                  <ul className={own.list}>{history.data.currentWithdrawn.map(row)}</ul>
                </>
              ) : null}
              {spins(history.data.currentDraws)}
            </li>
          ) : null}
          {history.data.rounds.map(round)}
        </ul>
      ) : history.isError ? (
        <div className={own.historyRow}>
          <span>Non riusciamo a leggerle adesso.</span>
          <Button variant="secondary" onClick={() => void history.refetch()}>
            Riprova
          </Button>
        </div>
      ) : open ? (
        <p role="status">Un attimo…</p>
      ) : null}
    </Disclosure>
  );
}
