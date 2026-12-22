import { type Department, type ItemCheck, type ItemPatch, type ShoppingItem, type ShoppingList } from "@boh/contracts";
import { seenOf } from "@boh/domain";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { Button, ButtonLink } from "../../components/ui/Button.tsx";
import { ConnectionBanner } from "../../components/ui/Controls.tsx";
import { Badge, PageHeader } from "../../components/ui/Page.tsx";
import { Select } from "../../components/ui/Select.tsx";
import { ErrorState, Loading } from "../../components/ui/Status.tsx";
import { api, ApiError, newIdempotencyKey } from "../../lib/api.ts";
import { useOnline } from "../../lib/online.ts";
import { queryKeys } from "../../lib/queries.ts";
import { cap } from "../../lib/text.ts";
import { ItemRow } from "../lists/ItemRow.tsx";
import { amountChangedText, DEPARTMENT_OPTIONS, groupByDepartment, listAsText } from "../lists/text.ts";
import { amountConflict } from "../lists/useChecks.ts";
import { NotFoundPage } from "../misc/NotFoundPage.tsx";
import { useAccess } from "../account/account.ts";
import { euro } from "../pricing/format.ts";
import f from "../forms.module.css";
import ls from "../lists/lists.module.css";
import { roomKeys, roomListQuery, roomQuery, roomTitle } from "./data.ts";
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
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(new Set<string>());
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
        if (amount) {
          const name = list.items.find((i) => i.id === itemId)?.name ?? "una riga";
          void qc.invalidateQueries({ queryKey: roomKeys.list(roomId) });
          // Changed again while it travelled: what the person wants now is still to send.
          setPending((p) => {
            if (p[itemId] !== wanted) return { ...p };
            const { [itemId]: _, ...rest } = p;
            return rest;
          });
          setError(amountChangedText(name, amount.seen, amount.now));
        } else if (!(err instanceof ApiError && err.code === "NETWORK")) {
          setPending(({ [itemId]: _, ...rest }) => rest);
          setError(err instanceof Error ? err.message : "Non siamo riusciti a salvare la spunta.");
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
    setError(null);
    setPending((p) => ({ ...p, [item.id]: wanted }));
    if (online) void send(item.id, wanted);
  };
  useEffect(() => {
    if (!online) return;
    for (const [id, wanted] of Object.entries(pending)) if (!inFlight.current.has(id)) void send(id, wanted);
  }, [online, pending, send]);
  return { pending, check, error };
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
  const { pending, check, error: checkError } = useRoomChecks(roomId, list.data);
  const [copied, setCopied] = useState<string | null>(null);
  const copyKey = useRef(newIdempotencyKey());
  const isHost = room.data?.me.role === "host";
  const access = useAccess();
  const open = room.data ? room.data.state !== "closed" && room.data.state !== "expired" : false;

  const patchItem = useMutation({
    mutationFn: ({ item, patch }: { item: ShoppingItem; patch: Omit<ItemPatch, "expectedVersion"> }) =>
      api<ShoppingItem>(`/rooms/${roomId}/list/items/${item.id}`, { method: "PATCH", body: { ...patch, expectedVersion: item.version } }),
    onSuccess: (item) => qc.setQueryData<ShoppingList>(roomKeys.list(roomId), (old) => (old ? { ...old, items: old.items.map((i) => (i.id === item.id ? item : i)) } : old)),
    onError: (err) => {
      if (err instanceof ApiError && err.status === 409) void list.refetch();
    },
  });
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
  const l = list.data!;
  const isChecked = (i: ShoppingItem) => (pending[i.id]?.checked ?? i.checked);
  const needed = l.items.filter((i) => i.state === "needed");
  const notNeeded = l.items.filter((i) => i.state === "not_needed");
  const done = needed.filter(isChecked).length;
  const pct = needed.length ? Math.round((done / needed.length) * 100) : 0;
  const multi = l.selections.length > 1;

  const copyText = async () => {
    try {
      await navigator.clipboard.writeText(listAsText(l));
      setCopied("Lista copiata: incollala dove vuoi.");
    } catch {
      setCopied("Non riusciamo a copiare da qui: seleziona il testo a mano.");
    }
  };

  const row = (i: ShoppingItem) => (
    <ItemRow
      key={i.id}
      item={i}
      checked={isChecked(i)}
      pending={i.id in pending}
      showRecipes={multi}
      busy={(deleteItem.isPending && deleteItem.variables?.id === i.id) || !open}
      canEditDepartment={isHost}
      onCheck={(v) => (open ? check(i, v) : undefined)}
      onPatch={(patch) => patchItem.mutateAsync({ item: i, patch })}
      onDelete={isHost && open && (i.origin === "manual" || i.state === "not_needed") ? () => deleteItem.mutate(i) : null}
    />
  );

  return (
    <article className={ls.detail}>
      <p className={styles.back}>
        <Link to={`/gruppi/${roomId}`}>{room.data ? `Torna a «${roomTitle(room.data)}»` : "Torna alla stanza"}</Link>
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
            {l.totals.knownCents === null ? "—" : euro(l.totals.knownCents)}
            {l.totals.knownCents !== null && !l.totals.complete ? <span className={ls.totalPlus}> + ?</span> : null}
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

      <div className={ls.toolbar}>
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
      {copied ? (
        <p className={f.hint} role="status">
          {copied}
        </p>
      ) : null}
      {!isHost ? <p className={styles.listHint}>Puoi spuntare, aggiungere righe e scrivere note. Reparti e righe da togliere li gestisce chi ha creato la stanza.</p> : null}
      {checkError || deleteItem.isError || copyPrivate.isError ? (
        <p className={f.error} role="alert">
          {checkError ?? ((deleteItem.error ?? copyPrivate.error) as Error).message}
        </p>
      ) : null}

      {needed.length === 0 ? (
        <p className={ls.allSet}>Non manca niente.</p>
      ) : (
        groupByDepartment(needed).map((g) => (
          <section key={g.department} className={ls.department} aria-labelledby={`dep-${g.department}`}>
            <h2 id={`dep-${g.department}`} className={ls.departmentTitle}>
              {g.label}
              <span className={ls.departmentCount}>
                {g.items.filter(isChecked).length}/{g.items.length}
              </span>
            </h2>
            <ul className={ls.items}>{g.items.map(row)}</ul>
          </section>
        ))
      )}
      {l.coveredByPantry.length > 0 ? (
        <p className={ls.covered}>
          <strong>Già a disposizione:</strong> {l.coveredByPantry.map(cap).join(", ")}.
        </p>
      ) : null}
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
