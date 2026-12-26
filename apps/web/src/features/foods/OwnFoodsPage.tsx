import type { IngredientRef, OwnDuplicateDecision, OwnFood, OwnFoods, OwnMergeItem } from "@boh/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useId, useRef, useState } from "react";
import { NewFoodWindow } from "../../components/ingredients/NewFoodWindow.tsx";
import { Button } from "../../components/ui/Button.tsx";
import { Disclosure } from "../../components/ui/Disclosure.tsx";
import { More, useFirstNewRow } from "../../components/ui/More.tsx";
import { PageHeader } from "../../components/ui/Page.tsx";
import { Empty, ErrorState, Loading } from "../../components/ui/Status.tsx";
import { api } from "../../lib/api.ts";
import { ownFoodsQuery, ownMergesQuery, queryKeys } from "../../lib/queries.ts";
import { AccountOnly, GATES } from "../account/AccountGate.tsx";
import f from "../forms.module.css";
import { Outcome, type RowOutcome } from "../operator/Outcome.tsx";
import { RowError } from "../operator/RowError.tsx";
import { matchingFoods, quoted } from "./copy.ts";
import { FoodName } from "./FoodName.tsx";
import styles from "./foods.module.css";
import { MergeWindow, UndoWindow } from "./MergeWindow.tsx";
import { type Merge, undoAtOnce } from "./undo.ts";

const TITLE = "Boh, i tuoi alimenti";
const LEAD = "Quelli che hai aggiunto tu. Se due sono la stessa cosa, qui ne fai uno solo.";
/** Rows of a list on opening, and how many «Mostra altri» adds. */
const FEW = 5;

