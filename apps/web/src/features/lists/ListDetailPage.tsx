import { type Department, type ItemPatch, type ShoppingItem, type ShoppingList } from "@boh/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router";
import { Button } from "../../components/ui/Button.tsx";
import { ConnectionBanner } from "../../components/ui/Controls.tsx";
import { Icon } from "../../components/ui/Icon.tsx";
import { Badge, PageHeader } from "../../components/ui/Page.tsx";
import { Select } from "../../components/ui/Select.tsx";
import { ErrorState, Loading } from "../../components/ui/Status.tsx";
import { api, ApiError, newIdempotencyKey } from "../../lib/api.ts";
import { useOnline } from "../../lib/online.ts";
import { listQuery, meQuery, queryKeys } from "../../lib/queries.ts";
import { DOT, cap } from "../../lib/text.ts";
import { NotFoundPage } from "../misc/NotFoundPage.tsx";
import f from "../forms.module.css";
import { euro, observedLabel } from "../pricing/format.ts";
import { CalendarChanged, NotInShopping } from "./FromCalendar.tsx";
import { ItemRow } from "./ItemRow.tsx";
import { type PendingAdd, RecipesEditor } from "./RecipesEditor.tsx";
import { amountChangedText, DEPARTMENT_OPTIONS, groupByDepartment, listAsText } from "./text.ts";
import styles from "./lists.module.css";
import { AccountOnly, GATES } from "../account/AccountGate.tsx";
import { authorLabel, houseKeys, housePoll, LIST_NOTICES, LIST_POLL_MS } from "../houses/data.ts";
import { CopyToMine, MoveToHouse } from "../houses/MoveCopy.tsx";
import { type CheckConflict, useChecks } from "./useChecks.ts";
import { canAddToPantry, PurchasesPanel, purchasesMessage } from "./PurchasesPanel.tsx";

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
          Aggiungi a mano
        </label>
        <input id={ids.name} className={f.input} value={name} maxLength={300} placeholder="es. tovaglioli" onChange={(e) => setName(e.target.value)} />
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

