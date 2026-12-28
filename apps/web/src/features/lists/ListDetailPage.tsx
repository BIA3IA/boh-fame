import { type Department, DEPARTMENT_ORDER, type ItemPatch, type ShoppingItem, type ShoppingList } from "@boh/contracts";
import { isAtHome, sharesPackage } from "@boh/domain";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ScanBarcode } from "lucide-react";
import { type CSSProperties, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router";
import { Button, ButtonLink } from "../../components/ui/Button.tsx";
import { ConnectionBanner } from "../../components/ui/Controls.tsx";
import { Disclosure } from "../../components/ui/Disclosure.tsx";
import { Icon } from "../../components/ui/Icon.tsx";
import { Badge } from "../../components/ui/Page.tsx";
import { Select } from "../../components/ui/Select.tsx";
import { Window } from "../../components/ui/Window.tsx";
import { ErrorState, Loading } from "../../components/ui/Status.tsx";
import { api, ApiError, newIdempotencyKey } from "../../lib/api.ts";
import { useOnline } from "../../lib/online.ts";
import { listQuery, meQuery, queryKeys } from "../../lib/queries.ts";
import { DOT, cap } from "../../lib/text.ts";
import { dayLong } from "../calendar/data.ts";
import { NotFoundPage } from "../misc/NotFoundPage.tsx";
import f from "../forms.module.css";
import { observedLabel } from "../pricing/format.ts";
import { PriceCredit } from "../pricing/PriceCredit.tsx";
import { CalendarChanged, NotInShopping } from "./FromCalendar.tsx";
import { ItemRow } from "./ItemRow.tsx";
import { LastLook } from "./LastLook.tsx";
import { ListSummary } from "./ListSummary.tsx";
import { ListTitle } from "./ListTitle.tsx";
import { AtHomeRows, useFollowAnswered } from "./PantryCheck.tsx";
import { AutoChanged, DosesChanged } from "./PantryChanged.tsx";
import { type PendingAdd, RecipesEditor } from "./RecipesEditor.tsx";
import { asksPantry, DEPARTMENT_OPTIONS, departmentCost, groupByDepartment, listAsText, listTotal, recipesLabel, reservedText, spanLabel, withTicks } from "./text.ts";
import { ScanToCheck } from "./ScanToCheck.tsx";
import { StoreComparison } from "./StoreComparison.tsx";
import { GoneRow, RowNotice } from "./TickNotice.tsx";
import { isSayable, type TickNotice, withGoneRows } from "./tickNotices.ts";
import styles from "./lists.module.css";
import { AccountOnly, GATES } from "../account/AccountGate.tsx";
import { houseKeys, houseLabel, housePoll, LIST_NOTICES, LIST_POLL_MS } from "../houses/data.ts";
import { CopyToMine, MoveToHouse } from "../houses/MoveCopy.tsx";
import { useAisles } from "./useAisles.ts";
import { useChecks } from "./useChecks.ts";
import { inPurchases, PurchasesPanel, purchasesMessage } from "./PurchasesPanel.tsx";

function AddManual({ list }: { list: ShoppingList }) {
  const qc = useQueryClient();
  const online = useOnline();
  const [name, setName] = useState("");
  const [qty, setQty] = useState("");
  const [department, setDepartment] = useState<Department>("altro");
  const key = useRef(newIdempotencyKey());
  const ids = { name: useId(), qty: useId() };
  const add = useMutation({
    mutationFn: () =>
      api<ShoppingList>(`/shopping-lists/${list.id}/items`, {
        method: "POST",
        body: { name: name.trim(), quantityText: qty.trim() || null, department },
        idempotencyKey: key.current,
      }),
    onSuccess: (next) => {
      qc.setQueryData(queryKeys.list(list.id), next);
      void qc.invalidateQueries({ queryKey: queryKeys.lists, exact: true });
      key.current = newIdempotencyKey();
      setName("");
      setQty("");
      document.getElementById(ids.name)?.focus();
    },
  });
  return (
    <form
      className={`${styles.addForm} ${styles.manualForm}`}
      onSubmit={(e) => {
        e.preventDefault();
        if (name.trim()) add.mutate();
      }}
    >
      <div className={f.field}>
        <label htmlFor={ids.name} className={f.label}>
          Cosa
        </label>
        <input id={ids.name} className={f.input} value={name} maxLength={300} autoFocus placeholder="es. tovaglioli" onChange={(e) => setName(e.target.value)} />
      </div>
      <div className={`${f.field} ${styles.narrow}`}>
        <label htmlFor={ids.qty} className={f.label}>
          Quanto
        </label>
        <input id={ids.qty} className={f.input} value={qty} maxLength={40} placeholder="es. 2 pacchi" onChange={(e) => setQty(e.target.value)} />
      </div>
      <Select label="Reparto" value={department} onChange={(v) => setDepartment(v as Department)} options={DEPARTMENT_OPTIONS} className={styles.narrow} />
      <Button type="submit" disabled={!name.trim() || add.isPending || !online}>
        Aggiungi
      </Button>
      {add.isError ? (
        <p className={f.error} role="alert">
          {(add.error as Error).message}
        </p>
      ) : null}
    </form>
  );
}

const countLabel = (n: number) => (n === 1 ? "1 cosa" : `${n} cose`);

type Aisle = ReturnType<typeof groupByDepartment>[number];

/**
 * Where the second column starts, on a wide screen: the first aisles on the left, the rest on the right, about
 * as many rows each, so the shop is still walked top to bottom. A place in the order of the departments, so
 * it holds when aisles come and go; Infinity with one aisle.
 */
function columnBreak(groups: Aisle[]): number {
  const tall = (gs: Aisle[]) => gs.reduce((n, g) => n + g.items.length + 1.5, 0);
  let best = { at: Infinity, gap: Infinity };
  for (let i = 1; i < groups.length; i++) {
    const gap = Math.abs(tall(groups.slice(0, i)) - tall(groups.slice(i)));
    if (gap < best.gap) best = { at: DEPARTMENT_ORDER.indexOf(groups[i]!.department), gap };
  }
  return best.at;
}

/**
 * The aisles, in two columns where there is room. Which aisle is in which column is decided once: an aisle that
 * closes, or a row that comes in, never moves the others across under the finger.
 */
function Aisles({ groups, single, children }: { groups: Aisle[]; single: boolean; children: (g: Aisle) => ReactNode }) {
  const [at, setAt] = useState(() => columnBreak(groups));
  const right = groups.filter((g) => DEPARTMENT_ORDER.indexOf(g.department) >= at);
  const left = groups.filter((g) => !right.includes(g));
  // Nothing on one side: a list that was empty when it opened, or that lost half its aisles.
  if (groups.length > 1 && (left.length === 0 || right.length === 0)) setAt(columnBreak(groups));
  return (
    <div className={styles.aisles} data-single={single || groups.length < 2 || undefined}>
      <div className={styles.aislesCol}>{left.map(children)}</div>
      {right.length > 0 ? <div className={styles.aislesCol}>{right.map(children)}</div> : null}
    </div>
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
  /** What the toolbar has open under it, one at a time. */
  const [panel, setPanel] = useState<"add" | "more" | null>(pendingAdd !== null ? "more" : null);
  const toggle = (p: "add" | "more") => setPanel((now) => (now === p ? null : p));
  /** «N prodotti senza prezzo»: the rows that had none when it was pressed, so writing one does not make its row vanish. */
  const [picked, setOnly] = useState<ReadonlySet<string> | null>(null);
  const [coveredOpen, setCoveredOpen] = useState(false);
  const [notNeededOpen, setNotNeededOpen] = useState(false);
  const isChecked = (i: ShoppingItem) => queue[i.id]?.checked ?? i.checked;
  const items = list.data ? withTicks(list.data.items, isChecked) : null;
  const inCart = (rows: ShoppingItem[]) => rows.length > 0 && rows.every(isChecked);
  const aisles = useAisles(items && groupByDepartment(items.filter((i) => i.state === "needed")).filter((g) => inCart(g.items)).map((g) => g.department));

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
  const patchItem = useMutation({
    mutationFn: ({ item, patch }: { item: ShoppingItem; patch: Omit<ItemPatch, "expectedVersion"> }) =>
      api<ShoppingItem>(`/shopping-lists/${listId}/items/${item.id}`, { method: "PATCH", body: { ...patch, expectedVersion: item.version } }),
    onSuccess: (item, { patch }) => {
      qc.setQueryData<ShoppingList>(queryKeys.list(listId), (old) => (old ? { ...old, items: old.items.map((i) => (i.id === item.id ? item : i)) } : old));
      // What there is to buy has changed, and the totals are the server's.
      if (patch.pantryAnswer) void list.refetch();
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
    onSuccess: () => void list.refetch(),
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
  // The same recipe for two meals is one: every row would say the same.
  const multi = l.recipeTitles.length > 1;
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
  const notNeeded = shown.filter((i) => i.state === "not_needed" && !isAtHome(i));
  const countOf = (items: ShoppingItem[]) => {
    const here = items.filter((i) => inList.has(i.id));
    return here.length > 0 ? `${here.filter(isChecked).length}/${here.length}` : null;
  };
  const groups = groupByDepartment(shown.filter((i) => i.state === "needed"));
  // A row that asks something (a notice, «C'è?», «Controlla») keeps its aisle open: closed, nobody would see it.
  const asks = (g: Aisle) =>
    g.items.some((i) => notices.some((n) => n.itemId === i.id) || (inList.has(i.id) && (asksPantry(i, isChecked(i)) || (i.toCheck && i.state === "needed"))));
  const isOpen = (g: Aisle) => only !== null || aisles.isOpen(g.department) || asks(g);
  const anyOpen = groups.some((g) => aisles.isOpen(g.department));
  // One source for every price: said once under the list, with its licence, instead of in each row.
  const credits = needed.flatMap((i) => (i.content?.product ? [i.content.product.attribution ?? null] : []));
  const sharedCredit = credits.length > 0 && credits.every((c) => c && c.providerKey === credits[0]!.providerKey) ? credits[0]! : null;
  const goneRow = (n: TickNotice) => <GoneRow key={n.itemId} notice={n} list={l} covered="in dispensa" onDismiss={() => dismiss(n.itemId)} />;
  const neverSeen = notices.filter((n) => !n.was && !inList.has(n.itemId));
  const row = (i: ShoppingItem) => {
    const n = notices.find((x) => x.itemId === i.id);
    if (n && !inList.has(i.id)) return goneRow(n);
    return (
      <ItemRow
        key={i.id}
        item={i}
        checked={isChecked(i)}
        pending={i.id in queue}
        showRecipes={multi}
        house={house !== null}
        productsOf={l.context.salesContextId && l.context.storeUsable && i.content && !sharesPackage(i.content, l.items) ? listId : null}
        busy={deleteItem.isPending && deleteItem.variables?.id === i.id}
        onCheck={(v) => check(i, v)}
        onPatch={patchRow(i)}
        onDelete={i.origin !== "recipe" || i.state === "not_needed" ? () => deleteItem.mutate(i) : null}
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
        <Button variant="secondary" aria-expanded={panel === "add"} onClick={() => toggle("add")}>
          Aggiungi a mano
        </Button>
        <Button variant="secondary" aria-expanded={panel === "more"} aria-controls="list-more" onClick={() => toggle("more")}>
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
      {panel === "add" ? (
        <div className={styles.panel}>
          <AddManual list={l} />
        </div>
      ) : null}
      {/* Everything that is not the food (docs/decisions.md, «La lista: prima il cibo»). Closed it stays mounted: the copy
          keeps its idempotency key, so a retry never copies twice. */}
      <div id="list-more" className={styles.panel} hidden={panel !== "more"}>
        {needed.length > 0 ? (
          <div className="fill-rows" style={{ "--side-by-side": "26rem" } as CSSProperties}>
            <Button
              variant="secondary"
              aria-haspopup="dialog"
              onClick={(e) => {
                // Safari doesn't focus a pressed button, and the window gives the focus back to what had it.
                e.currentTarget.focus();
                setScanning(true);
              }}
            >
              <Icon as={ScanBarcode} /> Spunta con il codice
            </Button>
            {groups.length > 1 && only === null ? (
              <Button variant="secondary" onClick={() => aisles.set(groups.map((g) => g.department), !anyOpen)}>
                {anyOpen ? "Chiudi tutti i reparti" : "Apri tutti i reparti"}
              </Button>
            ) : null}
            {/* Bought without ticking: the panel asks what. */}
            {toAdd.length > 0 && !shopped ? (
              <Button variant="secondary" aria-expanded={buying} onClick={toggleBuying}>
                Aggiungi gli acquisti alla dispensa
              </Button>
            ) : null}
          </div>
        ) : null}
        <div>
          <Disclosure
            heading="h2"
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
          <Disclosure heading="h2" title="Gestisci lista" hint="Copia, stampa, archivia">
            {house ? <p className={f.hint}>Tutti in casa la vedono, la spuntano e la cambiano. Si aggiorna da sola mentre è aperta.</p> : null}
            <div className={styles.manageActions}>
              <Button variant="secondary" onClick={() => void copy()}>
                Copia testo
              </Button>
              <Button variant="secondary" onClick={() => window.print()}>
                Stampa
              </Button>
              <Button variant="secondary" onClick={() => patchList.mutate({ status: l.status === "active" ? "archived" : "active" })} disabled={patchList.isPending}>
                {l.status === "active" ? "Archivia" : "Riattiva"}
              </Button>
              {l.canDelete ? (
                <Button
                  variant="danger"
                  disabled={remove.isPending}
                  onClick={() => {
                    if (window.confirm(`Eliminare la lista «${l.name}»${house ? ` per tutta ${houseLabel(house.houseName)}` : ""}? Non si può annullare.`)) remove.mutate();
                  }}
                >
                  Elimina
                </Button>
              ) : null}
              {house ? (
                <ButtonLink variant="secondary" to={`/casa/${house.houseId}`}>
                  Apri {houseLabel(house.houseName)}
                </ButtonLink>
              ) : null}
            </div>
            {copied ? (
              <p className={f.hint} role="status">
                {copied}
              </p>
            ) : null}
            {house && !l.canDelete ? <p className={f.hint}>Una lista di casa la elimina per sempre chi gestisce la casa o chi l'ha creata: tu puoi archiviarla.</p> : null}
            {house ? <CopyToMine kind="list" id={l.id} name={l.name} /> : <MoveToHouse kind="list" id={l.id} name={l.name} storeName={l.context.storeName} />}
          </Disclosure>
        </div>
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
      {needed.length === 0 ? <p className={styles.allSet}>Non manca niente: hai già tutto quello che serve.</p> : null}
      {/* One card per aisle: all open, closed by pressing its whole header or by finishing it. Printed open. */}
      <Aisles groups={groups} single={only !== null}>
        {(g) => {
          const rows = g.items.filter((i) => inList.has(i.id));
          return (
            <div key={g.department} data-aisle={g.department} hidden={only !== null && !g.items.some((i) => only.has(i.id))}>
              <Disclosure
                look="box"
                heading="h2"
                printOpen
                className={styles.aisle}
                title={g.label}
                aside={[countOf(rows), only ? null : departmentCost(rows)].filter(Boolean).join(DOT)}
                open={isOpen(g)}
                onOpenChange={(o) => aisles.set([g.department], o)}
              >
                <ul className={styles.items}>{g.items.map(row)}</ul>
              </Disclosure>
            </div>
          );
        }}
      </Aisles>
      {sharedCredit ? (
        <p className={styles.listCredit}>
          <PriceCredit attribution={sharedCredit} prefix="Prezzi da " />
        </p>
      ) : null}

      <div className={styles.after} hidden={only !== null}>
        <AtHomeRows items={atHome} busy={false} onPatch={patchRow} />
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
            <ul className={styles.items}>{notNeeded.map(row)}</ul>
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
