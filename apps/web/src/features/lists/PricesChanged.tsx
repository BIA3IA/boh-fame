import type { ListPriceChange, ListPrices, ShoppingItem, ShoppingList } from "@boh/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Button } from "../../components/ui/Button.tsx";
import { api } from "../../lib/api.ts";
import { useOnline } from "../../lib/online.ts";
import { queryKeys } from "../../lib/queries.ts";
import { cap } from "../../lib/text.ts";
import f from "../forms.module.css";
import { euro } from "../pricing/format.ts";
import { costText } from "./RecipesEditor.tsx";
import styles from "./lists.module.css";

/** A price is looked at again after this (docs/algoritmi/spesa.md §8). */
const RECHECK_MS = 15 * 60_000;
const SHOWN = 3;

/** «I prezzi sono cambiati: +1,20 €»; no sum when a row had, or has, no price: it is not zero. */
export function pricesTitle(changes: readonly ListPriceChange[]): string {
  let diff = 0;
  for (const c of changes) {
    if (c.beforeCents === null || c.afterCents === null) return "I prezzi sono cambiati";
    diff += c.afterCents - c.beforeCents;
  }
  if (diff === 0) return "I prezzi sono cambiati, ma il totale è lo stesso";
  return `I prezzi sono cambiati: ${changes.some((c) => c.indicative) ? "circa " : ""}${diff > 0 ? "+" : "−"}${euro(Math.abs(diff))}`;
}

/** «Spaghetti: da 0,87 € a 1,09 €, con un altro prodotto: …»: what is on the shelf to take changes too. */
export function priceLine(c: ListPriceChange): string {
  if (!c.product) return `${cap(c.name)}: ${costText(c)}`;
  return c.beforeCents === c.afterCents ? `${cap(c.name)}, stesso prezzo con un altro prodotto: ${c.product}` : `${cap(c.name)}: ${costText(c)}, con un altro prodotto: ${c.product}`;
}

const sizeOf = (c: ListPriceChange) => (c.beforeCents === null || c.afterCents === null ? Infinity : Math.abs(c.afterCents - c.beforeCents));

/** The prices moved since the list was computed (docs/algoritmi/spesa.md §8): said here, changed only by the button. */
export function PricesChanged({ list, isChecked, saving }: { list: ShoppingList; isChecked: (i: ShoppingItem) => boolean; saving: boolean }) {
  const qc = useQueryClient();
  const online = useOnline();
  /** The version the button left: said until the list, or its prices, move again. */
  const [done, setDone] = useState<number | null>(null);
  const outcome = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (done !== null) outcome.current?.focus();
  }, [done]);
  const toBuy = new Set(list.items.filter((i) => i.origin === "recipe" && i.state === "needed" && !isChecked(i)).map((i) => i.id));
  // The calendar's notice brings the new prices too: one thing to press at a time.
  const asks = list.status === "active" && !!list.context.salesContextId && list.context.storeUsable && toBuy.size > 0 && !list.calendar?.changes.length;
  const prices = useQuery({
    queryKey: [...queryKeys.list(list.id), "prices", list.version],
    queryFn: ({ signal }) => api<ListPrices>(`/shopping-lists/${list.id}/prices`, { signal }),
    enabled: asks,
    staleTime: RECHECK_MS,
    // Nobody asked for it: when it fails the list is still good.
    retry: false,
  });
  const update = useMutation({
    mutationFn: () => api<ShoppingList>(`/shopping-lists/${list.id}/prices`, { method: "POST", body: { expectedVersion: list.version } }),
    onSuccess: (next) => {
      qc.setQueryData(queryKeys.list(list.id), next);
      void qc.invalidateQueries({ queryKey: queryKeys.lists, exact: true });
      setDone(next.version);
    },
    onError: () => void qc.invalidateQueries({ queryKey: queryKeys.list(list.id) }),
  });
  // Ticked rows keep the price they were bought at.
  const changes = asks && prices.data?.version === list.version ? prices.data.changes.filter((c) => toBuy.has(c.itemId)).sort((a, b) => sizeOf(b) - sizeOf(a)) : [];
  if (changes.length === 0) {
    return done === list.version && !prices.data?.changes.length ? (
      <p ref={outcome} tabIndex={-1} className={styles.bought} role="status">
        Fatto: i prezzi sono aggiornati.
      </p>
    ) : null;
  }
  // One more line takes the room of «e altre 1».
  const shown = changes.length <= SHOWN + 1 ? changes : changes.slice(0, SHOWN);
  return (
    <section className={`${styles.listNotice} ${styles.noPrint}`} aria-labelledby="prices-changed">
      <h2 id="prices-changed" className={styles.previewTitle}>
        {pricesTitle(changes)}
      </h2>
      <ul className={styles.calendarChanges}>
        {shown.map((c) => (
          <li key={c.itemId}>
            {priceLine(c)}
          </li>
        ))}
        {shown.length < changes.length ? <li>e altre {changes.length - shown.length} cose</li> : null}
      </ul>
      <div className={f.actions}>
        <Button variant="secondary" onClick={() => update.mutate()} disabled={update.isPending || saving || !online}>
          {update.isPending ? "Aggiorno…" : "Aggiorna i prezzi"}
        </Button>
      </div>
      {update.isError ? (
        <p className={f.error} role="alert">
          {(update.error as Error).message}
        </p>
      ) : null}
    </section>
  );
}