function ListDetailPageContent() {
  const { listId = "" } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const me = useQuery(meQuery);
  // A house list follows the others every 4 s while the tab is visible (§10.2); a personal one does not.
  const list = useQuery({ ...listQuery(listId), refetchInterval: housePoll(LIST_POLL_MS), refetchIntervalInBackground: false, refetchOnWindowFocus: true });
  const { queue, check, error: checkError, conflicts, reapply, dismiss, forget } = useChecks(list.data, me.data?.principalId ?? null, listId);
  const notFound = list.error instanceof ApiError && (list.error.status === 404 || list.error.status === 401);
  useEffect(() => {
    // Left the house, or the list is gone: its queued ticks have nowhere to go (A.6).
    if (notFound) forget();
  }, [notFound, forget]);
  const [copied, setCopied] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [managing, setManaging] = useState(false);
  const [name, setName] = useState("");
  const [buying, setBuying] = useState(false);
  const [bought, setBought] = useState<{ text: string; pantryId: string } | null>(null);
  const boughtRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (bought) boughtRef.current?.focus();
  }, [bought]);
  const pendingAdd = (location.state as { add?: PendingAdd } | null)?.add ?? null;

  const patchList = useMutation({
    mutationFn: (body: { name?: string; status?: "active" | "archived" }) =>
      api<ShoppingList>(`/shopping-lists/${listId}`, { method: "PATCH", body: { ...body, expectedVersion: list.data!.version } }),
    onSuccess: (next) => {
      qc.setQueryData(queryKeys.list(listId), next);
      void qc.invalidateQueries({ queryKey: queryKeys.lists, exact: true });
      if (next.owner.kind === "house") void qc.invalidateQueries({ queryKey: houseKeys.lists(next.owner.houseId) });
      setRenaming(false);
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
    onSuccess: (item) =>
      qc.setQueryData<ShoppingList>(queryKeys.list(listId), (old) => (old ? { ...old, items: old.items.map((i) => (i.id === item.id ? item : i)) } : old)),
    onError: (err) => {
      if (err instanceof ApiError && err.status === 409) void list.refetch();
    },
  });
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
  const l = list.data;
  const isChecked = (i: ShoppingItem) => queue[i.id]?.checked ?? i.checked;
  const needed = l.items.filter((i) => i.state === "needed");
  const notNeeded = l.items.filter((i) => i.state === "not_needed");
  const done = needed.filter(isChecked).length;
  const pct = needed.length ? Math.round((done / needed.length) * 100) : 0;
  const pendingCount = Object.keys(queue).length;
  const house = l.owner.kind === "house" ? l.owner : null;
  const multi = l.selections.length > 1;
  // «Aggiungi gli acquisti alla dispensa» (frigo.md §4.1): the main action once something is in the cart.
  const toAdd = l.items.filter(canAddToPantry);
  const shopped = toAdd.some(isChecked);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(listAsText(l));
      setCopied("Lista copiata: incollala dove vuoi.");
    } catch {
      setCopied("Non riusciamo a copiare da qui: seleziona il testo a mano o usa «Stampa».");
    }
  };

  const row = (i: ShoppingItem) => (
    <ItemRow
      key={i.id}
      item={i}
      checked={isChecked(i)}
      pending={i.id in queue}
      showRecipes={multi}
      busy={deleteItem.isPending && deleteItem.variables?.id === i.id}
      onCheck={(v) => check(i, v)}
      onPatch={(patch) => patchItem.mutateAsync({ item: i, patch })}
      onDelete={i.origin !== "recipe" || i.state === "not_needed" ? () => deleteItem.mutate(i) : null}
    />
  );

  return (
    <article className={styles.detail}>
      <PageHeader
        title={l.name}
        lead={
          <>
            {l.context.storeName ? `Prezzi di ${l.context.storeName}` : "Nessun negozio: quantità senza prezzi"}
            {DOT}
            {l.context.pantryName ? `dispensa «${l.context.pantryName}»` : "senza dispensa"}
            {DOT}calcolata il {observedLabel(l.context.computedAt, "instant")}
          </>
        }
      >
        <div className={styles.headBadges}>
          {l.context.dataMode === "demo" ? <Badge tone="demo">Prezzi demo</Badge> : null}
          {l.status === "archived" ? <Badge>Archiviata</Badge> : null}
        </div>
      </PageHeader>
      {house ? (
        <p className={styles.ownerLine}>
          Lista di <Link to={`/casa/${house.houseId}`}>{house.houseName}</Link>: tutti in casa la vedono, la spuntano e la cambiano. Si aggiorna da sola mentre è aperta.
        </p>
      ) : null}
      <ConnectionBanner pending={pendingCount} />
      {l.notice ? (
        <p className={styles.listNotice} role="status">
          {LIST_NOTICES[l.notice]}
        </p>
      ) : null}
      <CalendarChanged list={l} />
      {conflicts.map((c) => (
        <ConflictNotice key={c.itemId} conflict={c} item={l.items.find((i) => i.id === c.itemId)} onReapply={() => reapply(c)} onDismiss={() => dismiss(c.itemId)} />
      ))}

      <section className={styles.totals} aria-label="Riepilogo">
        <div>
          <p className={styles.totalLabel}>Da spendere</p>
          <p className={styles.totalValue}>
            {l.totals.knownCents === null ? "—" : euro(l.totals.knownCents)}
            {l.totals.knownCents !== null && !l.totals.complete ? <span className={styles.totalPlus}> + ?</span> : null}
          </p>
          <p className={styles.totalNote}>
            {l.totals.knownCents === null
              ? "Scegli un negozio per vedere i prezzi."
              : l.totals.complete
                ? "Confezioni intere, solo quello che manca."
                : `${l.totals.undeterminedRows === 1 ? "1 riga" : `${l.totals.undeterminedRows} righe`} senza prezzo: il totale non è completo.`}
          </p>
        </div>
        <div className={styles.totalProgress}>
          <p className={styles.totalLabel}>Nel carrello</p>
          <p className={styles.totalValue}>
            {done}
            <span className={styles.totalPlus}>/{needed.length}</span>
          </p>
          <span className={styles.progress} role="progressbar" aria-valuemin={0} aria-valuemax={needed.length} aria-valuenow={done} aria-label="Righe prese">
            <span style={{ transform: `scaleX(${pct / 100})` }} />
          </span>
        </div>
      </section>

      <div className={styles.toolbar}>
        {toAdd.length > 0 ? (
          <Button
            variant={shopped && !buying ? "primary" : "secondary"}
            aria-expanded={buying}
            onClick={() => {
              setBought(null);
              setBuying((v) => !v);
            }}
          >
            Aggiungi gli acquisti alla dispensa
          </Button>
        ) : null}
        <Button variant="secondary" onClick={() => void copy()}>
          Copia testo
        </Button>
        <Button variant="secondary" onClick={() => window.print()}>
          Stampa
        </Button>
        <Button variant="secondary" aria-expanded={managing} aria-controls="manage-list" onClick={() => setManaging((v) => !v)}>
          Gestisci lista <Icon as={ChevronDown} size={18} className="disclosure-chevron" />
        </Button>
      </div>
      {/* Closed it stays mounted: the copy keeps its idempotency key, so a retry never copies twice. */}
      <div id="manage-list" className={styles.manage} hidden={!managing}>
        <div className={styles.manageActions}>
          <Button
            variant="secondary"
            onClick={() => {
              setName(l.name);
              setRenaming((v) => !v);
            }}
            aria-expanded={renaming}
          >
            Rinomina
          </Button>
          <Button variant="secondary" onClick={() => patchList.mutate({ status: l.status === "active" ? "archived" : "active" })} disabled={patchList.isPending}>
            {l.status === "active" ? "Archivia" : "Riattiva"}
          </Button>
          {l.canDelete ? (
            <Button
              variant="danger"
              disabled={remove.isPending}
              onClick={() => {
                if (window.confirm(`Eliminare la lista «${l.name}»${house ? ` per tutta ${house.houseName}` : ""}? Non si può annullare.`)) remove.mutate();
              }}
            >
              Elimina
            </Button>
          ) : null}
        </div>
        {house && !l.canDelete ? <p className={f.hint}>Una lista di casa la elimina per sempre chi gestisce la casa o chi l'ha creata: tu puoi archiviarla.</p> : null}
        {house ? <CopyToMine kind="list" id={l.id} name={l.name} /> : <MoveToHouse kind="list" id={l.id} name={l.name} storeName={l.context.storeName} />}
      </div>
      {copied ? (
        <p className={f.hint} role="status">
          {copied}
        </p>
      ) : null}
      {buying ? (
        <PurchasesPanel
          list={l}
          isChecked={isChecked}
          onClose={() => setBuying(false)}
          onDone={(r, pantryName) => {
            setBuying(false);
            setBought({ text: purchasesMessage(r, r.list, pantryName), pantryId: r.pantryId });
          }}
        />
      ) : null}
      {bought ? (
        // The panel that had the focus is gone: the answer takes it, so it is read and the link is near.
        <p className={styles.bought} role="status" tabIndex={-1} ref={boughtRef}>
          {bought.text} <Link to={`/dispense/${bought.pantryId}`}>Apri la dispensa</Link>
        </p>
      ) : null}
      {renaming ? (
        <form
          className={styles.addForm}
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) patchList.mutate({ name: name.trim() });
          }}
        >
          <div className={f.field}>
            <label htmlFor="list-name" className={f.label}>
              Nome della lista
            </label>
            <input id="list-name" className={f.input} value={name} maxLength={300} onChange={(e) => setName(e.target.value)} autoFocus />
          </div>
          <Button type="submit" disabled={!name.trim() || patchList.isPending}>
            Salva
          </Button>
        </form>
      ) : null}
      {patchList.isError ? (
        <p className={f.error} role="alert">
          {(patchList.error as Error).message}
        </p>
      ) : null}
      {checkError || deleteItem.isError ? (
        <p className={f.error} role="alert">
          {checkError ?? (deleteItem.error as Error).message}
        </p>
      ) : null}

      <div className={styles.columns}>
        <div className={styles.itemsCol}>
          {needed.length === 0 ? (
            <p className={styles.allSet}>Non manca niente: hai già tutto quello che serve.</p>
          ) : (
            groupByDepartment(needed).map((g) => (
              <section key={g.department} className={styles.department} aria-labelledby={`dep-${g.department}`}>
                <h2 id={`dep-${g.department}`} className={styles.departmentTitle}>
                  {g.label}
                  <span className={styles.departmentCount}>
                    {g.items.filter(isChecked).length}/{g.items.length}
                  </span>
                </h2>
                <ul className={styles.items}>{g.items.map(row)}</ul>
              </section>
            ))
          )}

          {l.coveredByPantry.length > 0 ? (
            <p className={styles.covered}>
              <strong>Già in dispensa:</strong> {l.coveredByPantry.map(cap).join(", ")}.
            </p>
          ) : null}

          <NotInShopping list={l} />

          {notNeeded.length > 0 ? (
            <section className={styles.department} aria-labelledby="not-needed">
              <h2 id="not-needed" className={styles.departmentTitle}>
                Già acquistato, non più necessario
              </h2>
              <p className={f.hint}>Le hai prese prima dell'ultimo aggiornamento: restano qui, puoi toglierle quando vuoi.</p>
              <ul className={styles.items}>{notNeeded.map(row)}</ul>
            </section>
          ) : null}

          <AddManual list={l} />
        </div>

        <aside className={styles.sideCol}>
          <RecipesEditor
            list={l}
            pendingAdd={pendingAdd}
            onAddConsumed={() => void navigate(location.pathname, { replace: true, state: null, preventScrollReset: true })}
          />
        </aside>
      </div>
    </article>
  );
}

