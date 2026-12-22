import type { PantryDetail, PantryLot, PantrySummary } from "@boh/contracts";
import { classifyExpiry, zonedDate } from "@boh/domain";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useId, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { Button, ButtonLink } from "../../components/ui/Button.tsx";
import { Disclosure } from "../../components/ui/Disclosure.tsx";
import { Badge, PageHeader } from "../../components/ui/Page.tsx";
import { Empty, ErrorState, Loading } from "../../components/ui/Status.tsx";
import { api, ApiError } from "../../lib/api.ts";
import { usePreference } from "../../lib/preferences.ts";
import { pantryDetailQuery, queryKeys } from "../../lib/queries.ts";
import { cap } from "../../lib/text.ts";
import { AccountOnly, GATES } from "../account/AccountGate.tsx";
import f from "../forms.module.css";
import { houseKeys, housePoll, PANTRY_POLL_MS } from "../houses/data.ts";
import { CopyToMine, MoveToHouse } from "../houses/MoveCopy.tsx";
import { AddFood, Basics } from "./AddFood.tsx";
import { type Drafts, DraftsContext } from "./drafts.ts";
import { type Gone, goneSaid, GoneRow } from "./LotActions.tsx";
import { LotRow } from "./LotRow.tsx";
import styles from "./pantry.module.css";
import { RestockFold, StaplesFold, usePantryOutlook } from "./Staples.tsx";
import { useRowFocus } from "./useRowFocus.ts";

function PantrySettings({ pantry }: { pantry: PantryDetail }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const nameId = useId();
  // What you're typing; null shows the pantry's name, so a refresh never overwrites your typing.
  const [draft, setDraft] = useState<string | null>(null);
  const name = draft ?? pantry.name;
  const [activePantry, setActivePantry] = usePreference("pantryId");
  const rename = useMutation({
    mutationFn: (vars: { name: string; expectedVersion: number }) => api<PantrySummary>(`/pantries/${pantry.id}`, { method: "PATCH", body: vars }),
    onSuccess: () => {
      setDraft(null);
      void qc.invalidateQueries({ queryKey: queryKeys.pantry(pantry.id) });
      void qc.invalidateQueries({ queryKey: queryKeys.pantries });
      if (pantry.owner.kind === "house") void qc.invalidateQueries({ queryKey: houseKeys.pantries(pantry.owner.houseId) });
    },
  });
  const remove = useMutation({
    mutationFn: () => api<void>(`/pantries/${pantry.id}`, { method: "DELETE" }),
    onSuccess: async () => {
      if (activePantry === pantry.id) setActivePantry(null);
      qc.removeQueries({ queryKey: queryKeys.pantry(pantry.id) });
      await qc.invalidateQueries({ queryKey: queryKeys.pantries });
      if (pantry.owner.kind === "house") void qc.invalidateQueries({ queryKey: houseKeys.pantries(pantry.owner.houseId) });
      void navigate("/dispense");
    },
  });
  const conflict = rename.error instanceof ApiError && rename.error.code === "VERSION_CONFLICT";
  return (
    <Disclosure title="Nome e altre azioni">
      <form
        className={`${f.form} ${styles.renameForm}`}
        onSubmit={(e) => {
          e.preventDefault();
          if (!rename.isPending && name.trim() && name.trim() !== pantry.name) rename.mutate({ name: name.trim(), expectedVersion: pantry.version });
        }}
      >
        <div className={f.field}>
          <label htmlFor={nameId} className={f.label}>
            Nome
          </label>
          <input id={nameId} className={f.input} value={name} maxLength={80} onChange={(e) => setDraft(e.target.value)} />
        </div>
        {/* aria-disabled, not disabled: the button keeps focus while the new name is saved. */}
        <Button type="submit" variant="secondary" aria-disabled={rename.isPending || undefined}>
          Rinomina
        </Button>
      </form>
      {conflict ? (
        <div role="alert">
          <p className={f.error}>La dispensa è stata modificata da un'altra scheda. Ricarica i dati e riprova.</p>
          <Button variant="secondary" onClick={() => void qc.invalidateQueries({ queryKey: queryKeys.pantry(pantry.id) }).then(() => rename.reset())}>
            Ricarica
          </Button>
        </div>
      ) : rename.isError ? (
        <ErrorState error={rename.error} />
      ) : null}
      {pantry.owner.kind === "house" ? (
        <CopyToMine kind="pantry" id={pantry.id} name={pantry.name} />
      ) : (
        <MoveToHouse kind="pantry" id={pantry.id} name={pantry.name} />
      )}
      <div className={styles.deleteBox}>
        {pantry.canDelete ? (
          <Button
            variant="danger"
            disabled={remove.isPending}
            onClick={() => {
              const whose = pantry.owner.kind === "house" ? ` per tutta ${pantry.owner.houseName}` : "";
              if (window.confirm(`Eliminare la dispensa “${pantry.name}”${whose}? Non si può annullare.`)) remove.mutate();
            }}
          >
            Elimina dispensa
          </Button>
        ) : (
          <p className={f.hint}>Una dispensa di casa la elimina chi gestisce la casa o chi l'ha creata.</p>
        )}
        {remove.isError ? <ErrorState error={remove.error} /> : null}
      </div>
    </Disclosure>
  );
}

