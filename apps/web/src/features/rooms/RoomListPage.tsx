import { type Department, type ItemCheck, type ItemPatch, type ShoppingItem, type ShoppingList } from "@boh/contracts";
import { isAtHome, seenOf } from "@boh/domain";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ScanBarcode } from "lucide-react";
import { type CSSProperties, useCallback, useEffect, useId, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router";
import { Button, ButtonLink } from "../../components/ui/Button.tsx";
import { ConnectionBanner } from "../../components/ui/Controls.tsx";
import { Icon } from "../../components/ui/Icon.tsx";
import { Badge, PageHeader } from "../../components/ui/Page.tsx";
import { Select } from "../../components/ui/Select.tsx";
import { ErrorState, Loading } from "../../components/ui/Status.tsx";
import { api, ApiError, newIdempotencyKey } from "../../lib/api.ts";
import { useOnline } from "../../lib/online.ts";
import { queryKeys } from "../../lib/queries.ts";
import { cap } from "../../lib/text.ts";
import { ItemRow } from "../lists/ItemRow.tsx";
import { AtHomeRows, useFollowAnswered } from "../lists/PantryCheck.tsx";
import { ScanToCheck } from "../lists/ScanToCheck.tsx";
import { DEPARTMENT_OPTIONS, groupByDepartment, listAsText, listTotal, withTicks } from "../lists/text.ts";
import { GoneRow, RowNotice } from "../lists/TickNotice.tsx";
import { amountConflict, failedText, isSayable, type Place, placeOf, type Refusal, type TickNotice, withGoneRows, withNotice, withoutNotice, withRead } from "../lists/tickNotices.ts";
import { NotFoundPage } from "../misc/NotFoundPage.tsx";
import { useAccess } from "../account/account.ts";
import f from "../forms.module.css";
import ls from "../lists/lists.module.css";
import { roomKeys, roomListQuery, roomQuery, roomTitle } from "./data.ts";
import { useAnnouncer } from "./hooks.ts";
import styles from "./rooms.module.css";

/**
 * The room's shared list (spec §15.4): everyone ticks rows and adds notes or
 * manual rows; the structure stays with the host. Every row has its own
 * version, so two people ticking different rows never block each other.
 */
function useRoomChecks(roomId: string, list: ShoppingList | undefined) {
  const qc = useQueryClient();
  const online = useOnline();
  const [pending, setPending] = useState<Record<string, ItemCheck>>({});
  const [notices, setNotices] = useState<TickNotice[]>([]);
  const inFlight = useRef(new Set<string>());
  // The last wish for each row, ahead of React's next render.
  const wish = useRef<Record<string, ItemCheck>>({});
  // Where each row was when it was touched: a poll may take it away before the answer comes.
  const touched = useRef(new Map<string, Place | null>());
  const send = useCallback(
    async (itemId: string, wanted: ItemCheck) => {
      if (!list || inFlight.current.has(itemId)) return;
      inFlight.current.add(itemId);
      try {
        const item = await api<ShoppingItem>(`/rooms/${roomId}/list/items/${itemId}/check`, { method: "PUT", body: wanted });
        qc.setQueryData<ShoppingList>(roomKeys.list(roomId), (old) => (old ? { ...old, items: old.items.map((i) => (i.id === item.id ? item : i)) } : old));
        setPending((p) => {
          if (p[itemId]?.checked !== wanted.checked) return p;
          const { [itemId]: _, ...rest } = p;
          return rest;
        });
      } catch (err) {
        const amount = amountConflict(err, wanted.seen);
        const refused = (why: Refusal) => {
          const was = placeOf(qc.getQueryData<ShoppingList>(roomKeys.list(roomId)), itemId) ?? touched.current.get(itemId) ?? null;
          const notice: TickNotice = { itemId, wanted: wanted.checked, was, ...why };
          setPending(({ [itemId]: _, ...rest }) => rest);
          setNotices((all) => withNotice(all, notice));
          void qc.invalidateQueries({ queryKey: roomKeys.list(roomId) }).then(() => setNotices((all) => withRead(all, notice)));
        };
        if (amount && wish.current[itemId] !== wanted) {
          // Changed again while it travelled: what the person wants now is still to send, at once.
          setPending((p) => ({ ...p }));
        } else if (amount) {
          refused({ amount });
        } else if (err instanceof ApiError && err.status === 404) {
          refused({ gone: true });
        } else if (!(err instanceof ApiError && err.code === "NETWORK")) {
          refused({ failed: failedText(err) });
        }
      } finally {
        inFlight.current.delete(itemId);
      }
    },
    [list, qc, roomId],
  );
  const check = (item: ShoppingItem, checked: boolean) => {
    // The amount on screen: the row may ask for another one by the time this arrives (issue #130).
    const wanted: ItemCheck = checked ? { checked, seen: seenOf(item) } : { checked };
    setNotices((all) => withoutNotice(all, item.id));
    touched.current.set(item.id, placeOf(list, item.id));
    wish.current[item.id] = wanted;
    setPending((p) => ({ ...p, [item.id]: wanted }));
    if (online) void send(item.id, wanted);
  };
  useEffect(() => {
    if (!online) return;
    for (const [id, wanted] of Object.entries(pending)) if (!inFlight.current.has(id)) void send(id, wanted);
  }, [online, pending, send]);
  const dismiss = (itemId: string) => setNotices((all) => withoutNotice(all, itemId));
  return { pending, check, notices, dismiss };
}

function AddRow({ roomId }: { roomId: string }) {
  const qc = useQueryClient();
  const online = useOnline();
  const [name, setName] = useState("");
  const [qty, setQty] = useState("");
  const [department, setDepartment] = useState<Department>("altro");
  const key = useRef(newIdempotencyKey());
  const ids = { name: useId(), qty: useId() };
  const add = useMutation({
    mutationFn: () =>
      api<ShoppingList>(`/rooms/${roomId}/list/items`, { method: "POST", body: { name: name.trim(), quantityText: qty.trim() || null, department }, idempotencyKey: key.current }),
    onSuccess: (next) => {
      qc.setQueryData(roomKeys.list(roomId), next);
      key.current = newIdempotencyKey();
      setName("");
      setQty("");
      document.getElementById(ids.name)?.focus();
    },
  });
  return (
    <form
      className={`${ls.addForm} ${ls.manualForm}`}
      onSubmit={(e) => {
        e.preventDefault();
        if (name.trim()) add.mutate();
      }}
    >
      <div className={f.field}>
        <label htmlFor={ids.name} className={f.label}>
          Aggiungi a mano
        </label>
        <input id={ids.name} className={f.input} value={name} maxLength={300} placeholder="es. vino, tovaglioli" onChange={(e) => setName(e.target.value)} />
      </div>
      <div className={`${f.field} ${ls.narrow}`}>
        <label htmlFor={ids.qty} className={f.label}>
          Quanto
        </label>
        <input id={ids.qty} className={f.input} value={qty} maxLength={40} placeholder="es. 2 bottiglie" onChange={(e) => setQty(e.target.value)} />
      </div>
      <Select label="Reparto" value={department} onChange={(v) => setDepartment(v as Department)} options={DEPARTMENT_OPTIONS} className={ls.narrow} />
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

export function RoomListPage() {
  const { roomId = "" } = useParams();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const room = useQuery(roomQuery(roomId));
  const list = useQuery(roomListQuery(roomId));
  const { pending, check, notices, dismiss } = useRoomChecks(roomId, list.data);
  const [scanning, setScanning] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const copyKey = useRef(newIdempotencyKey());
  const isHost = room.data?.me.role === "host";
  const access = useAccess();
  // Said only of a room that was read: while it is not known, it is neither open nor closed.
  const finished = room.data ? room.data.state === "closed" || room.data.state === "expired" : false;
  const open = room.data ? !finished : false;
  const [announcement, say] = useAnnouncer();
  // A room that closes or runs out while someone is looking: the page changes under them, so it is said.
  const state = useRef({ id: room.data?.id, state: room.data?.state });
  useEffect(() => {
    const was = state.current;
    state.current = { id: room.data?.id, state: room.data?.state };
    if (was.state && room.data && was.id === room.data.id && was.state !== room.data.state && finished) say(`${room.data.state === "expired" ? "La stanza è scaduta" : "La stanza è stata chiusa"}: la lista non si può più cambiare, solo leggere e copiare.`);
  }, [room.data, finished, say]);

  const patchItem = useMutation({
    mutationFn: ({ item, patch }: { item: ShoppingItem; patch: Omit<ItemPatch, "expectedVersion"> }) =>
      api<ShoppingItem>(`/rooms/${roomId}/list/items/${item.id}`, { method: "PATCH", body: { ...patch, expectedVersion: item.version } }),
    onSuccess: (item, { patch }) => {
      qc.setQueryData<ShoppingList>(roomKeys.list(roomId), (old) => (old ? { ...old, items: old.items.map((i) => (i.id === item.id ? item : i)) } : old));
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
    mutationFn: (item: ShoppingItem) => api(`/rooms/${roomId}/list/items/${item.id}`, { method: "DELETE" }),
    onSuccess: () => void list.refetch(),
  });
  const copyPrivate = useMutation({
    mutationFn: () => api<{ listId: string }>(`/rooms/${roomId}/list/copy`, { method: "POST", idempotencyKey: copyKey.current }),
    onSuccess: (out) => {
      void qc.invalidateQueries({ queryKey: queryKeys.lists });
      void navigate(`/liste/${out.listId}`);
    },
  });

  if (list.isPending || room.isPending) return <Loading />;
  // Without the room we don't know whether it is open: say so, never treat it as closed.
  if (room.isError && !room.data) {
    if (room.error instanceof ApiError && (room.error.status === 404 || room.error.status === 401)) return <NotFoundPage />;
    return (
      <ErrorState
        error={room.error}
        onRetry={() => {
          void room.refetch();
          if (list.isError) void list.refetch();
        }}
      />
    );
  }
  if (list.isError && !list.data) {
    if (list.error instanceof ApiError && (list.error.status === 404 || list.error.status === 401)) {
      if (room.data)
        return (
          <>
            <PageHeader title="Ancora nessuna lista" lead="La lista condivisa nasce quando si sceglie un piatto (o la ruota decide e l'host lo aggiunge)." />
            <ButtonLink to={`/gruppi/${roomId}`}>Torna alla stanza</ButtonLink>
          </>
        );
      return <NotFoundPage />;
    }
    return <ErrorState error={list.error} onRetry={() => void list.refetch()} />;
  }
  const isChecked = (i: ShoppingItem) => (pending[i.id]?.checked ?? i.checked);
  const l = { ...list.data!, items: withTicks(list.data!.items, isChecked) };
  const needed = l.items.filter((i) => i.state === "needed");
  const total = listTotal(l.totals);
  const done = needed.filter(isChecked).length;
  const pct = needed.length ? Math.round((done / needed.length) * 100) : 0;
  const multi = l.selections.length > 1;
  // Looking a code up needs an account; ticking by hand does not.
  const canScan = open && access === "account" && needed.length > 0;

  const copyText = async () => {
    try {
      await navigator.clipboard.writeText(listAsText(l));
      setCopied("Lista copiata: incollala dove vuoi.");
    } catch {
      setCopied("Non riusciamo a copiare da qui: seleziona il testo a mano.");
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
  // The room itself is gone: that is about the page, not about a row.
  const roomGone = list.error instanceof ApiError && list.error.status === 404;
  const tickError = roomGone && notices.some((n) => n.gone) ? (list.error as ApiError).message : null;
  const row = (i: ShoppingItem) => {
    const n = notices.find((x) => x.itemId === i.id);
    if (n && !inList.has(i.id)) return <GoneRow key={i.id} notice={n} list={l} covered="a disposizione" onDismiss={() => dismiss(i.id)} />;
    return (
      <ItemRow
        key={i.id}
        item={i}
        checked={isChecked(i)}
        pending={i.id in pending}
        showRecipes={multi}
        busy={(deleteItem.isPending && deleteItem.variables?.id === i.id) || !open}
        canEditDepartment={isHost}
        locked={!open}
        shared
        onCheck={(v) => check(i, v)}
        onPatch={patchRow(i)}
        onDelete={isHost && open && (i.origin === "manual" || i.state === "not_needed") ? () => deleteItem.mutate(i) : null}
        notice={n && isSayable(n) && !(n.gone && roomGone) ? <RowNotice notice={n} item={i} onReapply={open ? () => check(i, n.wanted) : null} onDismiss={() => dismiss(i.id)} /> : null}
      />
    );
  };

  return (
    <article className={ls.detail}>
      <p className={styles.back}>
        <ButtonLink to={`/gruppi/${roomId}`} variant="secondary">
          {room.data ? `Torna a «${roomTitle(room.data)}»` : "Torna alla stanza"}
        </ButtonLink>
      </p>
      <PageHeader
        title="La spesa di tutti"
        lead={
          <>
            {l.selections.map((s) => s.title).join(", ") || "Righe aggiunte a mano"}
            {l.context.storeName ? ` · prezzi di ${l.context.storeName}` : " · senza prezzi"}
          </>
        }
      >
        <div className={ls.headBadges}>
          {l.context.dataMode === "demo" ? <Badge tone="demo">Prezzi demo</Badge> : null}
          <Badge>Condivisa con la stanza</Badge>
        </div>
      </PageHeader>
      <p className="visually-hidden" role="status" aria-live="polite">
        {announcement}
      </p>
      <ConnectionBanner pending={Object.keys(pending).length} />
      {list.isError ? (
        <p className={styles.syncWarning} role="status">
          Non riusciamo ad aggiornare la lista: le spunte degli altri potrebbero arrivare in ritardo.
        </p>
      ) : null}

      <section className={ls.totals} aria-label="Riepilogo">
        <div>
          <p className={ls.totalLabel}>Da spendere</p>
          <p className={ls.totalValue}>
            {total.amount ?? "—"}
            {total.amount && total.open ? <span className={ls.totalPlus}> + ?</span> : null}
          </p>
        </div>
        <div className={ls.totalProgress}>
          <p className={ls.totalLabel}>Nel carrello</p>
          <p className={ls.totalValue}>
            {done}
            <span className={ls.totalPlus}>/{needed.length}</span>
          </p>
          <span className={ls.progress} role="progressbar" aria-valuemin={0} aria-valuemax={needed.length} aria-valuenow={done} aria-label="Righe prese">
            <span style={{ transform: `scaleX(${pct / 100})` }} />
          </span>
        </div>
      </section>

      <div className={`${ls.toolbar} fill-rows`} style={{ "--side-by-side": canScan ? "28rem" : "21rem" } as CSSProperties}>
        {canScan ? (
          <Button variant="secondary" aria-expanded={scanning} aria-controls={scanning ? "scan-list" : undefined} onClick={() => setScanning((v) => !v)}>
            <Icon as={ScanBarcode} /> Spunta con il codice
          </Button>
        ) : null}
        <Button variant="secondary" onClick={() => void copyText()}>
          Copia testo
        </Button>
        {/* The copy becomes a personal list, and those need an account. */}
        {access === "account" ? (
          <Button variant="secondary" onClick={() => copyPrivate.mutate()} disabled={copyPrivate.isPending}>
            Copia nelle mie liste
          </Button>
        ) : null}
      </div>
      {canScan && scanning ? (
        <ScanToCheck id="scan-list" list={l} path={`/rooms/${roomId}/list`} shared onCheck={(item, checked) => check(item, checked)} onAdded={(next) => qc.setQueryData(roomKeys.list(roomId), next)} />
      ) : null}
      {copied ? (
        <p className={f.hint} role="status">
          {copied}
        </p>
      ) : null}
      {finished ? (
        <p className={styles.listHint}>{room.data?.state === "expired" ? "La stanza è scaduta" : "La stanza è chiusa"}: la lista si può solo leggere e copiare.</p>
      ) : !isHost ? (
        <p className={styles.listHint}>Puoi spuntare, aggiungere righe e scrivere note. Reparti e righe da togliere li gestisce chi ha creato la stanza.</p>
      ) : null}
      {tickError || deleteItem.isError || copyPrivate.isError ? (
        <p className={f.error} role="alert">
          {tickError ?? ((deleteItem.error ?? copyPrivate.error) as Error).message}
        </p>
      ) : null}

      {needed.length === 0 ? <p className={ls.allSet}>Non manca niente.</p> : null}
      {groupByDepartment(shown.filter((i) => i.state === "needed")).map((g) => (
        <section key={g.department} className={ls.department} aria-labelledby={`dep-${g.department}`}>
          <h2 id={`dep-${g.department}`} className={ls.departmentTitle}>
            {g.label}
            <span className={ls.departmentCount}>{countOf(g.items)}</span>
          </h2>
          <ul className={ls.items}>{g.items.map(row)}</ul>
        </section>
      ))}
      {l.coveredByPantry.length > 0 ? (
        <p className={ls.covered}>
          <strong>Già a disposizione:</strong> {l.coveredByPantry.map(cap).join(", ")}.
        </p>
      ) : null}
      <AtHomeRows items={atHome} busy={!open} onPatch={patchRow} />
      {notNeeded.length > 0 ? (
        <section className={ls.department} aria-labelledby="not-needed">
          <h2 id="not-needed" className={ls.departmentTitle}>
            Già acquistato, non più necessario
          </h2>
          <ul className={ls.items}>{notNeeded.map(row)}</ul>
        </section>
      ) : null}
      {open ? <AddRow roomId={roomId} /> : null}
    </article>
  );
}
