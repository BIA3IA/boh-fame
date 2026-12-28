import type { LotStorage, PantryDetail, PantryLot } from "@boh/contracts";
import { classifyExpiry, zonedDate } from "@boh/domain";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Clock, type LucideIcon, Package, Refrigerator, ShoppingBasket, Snowflake } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Navigate, useLocation, useNavigationType, useParams } from "react-router";
import { ButtonLink } from "../../components/ui/Button.tsx";
import { Disclosure } from "../../components/ui/Disclosure.tsx";
import { Icon } from "../../components/ui/Icon.tsx";
import { PageHeader } from "../../components/ui/Page.tsx";
import { Empty, ErrorState, Loading } from "../../components/ui/Status.tsx";
import { Switch } from "../../components/ui/Switch.tsx";
import { ApiError } from "../../lib/api.ts";
import { usePreference } from "../../lib/preferences.ts";
import { pantryDetailQuery } from "../../lib/queries.ts";
import { cap } from "../../lib/text.ts";
import { AccountOnly, GATES } from "../account/AccountGate.tsx";
import f from "../forms.module.css";
import { housePoll, PANTRY_POLL_MS, type PantryChoice, useAllPantries } from "../houses/data.ts";
import { AddFood, Basics } from "./AddFood.tsx";
import { arrange } from "./arrange.ts";
import { type Drafts, DraftsContext } from "./drafts.ts";
import { type Gone, goneSaid, GoneRow } from "./LotActions.tsx";
import { LotRow } from "./LotRow.tsx";
import { forgetPantry, pantryLabels, wasDeleted } from "./open.ts";
import { PantryMenu, WhoseHouse } from "./PantryMenu.tsx";
import { type Arrival, DeletedNotice, pantryPlaces, PantrySwitcher, useArrival } from "./PantryTop.tsx";
import styles from "./pantry.module.css";
import { RestockFold, StaplesFold, usePantryOutlook } from "./Staples.tsx";
import { STORAGE_LABEL } from "./StorageExpiry.tsx";
import { useRowFocus } from "./useRowFocus.ts";

/**
 * Whether the shopping counts this pantry, on this browser: proposals, costs and new lists take
 * what is in the one chosen as already there (`pantryId`). Opening a pantry never changes it: only
 * this switch does.
 */
function ForShopping({ pantryId, name, known, inHouse }: { pantryId: string; name: (id: string) => string | undefined; known: boolean; inHouse: boolean }) {
  const [activePantry, setActivePantry] = usePreference("pantryId");
  const active = activePantry === pantryId;
  const named = activePantry && !active ? name(activePantry) : undefined;
  // One that is not among those read so far is not «none».
  const other = named ? `«${named}»` : activePantry && !active && !known ? "un'altra dispensa" : undefined;
  return (
    <div className={styles.shopping}>
      <Switch label="Conta per la spesa" describedBy="shopping-text" word={active ? "Sì" : "No"} checked={active} onChange={(on) => setActivePantry(on ? pantryId : null)}>
        <span className={styles.shoppingName}>Conta per la spesa</span>
      </Switch>
      <p id="shopping-text" className={styles.shoppingText}>
        {active ? "Idee, costi e nuove liste usano quello che c'è qui." : other ? `Ora idee, costi e nuove liste usano ${other}.` : "Ora idee, costi e nuove liste non usano nessuna dispensa."}{" "}
        {/* Left out on a phone, where the food comes first. */}
        <span className={styles.shoppingMore}>
          {inHouse ? "Vale su questo dispositivo; le liste di casa usano le dispense di casa." : "Vale solo su questo dispositivo."}
        </span>
      </p>
    </div>
  );
}

/** The list a food is in: to use soon, where it is kept, nobody said where, finished. */
type Group = "soon" | LotStorage | "rest" | "done";

/** In the order of the page. */
const PLACES = [
  { group: "fridge", id: "fridge-title", icon: Refrigerator },
  { group: "freezer", id: "freezer-title", icon: Snowflake },
  { group: "pantry", id: "pantry-title", icon: Package },
] as const;

