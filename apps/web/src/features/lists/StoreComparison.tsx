import type { Recalculation, ShoppingList, StoreComparison as Comparison, StoreTotal } from "@boh/contracts";
import { zonedDate } from "@boh/domain";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Button } from "../../components/ui/Button.tsx";
import { Disclosure } from "../../components/ui/Disclosure.tsx";
import { api } from "../../lib/api.ts";
import { queryKeys } from "../../lib/queries.ts";
import { DOT } from "../../lib/text.ts";
import f from "../forms.module.css";
import { euro, observedLabel } from "../pricing/format.ts";
import { contextName } from "../pricing/labels.ts";
import { PriceCredit } from "../pricing/PriceCredit.tsx";
import { fromList, Preview, recipesOf, useApplyRecalculation } from "./RecipesEditor.tsx";
import styles from "./lists.module.css";

const rowsLabel = (n: number) => (n === 1 ? "1 riga" : `${n} righe`);

/** «circa 15,20 € + ?»: like the total of the list, never a figure where there is no price. */
export const storeAmount = (x: StoreTotal): string =>
  x.estimatedCents === null ? "Nessun prezzo" : `${x.exact ? "" : "circa "}${euro(x.estimatedCents)}${x.unpricedRows > 0 ? " + ?" : ""}`;

/** «9 righe su 11 con un prezzo · prezzi dal 12 dic 2026» */
export function storeNote(x: StoreTotal): string {
  const priced = x.rows - x.unpricedRows;
  const rows = x.unpricedRows === 0 ? (x.rows === 1 ? "La riga ha un prezzo" : `Tutte le ${x.rows} righe con un prezzo`) : `${rowsLabel(priced)} su ${x.rows} con un prezzo`;
  if (!x.oldestObservedAt) return rows;
  const old = x.freshness === "stale" ? "prezzi vecchi, " : x.freshness === "mixed" ? "alcuni prezzi vecchi, " : "prezzi ";
  return `${rows}${DOT}${old}dal ${observedLabel(x.oldestObservedAt, "date")}`;
}

/** «Altri negozi» (docs/algoritmi/spesa.md §7.1): read only once opened, it takes a calculation for each store. */
export function StoreComparison({ list }: { list: ShoppingList }) {
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<Recalculation | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const stores = useQuery({
    // A tick or an answer changes what is still to buy without a new version of the list.
    queryKey: [...queryKeys.list(list.id), "stores", list.version, list.items.map((i) => `${i.id}:${i.version}:${i.checked}`).join()],
    queryFn: ({ signal }) => api<Comparison>(`/shopping-lists/${list.id}/stores`, { signal }),
    enabled: open,
    staleTime: 0,
    // At a tick the figures stay until the new ones come: the panel never empties under the finger.
    placeholderData: (before, query) => (query?.queryKey.includes(list.id) ? before : undefined),
  });
  /** The button pressed goes away with the preview: the focus stays in this panel. */
  const close = () => {
    setPreview(null);
    box.current?.focus({ preventScroll: true });
  };
  const choose = useMutation({
    mutationFn: (salesContextId: string) => {
      const now = fromList(list, zonedDate(new Date()));
      return api<Recalculation>(`/shopping-lists/${list.id}/recalculate`, {
        method: "POST",
        body: { recipes: recipesOf(now), pantryId: now.pantryId, salesContextId, shoppingDate: now.shoppingDate },
      });
    },
    onSuccess: setPreview,
  });
  const apply = useApplyRecalculation(list, close);
  const all = stores.data?.stores ?? [];
  const physical = all.filter((x) => x.context.channel !== "online");
  const online = all.filter((x) => x.context.channel === "online");
  const others = all.some((x) => !x.current);
  const error = (choose.error ?? apply.error) as Error | null;

  const row = (x: StoreTotal) => (
    <li key={x.context.id}>
      <div className={styles.storeHead}>
        <span className={styles.storeName}>{contextName(x.context)}</span>
        <span className={styles.itemCost}>{storeAmount(x)}</span>
      </div>
      <span className={styles.muted}>
        {[x.current ? "Il negozio della lista" : null, x.context.address, x.context.city, x.context.dataMode === "demo" ? "prezzi demo" : null].filter(Boolean).join(DOT)}
      </span>
      <span className={styles.muted}>{storeNote(x)}</span>
      {x.credits.map((c) => (
        <span key={c.providerKey} className={styles.muted}>
          <PriceCredit attribution={c} prefix="prezzi da " />
        </span>
      ))}
      {x.current ? null : (
        <Button
          variant="secondary"
          className="fill-narrow"
          disabled={choose.isPending}
          onClick={() => {
            apply.reset();
            choose.mutate(x.context.id);
          }}
        >
          {choose.isPending && choose.variables === x.context.id ? "Calcolo…" : "Scegli"}
          <span className="visually-hidden"> {contextName(x.context)}</span>
        </Button>
      )}
    </li>
  );

  return (
    <Disclosure title="Altri negozi" hint="Quanto costa la stessa lista altrove" open={open} onOpenChange={setOpen} className={styles.noPrint}>
      <div ref={box} tabIndex={-1} role="group" aria-label="Altri negozi">
        {preview ? (
          <Preview
            preview={preview}
            applying={apply.isPending}
            onApply={() => apply.mutate(preview)}
            onCancel={() => {
              apply.reset();
              close();
            }}
          />
        ) : stores.isPending ? (
          <p className={f.hint} role="status">
            Faccio il giro dei negozi…
          </p>
        ) : stores.isError ? (
          <>
            <p className={f.error} role="alert">
              {(stores.error as Error).message}
            </p>
            <Button variant="secondary" className="fill-narrow" onClick={() => void stores.refetch()}>
              Riprova
            </Button>
          </>
        ) : all.length === 0 ? (
          <p className={f.hint}>{stores.data.toCheck > 0 ? "Prima rispondi alle domande sulla dispensa: per ora non c'è altro da comprare." : "Niente da confrontare: per le ricette hai già preso tutto, o nessun negozio ha prezzi per quello che manca."}</p>
        ) : (
          <>
            <p className={f.hint}>
              Solo quello che resta da prendere per le ricette, senza le righe scritte a mano.
              {stores.data.toCheck > 0 ? ` ${stores.data.toCheck === 1 ? "1 riga da controllare in dispensa non è contata." : `${stores.data.toCheck} righe da controllare in dispensa non sono contate.`}` : ""}
            </p>
            {physical.length > 0 ? <ul className={styles.stores}>{physical.map(row)}</ul> : null}
            {online.length > 0 ? (
              <>
                <h3 className={styles.storesTitle}>Online</h3>
                <p className={f.hint}>Consegna e minimo d'ordine non sono nel conto.</p>
                <ul className={styles.stores}>{online.map(row)}</ul>
              </>
            ) : null}
            {others ? null : <p className={f.hint}>Nessun altro negozio ha prezzi per queste cose.</p>}
          </>
        )}
        {error ? (
          <p className={f.error} role="alert">
            {error.message}
          </p>
        ) : null}
      </div>
    </Disclosure>
  );
}
