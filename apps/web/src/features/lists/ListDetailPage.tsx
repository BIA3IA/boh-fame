import { DEPARTMENT_ORDER, type ItemPatch, type ShoppingItem, type ShoppingList } from "@boh/contracts";
import { isAtHome, isRemoved, sharesPackage } from "@boh/domain";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive, ArchiveRestore, ChevronDown, ChevronsDownUp, ChevronsUpDown, CookingPot, Copy, House, type LucideIcon, Printer, Refrigerator, ScanBarcode, Trash2 } from "lucide-react";
import { type ButtonHTMLAttributes, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router";
import { Button, ButtonLink } from "../../components/ui/Button.tsx";
import { ConnectionBanner } from "../../components/ui/Controls.tsx";
import { Disclosure } from "../../components/ui/Disclosure.tsx";
import { Icon } from "../../components/ui/Icon.tsx";
import { Badge } from "../../components/ui/Page.tsx";
import { Window } from "../../components/ui/Window.tsx";
import { ErrorState, Loading } from "../../components/ui/Status.tsx";
import { api, ApiError } from "../../lib/api.ts";
import { listQuery, meQuery, queryKeys } from "../../lib/queries.ts";
import { DOT, cap } from "../../lib/text.ts";
import { dayLong } from "../calendar/data.ts";
import { NotFoundPage } from "../misc/NotFoundPage.tsx";
import f from "../forms.module.css";
import { observedLabel } from "../pricing/format.ts";
import { PriceCredit } from "../pricing/PriceCredit.tsx";
import { AddByHand } from "./AddByHand.tsx";
import { CalendarChanged, NotInShopping } from "./FromCalendar.tsx";
import { ItemRow, type RowDraft } from "./ItemRow.tsx";
import { LastLook } from "./LastLook.tsx";
import { ListSummary } from "./ListSummary.tsx";
import { ListTitle } from "./ListTitle.tsx";
import { ListViewSwitch, useListView } from "./ListViewSwitch.tsx";
import { AtHomeRows, RemovedRows, useFollowAnswered } from "./PantryCheck.tsx";
import { AutoChanged, DosesChanged } from "./PantryChanged.tsx";
import { type PendingAdd, RecipesEditor } from "./RecipesEditor.tsx";
import { asksPantry, countLabel, DEPARTMENT_OPTIONS, departmentCost, listAsText, listCards, type ListCard, listRecipes, listTotal, recipesLabel, reservedText, spanLabel, withListRecipes, withTicks } from "./text.ts";
import { ScanToCheck } from "./ScanToCheck.tsx";
import { StoreComparison } from "./StoreComparison.tsx";
import { GoneRow, RowNotice } from "./TickNotice.tsx";
import { isSayable, type TickNotice, withGoneRows } from "./tickNotices.ts";
import styles from "./lists.module.css";
import { AccountOnly, GATES } from "../account/AccountGate.tsx";
import { houseKeys, houseLabel, housePoll, housesQuery, LIST_NOTICES, LIST_POLL_MS } from "../houses/data.ts";
import { CopyToMine, MoveToHouse } from "../houses/MoveCopy.tsx";
import { useAisles } from "./useAisles.ts";
import { useChecks } from "./useChecks.ts";
import { inPurchases, PurchasesPanel, purchasesMessage } from "./PurchasesPanel.tsx";

/**
 * Where the second column starts, on a wide screen: the first cards on the left, the rest on the right, about
 * as many rows each, so the shop is still walked top to bottom. The card's key; null with one card.
 */
function columnBreak(cards: ListCard[]): string | null {
  const tall = (cs: ListCard[]) => cs.reduce((n, c) => n + c.items.length + 1.5, 0);
  let best: { at: string | null; gap: number } = { at: null, gap: Infinity };
  for (let i = 1; i < cards.length; i++) {
    const gap = Math.abs(tall(cards.slice(0, i)) - tall(cards.slice(i)));
    if (gap < best.gap) best = { at: cards[i]!.key, gap };
  }
  return best.at;
}

/**
 * The aisles or the recipes, in two columns where there is room. Which card is in which column is decided once: one
 * that closes, or a row that comes in, never moves the others across under the finger. `order`: every key there
 * can be, so the place holds when cards come and go.
 */
function Cards({ cards, order, single, children }: { cards: ListCard[]; order: readonly string[]; single: boolean; children: (c: ListCard) => ReactNode }) {
  const [at, setAt] = useState(() => columnBreak(cards));
  const start = at === null ? -1 : order.indexOf(at);
  const right = start < 0 ? [] : cards.filter((c) => order.indexOf(c.key) >= start);
  const left = cards.filter((c) => !right.includes(c));
  // Nothing on one side: a list that was empty when it opened, or that lost half its cards.
  if (cards.length > 1 && (left.length === 0 || right.length === 0)) setAt(columnBreak(cards));
  return (
    <div className={styles.aisles} data-single={single || cards.length < 2 || undefined}>
      <div className={styles.aislesCol}>{left.map(children)}</div>
      {right.length > 0 ? <div className={styles.aislesCol}>{right.map(children)}</div> : null}
    </div>
  );
}

/** One thing to do in «Opzioni»: a whole row, with its drawing, like the rows that open under it. */
function Option({ icon, danger = false, children, ...button }: { icon: LucideIcon; danger?: boolean } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" className={styles.option} data-danger={danger || undefined} {...button}>
      <Icon as={icon} />
      {children}
    </button>
  );
}