function groupOf(lot: PantryLot, today: string): Group {
  if (lot.quantityState === "absent") return "done";
  const { status } = classifyExpiry(lot.expiresOn, today);
  return status === "expired" || status === "expiring" ? "soon" : (lot.storage ?? "rest");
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

/** What is in the pantry. `shopping`: what goes beside the field that adds to it. */
function PantryFood({ pantry, shopping }: { pantry: PantryDetail; shopping: ReactNode }) {
  // Read here too, not only handed down: what an action changes on this page (the row that comes
  // back, its focus) and the pantry it comes from must be drawn together. The page above fetches.
  const query = useQuery({ ...pantryDetailQuery(pantry.id), refetchOnMount: false });
  const p = query.data ?? pantry;
  // «Da ricomprare» follows the pantry: any change of its version reloads it (frigo.md §5.5).
  const outlook = usePantryOutlook(p.id, query.dataUpdatedAt);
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
  const [startedEmpty] = useState(() => p.lots.length === 0);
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
  const listOf = (group: Group) =>
    withLost(
      main.filter((r) => r.group === group),
      group,
    );
  const places = PLACES.map((x) => ({ ...x, title: STORAGE_LABEL[x.group], list: listOf(x.group) })).filter((x) => x.list.length > 0);
  const rest = listOf("rest");
  const restTitle = places.length > 0 ? "Senza un posto" : soon.length > 0 ? "Tutto il resto" : "In dispensa";
  const groups = [
    ...(soon.length > 0 ? [{ group: "soon" as Group, id: "soon-title", icon: Clock, title: "Da usare presto", list: soon }] : []),
    ...places,
    // Nobody said where: the last ones, and by themselves the whole pantry.
    ...(rest.length > 0 ? [{ group: "rest" as Group, id: "lots-title", icon: ShoppingBasket, title: restTitle, list: rest }] : []),
  ];
  const spans = arrange(groups.map((g) => g.list.length));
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
            placed={group === lot.storage}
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
      <div className={styles.layout}>
        {/* The one question a day goes here, above everything (frigo.md §7.2). */}
        <div className={styles.top}>
          <AddFood pantry={p} />
          {shopping}
        </div>
        <div className={styles.food} data-start={(startedEmpty && groups.length === 0) || undefined}>
          {startedEmpty ? <Basics pantry={p} title="Oppure tocca le basi che hai" /> : null}
          {groups.length > 0 ? (
            <div className={styles.groups}>
              {groups.map((g, i) => (
                <section key={g.id} aria-labelledby={g.id} className={styles.group} data-group={g.group} data-span={spans[i]}>
                  <GroupTitle id={g.id} icon={g.icon} count={count(g.list)}>
                    {g.title}
                  </GroupTitle>
                  {rowsOf(g.list)}
                </section>
              ))}
            </div>
          ) : (
            <section aria-labelledby="lots-title" className={styles.none}>
              <GroupTitle id="lots-title" count={0}>
                In dispensa
              </GroupTitle>
              {finished > 0 ? (
                <Empty title="È tutto finito" art="pantry">
                  Quello che hai segnato finito o buttato è qui sotto, tra i Finiti: se è un errore, lo correggi da lì.
                </Empty>
              ) : (
                <Empty title="Qui è ancora vuoto" art="pantry">
                  Scrivi un ingrediente qui sopra, anche solo «ce l'ho», senza quantità: quando ti facciamo la lista della spesa, non te lo facciamo ricomprare.
                </Empty>
              )}
            </section>
          )}
        </div>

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
        </div>
      </div>
    </DraftsContext>
  );
}

/** A list's name and how many are in it; it can take the focus when its last row goes away. */
function GroupTitle({ id, icon, count, children }: { id: string; icon?: LucideIcon; count: number; children: ReactNode }) {
  return (
    <h2 id={id} className={styles.cardTitle} tabIndex={-1} data-group-title="">
      {icon ? <Icon as={icon} size={20} /> : null}
      {children} {count > 0 ? <span className={styles.count}>{count}</span> : null}
    </h2>
  );
}

/** The title of the page says where one is, this what happened: the focus comes here. */
function NotFound() {
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => title.current?.focus({ preventScroll: true }), []);
  return (
    <section className={styles.notFound}>
      <h2 ref={title} tabIndex={-1} className={styles.cardTitle}>
        Dispensa non trovata
      </h2>
      <p>Non esiste, è stata eliminata, oppure è di un'altra persona o di una casa in cui non sei.</p>
      <ButtonLink to="/dispense" replace>
        Le tue dispense
      </ButtonLink>
    </section>
  );
}

/**
 * The title, whose pantry is open and the others, and what is in it. The top stays while another
 * pantry loads: only what is under it changes.
 */