const day = new Intl.DateTimeFormat("it-IT", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Rome" });

type Place = "added" | "pairs" | "manual" | "merges" | "distinct";
/** What was just done, and what «Annulla» would undo. */
type Done = { did: "added"; food: IngredientRef } | { did: "merged"; merge: Merge } | { did: "undone"; merge: Merge } | { did: "distinct" | "restored"; a: IngredientRef; b: IngredientRef };
type OnDone = (done: Done) => void;

const doneText = (done: Done) => {
  if (done.did === "added") return `${quoted(done.food)} aggiunto: ora lo trovi in dispensa e nelle tue ricette.`;
  if (done.did === "merged") return `${quoted(done.merge.source)} ora è ${quoted(done.merge.target)}.`;
  if (done.did === "undone") return `${quoted(done.merge.source)} e ${quoted(done.merge.target)} sono di nuovo due alimenti.`;
  const names = `${quoted(done.a)} e ${quoted(done.b)}`;
  return done.did === "distinct" ? `${names} restano due alimenti: non te li proponiamo più.` : `${names} possono tornare tra i doppioni.`;
};

/** One's own private foods and the ones that are twice (docs/algoritmi/alimenti.md §3.6). */
export function OwnFoodsPage() {
  return (
    <AccountOnly title={TITLE} lead={LEAD} gate={GATES.foods}>
      <PageHeader title={TITLE} lead={LEAD} />
      <Content />
    </AccountOnly>
  );
}

function Content() {
  const own = useQuery(ownFoodsQuery);
  if (own.isPending) return <Loading />;
  // Only with nothing to show: a refresh that fails right after a merge must not take «Annulla» away.
  if (!own.data) return <ErrorState error={own.error} onRetry={() => void own.refetch()} />;
  return <Foods data={own.data} />;
}

function Foods({ data: { foods, pairs, distinct } }: { data: OwnFoods }) {
  const qc = useQueryClient();
  const titleId = useId();
  const title = useRef<HTMLHeadingElement>(null);
  const merges = useQuery(ownMergesQuery);
  const [outcome, setOutcome] = useState<(RowOutcome & { place: Place }) | null>(null);
  const [adding, setAdding] = useState(false);
  const [undoing, setUndoing] = useState<{ merge: Merge; at: Place; index: number } | null>(null);

  /** The outcome goes where the action was, not at the top of the page. */
  const doneAt =
    (place: Place, index = 0): OnDone =>
    (done) => {
      setUndoing(null);
      const again = doneAt(place, index);
      setOutcome((o) => ({
        id: (o?.id ?? 0) + 1,
        place,
        index,
        text: doneText(done),
        action:
          done.did === "merged" ? (
            <UndoNow merge={done.merge} onDone={again} onAsk={() => setUndoing({ merge: done.merge, at: place, index })} />
          ) : done.did === "distinct" ? (
            <Decide a={done.a} b={done.b} decision="restore" label="Annulla" onDone={again} />
          ) : undefined,
      }));
      // After a merge or its undo every page may name another food: nothing in the cache is kept.
      void qc.invalidateQueries(done.did === "merged" || done.did === "undone" ? undefined : { queryKey: queryKeys.ownFoods });
    };
  const outcomeAt = (place: Place) => (outcome?.place === place ? outcome : null);
  const list = (place: Place) => ({
    outcome: outcomeAt(place),
    /** The focus stays where one was reading: a button nearby, and the title only when there is none. */
    onClose: (near: HTMLElement | null) => {
      (near ?? title.current)?.focus();
      setOutcome(null);
    },
  });

  const byId = new Map(foods.map((food) => [food.id, food]));
  const couples = pairs.items.flatMap(({ sourceId, targetId }) => {
    const [first, second] = [byId.get(targetId), byId.get(sourceId)];
    return first && second ? [{ first, second }] : [];
  });
  const made = merges.data?.items ?? [];
  const none = couples.length === 0 && !outcomeAt("pairs");
  const add = <Button onClick={() => setAdding(true)}>Aggiungi un alimento</Button>;
  return (
    <>
      {outcomeAt("added") ? (
        <div className={styles.added}>
          <Outcome key={outcome!.id} text={outcome!.text} onClose={list("added").onClose} />
        </div>
      ) : null}
      {foods.length > 0 ? <div className={styles.add}>{add}</div> : null}
      <section className={styles.section} aria-labelledby={titleId}>
        <h2 ref={title} tabIndex={-1} id={titleId} className={none ? "visually-hidden" : styles.title}>
          {couples.length > 0 || none ? "Forse sono doppi" : "Nessun altro doppione"}
        </h2>
        {none ? (
          <NoPairs foods={foods} add={add} />
        ) : (
          <Rows items={couples} what="doppioni" {...list("pairs")}>
            {(pair, i) => <PairRow key={`${pair.first.id}:${pair.second.id}`} {...pair} onDone={doneAt("pairs", i)} />}
          </Rows>
        )}
      </section>

      <div className={styles.folded}>
        {foods.length > 0 ? (
          <Disclosure title="Tutti i tuoi alimenti" hint={foods.length === 1 ? "Ne hai uno" : `Ne hai ${foods.length}`}>
            <Rows items={foods} what="alimenti" outcome={null} onClose={() => {}}>
              {(food) => (
                <li key={food.id} tabIndex={-1} className={styles.row}>
                  <FoodName food={food} />
                </li>
              )}
            </Rows>
          </Disclosure>
        ) : null}
        {foods.length > 1 || outcomeAt("manual") ? (
          <Disclosure title="Scegli tu due alimenti" hint="Se sono la stessa cosa ma hanno nomi diversi">
            {outcomeAt("manual") ? <Outcome key={outcome!.id} text={outcome!.text} action={outcome!.action} onClose={list("manual").onClose} /> : null}
            <Manual foods={foods} onDone={doneAt("manual")} />
          </Disclosure>
        ) : null}
        {merges.isError ? <ErrorState error={merges.error} onRetry={() => void merges.refetch()} /> : null}
        {made.length > 0 || outcomeAt("merges") ? (
          <Disclosure title="Unioni fatte" hint="Le puoi annullare">
            <Rows items={made} what="unioni" {...list("merges")}>
              {(item, i) => <MergeRow key={item.id} item={item} onUndo={() => setUndoing({ merge: item, at: "merges", index: i })} />}
            </Rows>
          </Disclosure>
        ) : null}
        {distinct.length > 0 || outcomeAt("distinct") ? (
          <Disclosure title="Segnati come diversi" hint="Non te li proponiamo più">
            <Rows items={distinct} what="alimenti diversi" {...list("distinct")}>
              {({ a, b }, i) => (
                <li key={`${a.id}:${b.id}`} tabIndex={-1} className={styles.row}>
                  <p className={styles.name}>
                    {quoted(a)} e {quoted(b)}
                  </p>
                  <Decide a={a} b={b} decision="restore" label="Riproponi" onDone={doneAt("distinct", i)} />
                </li>
              )}
            </Rows>
          </Disclosure>
        ) : null}
      </div>
      {adding ? (
        <NewFoodWindow
          onAdded={(food) => {
            setAdding(false);
            doneAt("added")({ did: "added", food });
          }}
          onClose={() => setAdding(false)}
        />
      ) : null}
      {undoing ? (
        <UndoWindow merge={undoing.merge} onDone={() => doneAt(undoing.at, undoing.index)({ did: "undone", merge: undoing.merge })} onClose={() => setUndoing(null)} />
      ) : null}
    </>
  );
}

function NoPairs({ foods, add }: { foods: readonly OwnFood[]; add: ReactNode }) {
  if (foods.length === 0) {
    return (
      <Empty art="pantry" title="Non hai aggiunto alimenti">
        <p>Se un alimento non lo conosciamo, aggiungilo tu: poi lo usi in dispensa e nelle tue ricette.</p>
        {add}
      </Empty>
    );
  }
  return (
    <Empty art="search" title="Nessun doppione">
      <p>
        {foods.length === 1
          ? `Hai aggiunto solo ${quoted(foods[0]!)}.`
          : `Hai aggiunto ${foods.length} alimenti e i nomi non si somigliano. Se due sono la stessa cosa, sceglili qui sotto.`}
      </p>
    </Empty>
  );
}

/** The first rows of a list, «Mostra altri», and the outcome in the place of the row it is about. */
function Rows<T>({ items, what, outcome, onClose, children }: {
  items: readonly T[];
  what: string;
  outcome: RowOutcome | null;
  onClose: (near: HTMLElement | null) => void;
  children: (item: T, index: number) => ReactNode;
}) {
  const [limit, setLimit] = useState(FEW);
  const shown = items.slice(0, limit);
  const { ref, mark } = useFirstNewRow<HTMLUListElement>(shown.length, what);
  const rows = shown.map(children);
  if (outcome) {
    rows.splice(
      Math.min(outcome.index, rows.length),
      0,
      <li key={`outcome:${outcome.id}`} className={styles.outcome}>
        <Outcome text={outcome.text} action={outcome.action} onClose={onClose} />
      </li>,
    );
  }
  return (
    <>
      <ul ref={ref} className={styles.rows}>
        {rows}
      </ul>
      <More
        shown={shown.length}
        total={items.length}
        what={what}
        onMore={() => {
          mark();
          setLimit((l) => l + FEW);
        }}
      />
    </>
  );
}

function PairRow({ first, second, onDone }: { first: OwnFood; second: OwnFood; onDone: OnDone }) {
  const [open, setOpen] = useState(false);
  const names = `${quoted(first)} e ${quoted(second)}`;
  return (
    <li tabIndex={-1} className={styles.row}>
      <div className={styles.pair}>
        <FoodName food={first} />
        <FoodName food={second} />
      </div>
      <div className={styles.buttons}>
        <Button variant="secondary" onClick={() => setOpen(true)} aria-label={`Unisci ${names}`}>
          Unisci
        </Button>
        <Decide a={first} b={second} decision="distinct" label="Sono diversi" onDone={onDone} />
      </div>
      {open ? (
        <MergeWindow
          first={first}
          second={second}
          onDone={(merge) => {
            setOpen(false);
            onDone({ did: "merged", merge });
          }}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </li>
  );
}

/** «Sono diversi», or taking it back. */
function Decide({ a, b, decision, label, onDone }: { a: IngredientRef; b: IngredientRef; decision: OwnDuplicateDecision["decision"]; label: string; onDone: OnDone }) {
  const qc = useQueryClient();
  const save = useMutation({
    mutationFn: () => api("/ingredients/own/duplicates", { method: "PUT", body: { aId: a.id, bId: b.id, decision } satisfies OwnDuplicateDecision }),
    onSuccess: () => onDone({ did: decision === "distinct" ? "distinct" : "restored", a, b }),
    // Most likely one of the two is gone meanwhile.
    onError: () => void qc.invalidateQueries({ queryKey: queryKeys.ownFoods }),
  });
  return (
    <>
      <Button
        variant={decision === "distinct" ? "quiet" : "secondary"}
        aria-disabled={save.isPending || undefined}
        onClick={() => (save.isPending ? undefined : save.mutate())}
        aria-label={`${label}: ${quoted(a)} e ${quoted(b)}`}
      >
        {save.isPending ? "Salvo…" : label}
      </Button>
      <RowError error={save.error} onReload={save.reset} />
    </>
  );
}

/** «Annulla» beside what was just done. Whatever stops it is told by the window. */
function UndoNow({ merge, onDone, onAsk }: { merge: Merge; onDone: OnDone; onAsk: () => void }) {
  const undo = useMutation({
    mutationFn: () => undoAtOnce(merge.id),
    onSuccess: (done) => (done ? onDone({ did: "undone", merge }) : onAsk()),
    onError: onAsk,
  });
  return (
    <Button variant="secondary" aria-disabled={undo.isPending || undefined} onClick={() => (undo.isPending ? undefined : undo.mutate())}>
      {undo.isPending ? "Annullo…" : "Annulla"}
    </Button>
  );
}

function MergeRow({ item, onUndo }: { item: OwnMergeItem; onUndo: () => void }) {
  const blocked = {
    merged_again: `Per annullarla, annulla prima l'unione di ${quoted(item.target)}.`,
    now_public: `Non si annulla più: ${quoted(item.target)} è nel catalogo di tutti.`,
  };
  return (
    <li tabIndex={-1} className={styles.row}>
      <div className={styles.foodText}>
        <p className={styles.name}>
          {quoted(item.source)} è diventato {quoted(item.target)}
        </p>
        <p className={styles.meta}>
          {day.format(new Date(item.mergedAt))}
          {item.blocked ? `. ${blocked[item.blocked]}` : null}
        </p>
      </div>
      {item.blocked ? null : (
        <Button variant="secondary" onClick={onUndo} aria-label={`Annulla l'unione di ${quoted(item.source)} e ${quoted(item.target)}`}>
          Annulla l&apos;unione
        </Button>
      )}
    </li>
  );
}

/** Two foods whose names say nothing: a few rows to tick, and a search for the others. */
function Manual({ foods, onDone }: { foods: readonly OwnFood[]; onDone: OnDone }) {
  const id = useId();
  const [typed, setTyped] = useState("");
  const [chosenIds, setChosenIds] = useState<readonly string[]>([]);
  const [limit, setLimit] = useState(FEW);
  const [open, setOpen] = useState(false);
  // In the order they were ticked: the first is the one proposed to stay.
  const chosen = chosenIds.flatMap((c) => foods.filter((food) => food.id === c));
  const full = chosen.length === 2;
  const matches = matchingFoods(foods, typed);
  const shown = matches.slice(0, limit);
  const { ref, mark } = useFirstNewRow<HTMLUListElement>(shown.length, typed);
  const toggle = (food: OwnFood) => setChosenIds(chosen.includes(food) ? chosen.filter((c) => c !== food).map((c) => c.id) : [...chosen.map((c) => c.id), food.id]);
  return (
    <div className={styles.manual}>
      {foods.length > FEW ? (
        <div className={`${f.field} ${styles.search}`}>
          <label htmlFor={id} className={f.label}>
            Cerca tra i tuoi alimenti
          </label>
          <input
            id={id}
            type="search"
            className={f.input}
            value={typed}
            autoComplete="off"
            onChange={(e) => {
              setTyped(e.target.value);
              setLimit(FEW);
            }}
          />
        </div>
      ) : null}
      {matches.length === 0 ? (
        <p className={f.hint} role="status">
          Nessuno dei tuoi alimenti si chiama così.
        </p>
      ) : (
        <div>
          <ul ref={ref} className={styles.rows} aria-label="I tuoi alimenti">
            {shown.map((food) => (
              <li key={food.id} tabIndex={-1} className={styles.tick}>
                <label className={styles.option}>
                  <input type="checkbox" checked={chosen.includes(food)} disabled={full && !chosen.includes(food)} onChange={() => toggle(food)} />
                  <FoodName food={food} />
                </label>
              </li>
            ))}
          </ul>
          <More
            shown={shown.length}
            total={matches.length}
            what="alimenti"
            onMore={() => {
              mark();
              setLimit((l) => l + FEW);
            }}
          />
        </div>
      )}
      <div className={styles.chosen}>
        <p className={f.hint} role="status">
          {chosen.length === 0 ? "Scegline due." : full ? `${quoted(chosen[0]!)} e ${quoted(chosen[1]!)}` : `${quoted(chosen[0]!)}, e poi un altro.`}
        </p>
        <div className={styles.buttons}>
          <Button variant="secondary" disabled={!full} onClick={() => setOpen(true)}>
            Unisci questi due
          </Button>
        </div>
      </div>
      {open && full ? (
        <MergeWindow
          first={chosen[0]!}
          second={chosen[1]!}
          onDone={(merge) => {
            setOpen(false);
            setChosenIds([]);
            onDone({ did: "merged", merge });
          }}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </div>
  );
}