/**
 * A queued tick the server did not apply (§10.3): somebody else changed it while
 * this person was offline. Online the last tick wins; from offline, whoever was
 * online wins, and the page says so instead of losing the tick in silence. The same for a tick on
 * an amount that changed meanwhile: the person says whether what they have is enough.
 */
function ConflictNotice({ conflict, item, onReapply, onDismiss }: { conflict: CheckConflict; item: ShoppingItem | undefined; onReapply: () => void; onDismiss: () => void }) {
  const name = cap(item?.name ?? conflict.name);
  const now = item?.checked ?? !conflict.wanted;
  const text = conflict.amount
    ? amountChangedText(name, conflict.amount.seen, conflict.amount.now)
    : item?.checkedBy
      ? `Mentre eri senza rete ${authorLabel(item.checkedBy)} ha ${now ? `spuntato «${name}»` : `tolto la spunta a «${name}»`}: abbiamo tenuto la sua.`
      : `Mentre eri senza rete la spunta di «${name}» è cambiata altrove: abbiamo tenuto quella.`;
  return (
    <div className={styles.conflict} role="alert">
      <p>{text}</p>
      <div className={f.actions}>
        {now !== conflict.wanted ? (
          <Button variant="secondary" onClick={onReapply}>
            {conflict.wanted ? "Spunta di nuovo" : "Togli di nuovo la spunta"}
          </Button>
        ) : null}
        <Button variant="secondary" onClick={onDismiss}>
          Va bene
        </Button>
      </div>
    </div>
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