/** The list a food is in: to use soon, the rest of what is there, finished. */
type Group = "soon" | "rest" | "done";

function groupOf(lot: PantryLot, today: string): Group {
  if (lot.quantityState === "absent") return "done";
  const { status } = classifyExpiry(lot.expiresOn, today);
  return status === "expired" || status === "expiring" ? "soon" : "rest";
}

/** Where a food is on the page, to say there what happened to it even when its row is gone. */
interface Place {
  lot: PantryLot;
  group: Group;
  /** The foods after it in the list, nearest first. */
  before: string[];
}

/** What went wrong with a food; `lost`: it changed or went away under your fingers. */
interface Problem extends Place {
  text: string;
  lost: boolean;
  n: number;
}

interface Row extends Pick<Place, "lot" | "group"> {
  gone: Gone | null;
  /** No food any more: only what happened to it. */
  lost?: string;
}

function PantryDetailPageContent({ pantryId }: { pantryId: string }) {
  // A house pantry follows the others every 15 s while the tab is visible (§10.2).
  const pantry = useQuery({ ...pantryDetailQuery(pantryId), refetchInterval: housePoll(PANTRY_POLL_MS), refetchIntervalInBackground: false });
  // «Da ricomprare» follows the pantry: any change of its version reloads it (frigo.md §5.5).
  const outlook = usePantryOutlook(pantryId, pantry.dataUpdatedAt);
  const [activePantry, setActivePantry] = usePreference("pantryId");
  // One row open at a time. It stays in the list it was opened in, whatever a refresh brings, or
  // the form would start again elsewhere and lose what you typed.
  const [openRow, setOpenRow] = useState<Place | null>(null);
  // What you typed in the rows and did not save, open or closed.
  const [drafts] = useState<Drafts>(() => new Map());
  // The last food that left, which its row can bring back.
  const [gone, setGone] = useState<Gone | null>(null);
  // What the last action did, once in words: aloud, and with `row` also under its food.
  const [said, setSaid] = useState<{ id: string; text: string; row: boolean; n: number } | null>(null);
  const say = (id: string, text: string, row: boolean) => setSaid((cur) => ({ id, text, row, n: (cur?.n ?? 0) + 1 }));
  // The last thing that failed: aloud, and where its food is or was, until the next action.
  const [problem, setProblem] = useState<Problem | null>(null);
  const tell = (place: Place, text: string, lost: boolean) => setProblem((cur) => ({ ...place, text, lost, n: (cur?.n ?? 0) + 1 }));
  const prefer = useRowFocus(openRow?.lot.id ?? null);
  // A pantry opened empty starts from the basics, and keeps them there for the whole visit.
  const [startedEmpty, setStartedEmpty] = useState<boolean | null>(null);
  if (startedEmpty === null && pantry.data) setStartedEmpty(pantry.data.lots.length === 0);

  if (pantry.isPending) return <Loading />;
  // A 404 wins even over data on screen: left the house while the pantry was open (§6.2).
  if (pantry.isError && (!pantry.data || (pantry.error instanceof ApiError && pantry.error.status === 404))) {
    if (pantry.error instanceof ApiError && (pantry.error.status === 404 || pantry.error.status === 401)) {
      return (
        <>
          <PageHeader title="Dispensa non trovata" lead="Non esiste, è stata eliminata, oppure è di un'altra persona o di una casa in cui non sei." />
          <ButtonLink to="/dispense">Le tue dispense</ButtonLink>
        </>
      );
    }
    return <ErrorState error={pantry.error} onRetry={() => void pantry.refetch()} />;
  }
  const p = pantry.data;
  const today = zonedDate(new Date());
  const staples = new Set(outlook.data?.staples.map((x) => x.ingredient.id));
  const finished = p.lots.filter((l) => l.quantityState === "absent").length;

  const lotOf = (id: string) => p.lots.find((l) => l.id === id);

  // Someone changed the food that just left: it can't go back to how it was, and «Annulla» goes away.
  const left = gone && lotOf(gone.before.id);
  if (gone && (!left || left.version > gone.version)) {
    const { id, ingredient } = gone.before;
    setGone(null);
    if (problem?.lot.id === id && !problem.lost) setProblem(null);
    if (gone.undoable && !(problem?.lot.id === id && problem.lost)) say(id, `${cap(ingredient.name)}: qualcosa è cambiato, non si può più annullare.`, false);
    else if (said?.id === id) setSaid(null);
  }
  // Someone took away the food you had open.
  if (openRow && !lotOf(openRow.lot.id)) {
    setOpenRow(null);
    if (!(problem?.lot.id === openRow.lot.id && problem.lost)) tell(openRow, `${cap(openRow.lot.ingredient.name)}: non c'è più, qualcun altro l'ha tolto dalla dispensa.`, true);
  }

  // The food that just left keeps its place, with «Annulla», until someone changes it again.
  const isGone = (l: PantryLot) => gone?.before.id === l.id && l.quantityState === "absent" && l.version === gone.version;
  const main = p.lots.map((l): Row => (isGone(l) ? { lot: gone!.before, group: groupOf(gone!.before, today), gone } : { lot: l, group: openRow?.lot.id === l.id ? openRow.group : groupOf(l, today), gone: null }));
  const finishedRows = p.lots.filter((l) => (openRow?.lot.id === l.id && !isGone(l) ? openRow.group : groupOf(l, today)) === "done").map((lot): Row => ({ lot, group: "done", gone: null }));
  // A food that went away while you were on it leaves what happened in its place, in the same list.
  const withLost = (list: Row[], group: Group): Row[] => {
    if (!problem?.lost || problem.group !== group || (group === "done" ? finishedRows : main.filter((r) => r.group !== "done")).some((r) => r.lot.id === problem.lot.id)) return list;
    const next = problem.before.find((id) => list.some((r) => r.lot.id === id));
    const at = next ? list.findIndex((r) => r.lot.id === next) : list.length;
    return list.toSpliced(at, 0, { lot: problem.lot, group, gone: null, lost: problem.text });
  };
  const soon = withLost(
    main.filter((r) => r.group === "soon").sort((a, b) => (a.lot.expiresOn ?? "").localeCompare(b.lot.expiresOn ?? "")),
    "soon",
  );
  const rest = withLost(
    main.filter((r) => r.group === "rest"),
    "rest",
  );
  const done = withLost(finishedRows, "done");
  const count = (list: Row[]) => list.filter((r) => !r.gone && !r.lost).length;

  const rowsOf = (list: Row[]) => (
    <ul className={styles.lots}>
      {list.map((r, i) => {
        const { lot, group } = r;
        if (r.lost) {
          return (
            <li key={`lost:${lot.id}`} className={styles.lot} data-lot={lot.id}>
              <p className={f.error}>{r.lost}</p>
            </li>
          );
        }
        const place: Place = { lot, group, before: list.slice(i + 1).map((x) => x.lot.id) };
        const trouble = problem?.lot.id === lot.id ? problem.text : null;
        const onFail = (text: string | null, lost = false) => (text ? tell(place, text, lost) : setProblem(null));
        const close = () => setOpenRow((cur) => (cur?.lot.id === lot.id ? null : cur));
        // Saved or cancelled: nothing typed is left to keep.
        const settle = () => {
          drafts.delete(lot.id);
          setProblem(null);
          close();
        };
        if (r.gone) {
          return (
            <GoneRow
              key={`gone:${lot.id}`}
              pantryId={p.id}
              gone={r.gone}
              problem={trouble}
              onFail={onFail}
              onUndone={() => {
                prefer.current = { id: lot.id, to: "done" };
                setGone(null);
                settle();
                say(lot.id, `${cap(lot.ingredient.name)}: di nuovo in dispensa.`, true);
              }}
            />
          );
        }
        const open = openRow?.lot.id === lot.id && openRow.group === group;
        return (
          <LotRow
            key={lot.id}
            pantryId={p.id}
            lot={lot}
            staple={staples.has(lot.ingredient.id)}
            twin={p.lots.some((l) => l.id !== lot.id && l.ingredient.id === lot.ingredient.id)}
            open={open}
            message={said?.row && said.id === lot.id && group !== "done" ? said.text : null}
            problem={trouble}
            onToggle={() => setOpenRow(open ? null : place)}
            onClose={settle}
            onFail={onFail}
            onGone={(g) => {
              prefer.current = { id: lot.id, to: "undo" };
              setGone(g);
              settle();
              say(lot.id, goneSaid(g), false);
            }}
            onDone={(text) => {
              settle();
              if (text) say(lot.id, text, true);
              else setSaid(null);
            }}
            onRemoved={settle}
          />
        );
      })}
    </ul>
  );

  return (
    <DraftsContext value={drafts}>
      <PageHeader
        title={p.name}
        lead={
          p.owner.kind === "house" ? (
            <>
              Dispensa di <Link to={`/casa/${p.owner.houseId}`}>{p.owner.houseName}</Link>: chi è in casa la vede e la aggiorna.
            </>
          ) : p.lots.length === 0 ? (
            "Segna cosa hai in casa: quando ti facciamo la lista della spesa, non te lo facciamo ricomprare."
          ) : undefined
        }
      >
        <div className={styles.headerActions}>
          {activePantry === p.id ? (
            <Badge tone="success">In uso per la spesa</Badge>
          ) : (
            <Button variant="secondary" onClick={() => setActivePantry(p.id)}>
              Usala per la spesa
            </Button>
          )}
        </div>
      </PageHeader>

      <div className={styles.layout}>
        {/* The one question a day goes here, above everything (frigo.md §7.2). */}
        <AddFood pantry={p} />
        {startedEmpty ? <Basics pantry={p} title="Oppure tocca le basi che hai" /> : null}

        {soon.length > 0 ? (
          <section aria-labelledby="soon-title" className={styles.group}>
            <GroupTitle id="soon-title" count={count(soon)}>
              Da usare presto
            </GroupTitle>
            {rowsOf(soon)}
          </section>
        ) : null}

        {rest.length > 0 || soon.length === 0 ? (
          <section aria-labelledby="lots-title" className={styles.group}>
            <GroupTitle id="lots-title" count={count(rest)}>
              {soon.length > 0 ? "Tutto il resto" : "In dispensa"}
            </GroupTitle>
            {rest.length > 0 ? (
              rowsOf(rest)
            ) : finished > 0 ? (
              <Empty title="È tutto finito" art="pantry">
                Quello che hai segnato finito o buttato è qui sotto, tra i Finiti: se è un errore, lo correggi da lì.
              </Empty>
            ) : (
              <Empty title="Qui è ancora vuoto" art="pantry">
                Scrivi un ingrediente qui sopra: anche solo «ce l'ho», senza quantità.
              </Empty>
            )}
          </section>
        ) : null}

        <p role="status" className="visually-hidden">
          {said ? <span key={said.n}>{said.text}</span> : null}
        </p>
        {/* Written where the food is or was too: here it is said even if that row goes away. */}
        {problem ? (
          <p key={problem.n} role="alert" className="visually-hidden">
            {problem.text}
          </p>
        ) : null}

        <div className={styles.folds}>
          {outlook.data ? <RestockFold outlook={outlook.data} /> : null}
          <StaplesFold pantry={p} outlook={outlook.data} error={outlook.error} onRetry={() => void outlook.refetch()}>
            {startedEmpty ? null : <Basics pantry={p} title="Segna quelle che hai in casa" />}
          </StaplesFold>
          {done.length > 0 ? <Disclosure title={count(done) > 0 ? `Finiti ${count(done)}` : "Finiti"}>{rowsOf(done)}</Disclosure> : null}
          <PantrySettings pantry={p} />
        </div>
      </div>
    </DraftsContext>
  );
}

/** A list's name and how many are in it; it can take the focus when its last row goes away. */
function GroupTitle({ id, count, children }: { id: string; count: number; children: ReactNode }) {
  return (
    <h2 id={id} className={styles.cardTitle} tabIndex={-1}>
      {children} {count > 0 ? <span className={styles.count}>{count}</span> : null}
    </h2>
  );
}

/** Needs an account (docs/decisions.md, «Cosa serve l'account»); guests see the sign-in panel. */
export function PantryDetailPage() {
  const { pantryId = "" } = useParams();
  return (
    <AccountOnly title="Dispensa" gate={GATES.pantries}>
      <PantryDetailPageContent key={pantryId} pantryId={pantryId} />
    </AccountOnly>
  );
}