function OptionGroup({
  title,
  intro,
  short = false,
  children,
}: {
  title: string;
  /** What to know before touching anything, over the rows. */
  intro?: ReactNode;
  /** Short words: two side by side on a phone. */
  short?: boolean;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id}>
      <h2 id={id} className={styles.optionsTitle}>
        {title}
      </h2>
      {intro ? <p className={f.hint}>{intro}</p> : null}
      <div className={styles.optionRows} data-short={short || undefined}>
        {children}
      </div>
    </section>
  );
}

function ListDetailPageContent() {
  const { listId = "" } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const me = useQuery(meQuery);
  // A house list follows the others every 4 s while the tab is visible (§10.2); a personal one does not.
  const list = useQuery({ ...listQuery(listId), refetchInterval: housePoll(LIST_POLL_MS), refetchIntervalInBackground: false, refetchOnWindowFocus: true });
  const { queue, check, notices, reapply, dismiss, forget } = useChecks(list.data, me.data?.principalId ?? null, listId);
  const notFound = list.error instanceof ApiError && (list.error.status === 404 || list.error.status === 401);
  useEffect(() => {
    // Left the house, or the list is gone: its queued ticks have nowhere to go (A.6).
    if (notFound) forget();
  }, [notFound, forget]);
  const [copied, setCopied] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const [drafts] = useState(() => new Map<string, RowDraft>());
  const [buying, setBuying] = useState(false);
  /** «Dai un'occhiata prima di uscire» is for before the shop; once here it stays, or the first tick would move the rows. */
  const [leaving, setLeaving] = useState<boolean | null>(null);
  const [bought, setBought] = useState<{ text: string; pantryId: string } | null>(null);
  const boughtRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (bought) boughtRef.current?.focus();
  }, [bought]);
  const pendingAdd = (location.state as { add?: PendingAdd } | null)?.add ?? null;
  // A recipe handed over from its page is added at once: its preview has to be seen.
  const [recipesOpen, setRecipesOpen] = useState(pendingAdd !== null);
  /** «Aggiungi gli acquisti alla dispensa» is pressed here or in «Opzioni». */
  const toggleBuying = () => {
    setBought(null);
    setBuying((v) => !v);
  };
  const [optionsOpen, setOptionsOpen] = useState(pendingAdd !== null);
  const houses = useQuery(housesQuery);
  /** «N prodotti senza prezzo»: the rows that had none when it was pressed, so writing one does not make its row vanish. */
  const [picked, setOnly] = useState<ReadonlySet<string> | null>(null);
  const [coveredOpen, setCoveredOpen] = useState(false);
  const [notNeededOpen, setNotNeededOpen] = useState(false);
  const isChecked = (i: ShoppingItem) => queue[i.id]?.checked ?? i.checked;
  const recipes = list.data ? listRecipes(list.data) : [];
  const items = list.data ? withListRecipes(withTicks(list.data.items, isChecked), recipes) : null;
  const inCart = (rows: ShoppingItem[]) => rows.length > 0 && rows.every(isChecked);
  // The same recipe for two meals is one: every row would say the same.
  const recipeTitles = list.data?.recipeTitles ?? [];
  const multi = recipeTitles.length > 1;
  const [saidView, setView] = useListView(multi);
  // Of both views: one finished in the other is closed here too.
  const toBuy = items?.filter((i) => i.state === "needed");
  const aisles = useAisles(
    toBuy ? (["aisle", "recipe"] as const).flatMap((v) => listCards(toBuy, v, recipeTitles).filter((c) => inCart(c.items)).map((c) => c.key)) : null,
  );

  const patchList = useMutation({
    mutationFn: (body: { status: "active" | "archived" }) =>
      api<ShoppingList>(`/shopping-lists/${listId}`, { method: "PATCH", body: { ...body, expectedVersion: list.data!.version } }),
    onSuccess: (next) => {
      qc.setQueryData(queryKeys.list(listId), next);
      void qc.invalidateQueries({ queryKey: queryKeys.lists, exact: true });
      if (next.owner.kind === "house") void qc.invalidateQueries({ queryKey: houseKeys.lists(next.owner.houseId) });
    },
    onError: (err) => {
      if (err instanceof ApiError && err.status === 409) void list.refetch();
    },
  });
  const remove = useMutation({
    mutationFn: () => api(`/shopping-lists/${listId}`, { method: "DELETE" }),
    onSuccess: () => {
      const owner = list.data?.owner;
      qc.removeQueries({ queryKey: queryKeys.list(listId) });
      void qc.invalidateQueries({ queryKey: queryKeys.lists, exact: true });
      if (owner?.kind === "house") void qc.invalidateQueries({ queryKey: houseKeys.lists(owner.houseId) });
      void navigate("/liste");
    },
  });
  /** The row goes from where it was: who listens to the page hears where to. */
  const [said, setSaid] = useState("");
  const patchItem = useMutation({
    mutationFn: ({ item, patch }: { item: ShoppingItem; patch: Omit<ItemPatch, "expectedVersion"> }) =>
      api<ShoppingItem>(`/shopping-lists/${listId}/items/${item.id}`, { method: "PATCH", body: { ...patch, expectedVersion: item.version } }),
    onSuccess: (item, { patch }) => {
      qc.setQueryData<ShoppingList>(queryKeys.list(listId), (old) => (old ? { ...old, items: old.items.map((i) => (i.id === item.id ? item : i)) } : old));
      // What there is to buy has changed, and the totals are the server's.
      if (patch.pantryAnswer || patch.removed !== undefined) void list.refetch();
      if (patch.removed !== undefined) setSaid(`${patch.removed ? "Tolto dalla lista" : "Rimesso in lista"}: ${item.name}.`);
    },
    onError: (err) => {
      if (err instanceof ApiError && err.status === 409) void list.refetch();
    },
  });
  const follow = useFollowAnswered(list.data?.items);
  const patchRow = (item: ShoppingItem) => (patch: Omit<ItemPatch, "expectedVersion">) => {
    follow(item.id, patch);
    return patchItem.mutateAsync({ item, patch });
  };
  const deleteItem = useMutation({
    mutationFn: (item: ShoppingItem) => api(`/shopping-lists/${listId}/items/${item.id}`, { method: "DELETE" }),
    onSuccess: (_, item) => {
      setSaid(`Tolto dalla lista: ${item.name}.`);
      void list.refetch();
    },
  });

  if (list.isPending) return <Loading />;
  // A 404 wins even over data already on screen: removed from the house or the list deleted
  // while it was open, the poll finds out and the page says so (§6.2). Other errors keep the data.
  if (notFound) return <NotFoundPage />;
  if (list.isError && !list.data) {
    return <ErrorState error={list.error} onRetry={() => void list.refetch()} />;
  }
  const l = { ...list.data, items: items! };
  if (leaving === null) setLeaving(!l.items.some((i) => isChecked(i) || i.addedToPantry));
  const needed = l.items.filter((i) => i.state === "needed");
  const total = listTotal(l);
  // Its rows can go while it is on (recalculated, taken away in another phone): then the whole list is back.
  const only = picked && needed.some((i) => picked.has(i.id)) ? picked : null;
  const done = needed.filter(isChecked).length;
  const pendingCount = Object.keys(queue).length;
  const house = l.owner.kind === "house" ? l.owner : null;
  // «Aggiungi gli acquisti alla dispensa» (frigo.md §4.1): the main action once something is in the cart.
  const toAdd = l.items.filter(inPurchases);
  const shopped = toAdd.some(isChecked);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(listAsText(l));
      setCopied("Lista copiata: incollala dove vuoi.");
    } catch {
      setCopied("Non riusciamo a copiare da qui: seleziona il testo a mano o usa «Stampa».");
    }
  };

  // A row ticked here that is gone keeps its place until the page has said so (`GoneRow`).
  const inList = new Set(l.items.map((i) => i.id));
  const shown = withGoneRows(l.items, notices);
  const atHome = l.items.filter(isAtHome);
  const removed = l.items.filter(isRemoved);
  const notNeeded = shown.filter((i) => i.state === "not_needed" && !isAtHome(i) && !isRemoved(i));
  const countOf = (items: ShoppingItem[]) => {
    const here = items.filter((i) => inList.has(i.id));
    return here.length > 0 ? `${here.filter(isChecked).length}/${here.length}` : null;
  };
  // «N prodotti senza prezzo» is a short list to finish: each row once.
  const view = only ? "aisle" : saidView;
  const cards = listCards(shown.filter((i) => i.state === "needed"), view, l.recipeTitles);
  // A row that asks something (a notice, «C'è?», «Controlla») keeps its aisle open: closed, nobody would see it.
  const asks = (g: ListCard) =>
    g.items.some((i) => notices.some((n) => n.itemId === i.id) || (inList.has(i.id) && (asksPantry(i, isChecked(i)) || (i.toCheck && i.state === "needed"))));
  const isOpen = (g: ListCard) => only !== null || aisles.isOpen(g.key) || asks(g);
  const anyOpen = cards.some((c) => aisles.isOpen(c.key));
  // One source for every price: said once under the list, with its licence, instead of in each row.
  const credits = needed.flatMap((i) => (i.content?.product ? [i.content.product.attribution ?? null] : []));
  const sharedCredit = credits.length > 0 && credits.every((c) => c && c.providerKey === credits[0]!.providerKey) ? credits[0]! : null;
  const goneRow = (n: TickNotice) => <GoneRow key={n.itemId} notice={n} list={l} covered="in dispensa" onDismiss={() => dismiss(n.itemId)} />;
  const neverSeen = notices.filter((n) => !n.was && !inList.has(n.itemId));
  const row = (i: ShoppingItem, within: string | null = null, again = false) => {
    const n = notices.find((x) => x.itemId === i.id);
    if (n && !inList.has(i.id)) return goneRow(n);
    return (
      <ItemRow
        key={i.id}
        item={i}
        checked={isChecked(i)}
        pending={i.id in queue}
        showRecipes={multi}
        within={within}
        drafts={drafts}
        again={again}
        house={house !== null}
        productsOf={l.context.salesContextId && l.context.storeUsable && i.content && !sharesPackage(i.content, l.items) ? listId : null}
        busy={deleteItem.isPending && deleteItem.variables?.id === i.id}
        onCheck={(v) => check(i, v)}
        onPatch={patchRow(i)}
        onDelete={
          i.origin !== "recipe" || i.state === "not_needed"
            ? () => {
                follow(i.id, "deleted");
                deleteItem.mutate(i);
              }
            : null
        }
        canRemove={i.origin === "recipe" && i.state === "needed"}
        recipes={recipes}
        reserved={l.status === "active" ? reservedText(i, l.calendar?.reserved) : null}
        compact
        hidden={only !== null && !only.has(i.id)}
        creditBelow={sharedCredit !== null && i.state === "needed"}
        notice={n && isSayable(n) ? <RowNotice notice={n} item={i} onReapply={() => reapply(i, n)} onDismiss={() => dismiss(i.id)} /> : null}
      />
    );
  };

  return (
    <article className={styles.detail}>
      <ListTitle
        list={l}
        lead={[
          l.recipeTitles.length > 0 ? recipesLabel(l.recipeTitles.length) : null,
          l.days ? spanLabel(l.days) : null,
          l.context.storeName ? (l.context.shoppingDate ? `prezzi di ${l.context.storeName} per ${dayLong(l.context.shoppingDate)}` : l.context.storeName) : "nessun negozio",
          house ? `lista di ${houseLabel(house.houseName)}` : null,
        ]
          .filter((x) => x !== null)
          .map((x, n) => (n === 0 ? cap(x) : x))
          .join(DOT)}
      >
        {l.context.dataMode === "demo" || l.status === "archived" ? (
          <div className={styles.headBadges}>
            {l.context.dataMode === "demo" ? <Badge tone="demo">Prezzi demo</Badge> : null}
            {l.status === "archived" ? <Badge>Archiviata</Badge> : null}
          </div>
        ) : null}
      </ListTitle>
      <ConnectionBanner pending={pendingCount} />
      <p className="visually-hidden" role="status">
        {said}
      </p>
      {l.notice && l.notice !== "doses_changed" ? (
        <p className={styles.listNotice} role="status">
          {LIST_NOTICES[l.notice]}
        </p>
      ) : null}
      <DosesChanged list={l} saving={pendingCount > 0} />
      <CalendarChanged list={l} />

      {needed.length > 0 ? (
        <ListSummary
          total={total}
          priced={l.totals.knownCents !== null}
          done={done}
          count={needed.length}
          onlyUnpriced={only !== null}
          onUnpriced={() => setOnly(only ? null : new Set(total.unpriced))}
        >
          <AutoChanged list={l} />
        </ListSummary>
      ) : (
        <AutoChanged list={l} />
      )}

      {/* One main action at a time: until something is in the cart it is ticking the food under here. */}
      <div className={styles.toolbar}>
        {shopped ? (
          <Button
            variant={buying ? "secondary" : "primary"}
            className={styles.toolbarMain}
            aria-expanded={buying}
            onClick={toggleBuying}
          >
            Aggiungi gli acquisti alla dispensa
          </Button>
        ) : null}
        <Button variant="secondary" aria-expanded={optionsOpen} aria-controls="list-more" onClick={() => setOptionsOpen((v) => !v)}>
          Opzioni <Icon as={ChevronDown} size={18} className="disclosure-chevron" />
        </Button>
      </div>
      {scanning && needed.length > 0 ? (
        // Over the list, which stays where it was (docs/design.md, «La finestra»).
        <Window title="Spunta con il codice" onClose={() => setScanning(false)}>
          <ScanToCheck
            key={l.id}
            id="scan-list"
            flat
            list={l}
            path={`/shopping-lists/${l.id}`}
            shared={house !== null}
            onCheck={check}
            onAdded={(next) => {
              qc.setQueryData(queryKeys.list(l.id), next);
              void qc.invalidateQueries({ queryKey: queryKeys.lists, exact: true });
            }}
          />
        </Window>
      ) : null}
      {/* Everything that is not the food (docs/decisions.md, «La lista: prima il cibo»), by when one needs it. Closed it
          stays mounted: the copy keeps its idempotency key, so a retry never copies twice. */}
      <div id="list-more" className={`${styles.panel} ${styles.options}`} hidden={!optionsOpen}>
        {needed.length > 0 ? (
          <OptionGroup title="Mentre fai la spesa">
            <Option
              icon={ScanBarcode}
              aria-haspopup="dialog"
              onClick={(e) => {
                // Safari doesn't focus a pressed button, and the window gives the focus back to what had it.
                e.currentTarget.focus();
                setScanning(true);
              }}
            >
              Spunta con il codice
            </Option>
            {cards.length > 1 && only === null ? (
              <Option icon={anyOpen ? ChevronsDownUp : ChevronsUpDown} onClick={() => aisles.set(cards.map((c) => c.key), !anyOpen)}>
                {anyOpen ? "Chiudi" : "Apri"} {view === "recipe" ? "tutte le ricette" : "tutti i reparti"}
              </Option>
            ) : null}
            {/* Bought without ticking: the panel asks what. */}
            {toAdd.length > 0 && !shopped ? (
              <Option icon={Refrigerator} aria-expanded={buying} onClick={toggleBuying}>
                Aggiungi gli acquisti alla dispensa
              </Option>
            ) : null}
          </OptionGroup>
        ) : null}
        <OptionGroup title="Cosa cucini e dove compri">
          <Disclosure
            look="box"
            heading="h3"
            icon={CookingPot}
            title="Ricette, negozio e dispensa"
            hint={[recipesLabel(l.recipeTitles.length), l.context.storeName ?? "senza negozio", l.context.pantryName ? `dispensa «${l.context.pantryName}»` : "senza dispensa"].join(DOT)}
            open={recipesOpen}
            onOpenChange={setRecipesOpen}
          >
            <RecipesEditor
              list={l}
              pendingAdd={pendingAdd}
              onAddConsumed={() => void navigate(location.pathname, { replace: true, state: null, preventScrollReset: true })}
            />
            <p className={f.hint}>Calcolata il {observedLabel(l.context.computedAt, "instant")}.</p>
          </Disclosure>
          {l.selections.length > 0 ? <StoreComparison list={l} /> : null}
        </OptionGroup>
        <OptionGroup title="Questa lista" short>
          <Option icon={Copy} onClick={() => void copy()}>
            Copia testo
          </Option>
          <Option icon={Printer} onClick={() => window.print()}>
            Stampa
          </Option>
          <Option icon={l.status === "active" ? Archive : ArchiveRestore} onClick={() => patchList.mutate({ status: l.status === "active" ? "archived" : "active" })} disabled={patchList.isPending}>
            {l.status === "active" ? "Archivia" : "Riattiva"}
          </Option>
          {l.canDelete ? (
            <Option
              icon={Trash2}
              danger
              disabled={remove.isPending}
              onClick={() => {
                if (window.confirm(`Eliminare la lista «${l.name}»${house ? ` per tutta ${houseLabel(house.houseName)}` : ""}? Non si può annullare.`)) remove.mutate();
              }}
            >
              Elimina
            </Option>
          ) : null}
        </OptionGroup>
        {copied ? (
          <p className={f.hint} role="status">
            {copied}
          </p>
        ) : null}
        {house ? (
          <OptionGroup
            title={cap(houseLabel(house.houseName))}
            intro={`Tutti in casa la vedono, la spuntano e la cambiano. Si aggiorna da sola mentre è aperta.${l.canDelete ? "" : " La elimina per sempre chi gestisce la casa o chi l'ha creata: tu puoi archiviarla."}`}
          >
            <Link className={styles.option} to={`/casa/${house.houseId}`}>
              <Icon as={House} />
              Apri {houseLabel(house.houseName)}
            </Link>
            <Disclosure look="box" heading="h3" icon={Copy} title="Fanne una copia per te">
              <CopyToMine kind="list" id={l.id} name={l.name} titled={false} />
            </Disclosure>
          </OptionGroup>
        ) : (houses.data?.items.length ?? 0) > 0 ? (
          <OptionGroup title="Con chi abiti">
            <Disclosure look="box" heading="h3" icon={House} title="Porta in casa" hint="La lista diventa di tutta la casa">
              <MoveToHouse kind="list" id={l.id} name={l.name} storeName={l.context.storeName} titled={false} />
            </Disclosure>
          </OptionGroup>
        ) : null}
      </div>
      {buying ? (
        <PurchasesPanel
          list={l}
          isChecked={isChecked}
          onClose={() => setBuying(false)}
          onDone={(r, pantryName, foods) => {
            setBuying(false);
            setBought({ text: purchasesMessage(r, r.list, pantryName, foods), pantryId: r.pantryId });
          }}
        />
      ) : null}
      {bought ? (
        // The panel that had the focus is gone: the answer takes it, so it is read and the way to the pantry is near.
        <div className={styles.bought} role="status" tabIndex={-1} ref={boughtRef}>
          <p>{bought.text}</p>
          <ButtonLink variant="secondary" to={`/dispense/${bought.pantryId}`}>
            Apri la dispensa
          </ButtonLink>
        </div>
      ) : null}
      {patchList.isError ? (
        <p className={f.error} role="alert">
          {(patchList.error as Error).message}
        </p>
      ) : null}
      {deleteItem.isError ? (
        <p className={f.error} role="alert">
          {(deleteItem.error as Error).message}
        </p>
      ) : null}

      {leaving && l.status === "active" && l.context.pantryId ? <LastLook list={l} /> : null}
      {neverSeen.length > 0 ? <ul className={styles.items}>{neverSeen.map(goneRow)}</ul> : null}
      {needed.length === 0 ? <p className={styles.allSet}>{removed.length > 0 ? "Non c'è altro da comprare." : "Non manca niente: hai già tutto quello che serve."}</p> : null}
      <div className={styles.listTools}>
        <AddByHand
          path={`/shopping-lists/${l.id}/items`}
          store={l.context.storeUsable && l.context.salesContextId ? { id: l.context.salesContextId, name: l.context.storeName ?? "questo negozio" } : null}
          recipes={recipes}
          onAdded={(next) => {
            qc.setQueryData(queryKeys.list(l.id), next);
            void qc.invalidateQueries({ queryKey: queryKeys.lists, exact: true });
          }}
        />
        {multi && only === null && cards.length > 0 ? <ListViewSwitch view={view} onChange={setView} /> : null}
      </div>
      {/* One card per aisle, or per recipe: all open, closed by pressing its whole header or by finishing it. Printed open. */}
      <Cards key={view} cards={cards} order={view === "recipe" ? cards.map((c) => c.key) : DEPARTMENT_ORDER} single={only !== null}>
        {(c) => {
          const rows = c.items.filter((i) => inList.has(i.id));
          return (
            <div key={c.key} data-aisle={c.key} hidden={only !== null && !c.items.some((i) => only.has(i.id))}>
              <Disclosure
                look="box"
                heading="h2"
                printOpen
                className={styles.aisle}
                title={c.label}
                // No cost by recipe: a package for two recipes would be paid twice.
                aside={[countOf(rows), only || view === "recipe" ? null : departmentCost(rows)].filter(Boolean).join(DOT)}
                open={isOpen(c)}
                onOpenChange={(o) => aisles.set([c.key], o)}
              >
                <ul className={styles.items}>{c.items.map((i) => row(i, view === "recipe" ? c.key : null, cards.find((x) => x.items.includes(i)) !== c))}</ul>
              </Disclosure>
            </div>
          );
        }}
      </Cards>
      {sharedCredit ? (
        <p className={styles.listCredit}>
          <PriceCredit attribution={sharedCredit} prefix="Prezzi da " />
        </p>
      ) : null}

      <div className={styles.after} hidden={only !== null}>
        <AtHomeRows items={atHome} busy={false} onPatch={patchRow} />
        <RemovedRows items={removed} busy={false} onPatch={patchRow} />
        <NotInShopping list={l} />
        {l.coveredByPantry.length > 0 ? (
          // Printed open: on paper it is what not to buy.
          <Disclosure look="box" heading="h2" printOpen title="Già in dispensa" hint={countLabel(l.coveredByPantry.length)} open={coveredOpen} onOpenChange={setCoveredOpen}>
            <p className={styles.covered}>{l.coveredByPantry.map(cap).join(", ")}.</p>
          </Disclosure>
        ) : null}
        {notNeeded.length > 0 ? (
          // Open while a row in it has something to say.
          <Disclosure
            look="box"
            heading="h2"
            printOpen
            title="Già acquistato, non più necessario"
            hint={countLabel(notNeeded.length)}
            open={notNeededOpen || notNeeded.some((i) => notices.some((n) => n.itemId === i.id))}
            onOpenChange={setNotNeededOpen}
          >
            <p className={f.hint}>Le hai prese prima dell'ultimo aggiornamento: restano qui, puoi toglierle quando vuoi.</p>
            <ul className={styles.items}>{notNeeded.map((i) => row(i))}</ul>
          </Disclosure>
        ) : null}
      </div>
    </article>
  );
}

function ListDetailPageContentKeyed() {
  const { listId = "" } = useParams();
  return <ListDetailPageContent key={listId} />;
}

/** Needs an account (docs/decisions.md, «Cosa serve l'account»); guests see the sign-in panel. */
export function ListDetailPage() {
  return (
    <AccountOnly title="Lista della spesa" gate={GATES.lists}>
      {/* Keyed by list: «Copia tra le mie» goes from one list to another, and the tick queue is per list. */}
      <ListDetailPageContentKeyed />
    </AccountOnly>
  );
}
