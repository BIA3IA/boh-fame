import { type Department, type ItemPatch, type ShoppingItem, type ShoppingList } from "@boh/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router";
import { Button } from "../../components/ui/Button.tsx";
import { ConnectionBanner } from "../../components/ui/Controls.tsx";
import { Badge, PageHeader } from "../../components/ui/Page.tsx";
import { Select } from "../../components/ui/Select.tsx";
import { ErrorState, Loading } from "../../components/ui/Status.tsx";
import { api, ApiError, newIdempotencyKey } from "../../lib/api.ts";
import { useOnline } from "../../lib/online.ts";
import { listQuery, queryKeys } from "../../lib/queries.ts";
import { cap } from "../../lib/text.ts";
import { NotFoundPage } from "../misc/NotFoundPage.tsx";
import f from "../forms.module.css";
import { euro, observedLabel } from "../pricing/format.ts";
import { ItemRow } from "./ItemRow.tsx";
import { type PendingAdd, RecipesEditor } from "./RecipesEditor.tsx";
import { DEPARTMENT_OPTIONS, groupByDepartment, listAsText } from "./text.ts";
import styles from "./lists.module.css";
import { AccountOnly, GATES } from "../account/AccountGate.tsx";

/**
 * Ticks are optimistic but never claimed as saved (spec §15.5): a failed one
 * stays pending on this page and is sent again when the connection returns.
 */
function useChecks(list: ShoppingList | undefined) {
  const qc = useQueryClient();
  const online = useOnline();
  const [pending, setPending] = useState<Record<string, boolean>>({});
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(new Set<string>());

  const send = useCallback(
    async (itemId: string, checked: boolean) => {
      if (!list || inFlight.current.has(itemId)) return;
      inFlight.current.add(itemId);
      try {
        const item = await api<ShoppingItem>(`/shopping-lists/${list.id}/items/${itemId}/check`, { method: "PUT", body: { checked } });
        qc.setQueryData<ShoppingList>(queryKeys.list(list.id), (old) => (old ? { ...old, items: old.items.map((i) => (i.id === item.id ? item : i)) } : old));
        void qc.invalidateQueries({ queryKey: queryKeys.lists, exact: true });
        setPending((p) => {
          if (p[itemId] !== checked) return p; // changed again meanwhile: keep the newer intent
          const { [itemId]: _, ...rest } = p;
          return rest;
        });
      } catch (err) {
        if (!(err instanceof ApiError && err.code === "NETWORK")) {
          setPending(({ [itemId]: _, ...rest }) => rest);
          setError(err instanceof Error ? err.message : "Non siamo riusciti a salvare la spunta.");
        }
      } finally {
        inFlight.current.delete(itemId);
      }
    },
    [list, qc],
  );

  const check = (itemId: string, checked: boolean) => {
    setError(null);
    setPending((p) => ({ ...p, [itemId]: checked }));
    if (online) void send(itemId, checked);
  };

  // Back online (or a retry finished): send what is still pending.
  useEffect(() => {
    if (!online) return;
    for (const [id, checked] of Object.entries(pending)) if (!inFlight.current.has(id)) void send(id, checked);
  }, [online, pending, send]);

  return { pending, check, error };
}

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
      className={styles.addForm}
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
  const list = useQuery(listQuery(listId));
  const { pending, check, error: checkError } = useChecks(list.data);
  const [copied, setCopied] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState("");
  const pendingAdd = (location.state as { add?: PendingAdd } | null)?.add ?? null;

  const patchList = useMutation({
    mutationFn: (body: { name?: string; status?: "active" | "archived" }) =>
      api<ShoppingList>(`/shopping-lists/${listId}`, { method: "PATCH", body: { ...body, expectedVersion: list.data!.version } }),
    onSuccess: (next) => {
      qc.setQueryData(queryKeys.list(listId), next);
      void qc.invalidateQueries({ queryKey: queryKeys.lists, exact: true });
      setRenaming(false);
    },
    onError: (err) => {
      if (err instanceof ApiError && err.status === 409) void list.refetch();
    },
  });
  const remove = useMutation({
    mutationFn: () => api(`/shopping-lists/${listId}`, { method: "DELETE" }),
    onSuccess: () => {
      qc.removeQueries({ queryKey: queryKeys.list(listId) });
      void qc.invalidateQueries({ queryKey: queryKeys.lists, exact: true });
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
  if (list.isError) {
    if (list.error instanceof ApiError && (list.error.status === 404 || list.error.status === 401)) return <NotFoundPage />;
    return <ErrorState error={list.error} onRetry={() => void list.refetch()} />;
  }
  const l = list.data;
  const isChecked = (i: ShoppingItem) => (i.id in pending ? pending[i.id]! : i.checked);
  const needed = l.items.filter((i) => i.state === "needed");
  const notNeeded = l.items.filter((i) => i.state === "not_needed");
  const done = needed.filter(isChecked).length;
  const pct = needed.length ? Math.round((done / needed.length) * 100) : 0;
  const pendingCount = Object.keys(pending).length;
  const multi = l.selections.length > 1;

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
      pending={i.id in pending}
      showRecipes={multi}
      busy={patchItem.isPending || deleteItem.isPending}
      onCheck={(v) => check(i.id, v)}
      onPatch={(patch) => patchItem.mutateAsync({ item: i, patch })}
      onDelete={i.origin === "manual" || i.state === "not_needed" ? () => deleteItem.mutate(i) : null}
    />
  );

  return (
    <article className={styles.detail}>
      <PageHeader
        title={l.name}
        lead={
          <>
            {l.context.storeName ? `Prezzi di ${l.context.storeName}` : "Nessun negozio: quantità senza prezzi"}
            {l.context.pantryName ? ` · dispensa «${l.context.pantryName}»` : " · senza dispensa"} · calcolata il {observedLabel(l.context.computedAt, "instant")}
          </>
        }
      >
        <div className={styles.headBadges}>
          {l.context.dataMode === "demo" ? <Badge tone="demo">Prezzi demo</Badge> : null}
          {l.status === "archived" ? <Badge>Archiviata</Badge> : null}
        </div>
      </PageHeader>
      <ConnectionBanner pending={pendingCount} />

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
            <span style={{ width: `${pct}%` }} />
          </span>
        </div>
      </section>

      <div className={styles.toolbar}>
        <Button variant="secondary" onClick={() => void copy()}>
          Copia testo
        </Button>
        <Button variant="secondary" onClick={() => window.print()}>
          Stampa
        </Button>
        <details className={styles.manage}>
          <summary>Gestisci lista</summary>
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
            <Button
              variant="danger"
              disabled={remove.isPending}
              onClick={() => {
                if (window.confirm(`Eliminare la lista «${l.name}»? Non si può annullare.`)) remove.mutate();
              }}
            >
              Elimina
            </Button>
          </div>
        </details>
      </div>
      {copied ? (
        <p className={f.hint} role="status">
          {copied}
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
      {checkError || patchItem.isError || deleteItem.isError ? (
        <p className={f.error} role="alert">
          {checkError ?? ((patchItem.error ?? deleteItem.error) as Error).message}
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
            onAddConsumed={() => void navigate(location.pathname, { replace: true, state: null })}
          />
        </aside>
      </div>
    </article>
  );
}

/** Needs an account (docs/decisions.md, «Cosa serve l'account»); guests see the sign-in panel. */
export function ListDetailPage() {
  return (
    <AccountOnly title="Lista della spesa" gate={GATES.lists}>
      <ListDetailPageContent />
    </AccountOnly>
  );
}