function PantryDetailPageContent({ pantryId }: { pantryId: string }) {
  const qc = useQueryClient();
  // A house pantry follows the others every 15 s while the tab is visible (§10.2).
  const pantry = useQuery({ ...pantryDetailQuery(pantryId), refetchInterval: housePoll(PANTRY_POLL_MS), refetchIntervalInBackground: false });
  const all = useAllPantries();
  const arrival = useArrival();
  const type = useNavigationType();
  const [, setLast] = usePreference("lastPantryId");
  const refused = pantry.error instanceof ApiError && (pantry.error.status === 404 || pantry.error.status === 401);
  // A 404 wins even over data on screen: left the house while the pantry was open (§6.2).
  const missing = pantry.error instanceof ApiError && pantry.error.status === 404;
  const p = missing ? undefined : pantry.data;
  const loaded = p !== undefined;
  const standIn = arrival?.standIn === true;
  useEffect(() => {
    if (loaded && !standIn) setLast(pantryId);
  }, [loaded, standIn, pantryId, setLast]);
  useEffect(() => {
    if (missing) forgetPantry(qc, pantryId);
  }, [missing, pantryId, qc]);
  // When one came to this address: what is known of the pantry from before does not say it is still there.
  const { key } = useLocation();
  const [came, setCame] = useState({ key, at: Date.now() });
  if (came.key !== key) setCame({ key, at: Date.now() });
  // Once the first pantry is there the top stays, whatever loads under it. The other pantries are
  // not waited for: a house that does not answer would hide one's own food.
  const [shown, setShown] = useState(false);
  if (!shown && !pantry.isPending) setShown(true);

  // «Indietro» on the page of one deleted from here: there is nothing to say about it.
  if (type === "POP" && wasDeleted(qc, pantryId)) return <Navigate to="/dispense" replace />;
  // `/dispense` chose it from a list that was old: it chooses again, without this one.
  if (missing && arrival?.chosen && pantry.dataUpdatedAt <= came.at) {
    const seen = pantry.data?.name;
    const state: Arrival = { ...arrival, tried: [...(arrival.tried ?? []), pantryId], ...(seen ? { arrived: true, lost: seen } : {}) };
    delete state.chosen;
    return <Navigate to={arrival.chosen} replace state={state} />;
  }
  if (!shown) return <Loading />;
  if (!p && refused) {
    return (
      <>
        <PageHeader key={`title-${pantryId}`} title="Boh, dispensa" />
        <NotFound key={pantryId} />
      </>
    );
  }

  // Just made or just moved into a house, it may not be in the lists yet.
  const listed = all.items.find((x) => x.id === pantryId);
  const here: PantryChoice | undefined = p
    ? { id: p.id, name: p.name, label: p.name, houseId: p.owner.kind === "house" ? p.owner.houseId : null, houseName: p.owner.kind === "house" ? p.owner.houseName : null, version: p.version }
    : listed;
  const items = here ? (listed ? all.items.map((x) => (x.id === pantryId ? here : x)) : [...all.items, here]) : all.items;
  const places = pantryPlaces(all, items, { pantryId });
  const labels = pantryLabels(items, all.houses);
  return (
    <>
      <PageHeader key={`title-${pantryId}`} title="Boh, dispensa" detail={here?.name} arrived={arrival?.arrived} />
      <DeletedNotice arrival={arrival} />
      <PantrySwitcher all={all} places={places} menu={<PantryMenu key={pantryId} pantry={p} houses={all.houses} />} alone={p?.owner.kind === "house" ? <WhoseHouse owner={p.owner} /> : here ? <p className={styles.name}>{here.name}</p> : null} />
      {p ? (
        <PantryFood
          key={p.id}
          pantry={p}
          shopping={<ForShopping pantryId={p.id} name={(id) => labels.get(id)} known={all.ready && !all.error} inHouse={all.houses.length > 0} />}
        />
      ) : pantry.isPending ? (
        <Loading />
      ) : (
        <ErrorState error={pantry.error} onRetry={() => void pantry.refetch()} />
      )}
    </>
  );
}

/** Needs an account (docs/decisions.md, «Cosa serve l'account»); guests see the sign-in panel. */
export function PantryDetailPage() {
  const { pantryId = "" } = useParams();
  return (
    <AccountOnly title="Boh, dispensa" gate={GATES.pantries}>
      <PantryDetailPageContent pantryId={pantryId} />
    </AccountOnly>
  );
}
