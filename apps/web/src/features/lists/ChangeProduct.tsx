import type { ItemProducts, ProductOption, ShoppingItem, ShoppingList } from "@boh/contracts";
import { isAtHome } from "@boh/domain";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ChevronDown } from "lucide-react";
import { useId, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Button } from "../../components/ui/Button.tsx";
import { Icon } from "../../components/ui/Icon.tsx";
import { api, ApiError } from "../../lib/api.ts";
import { queryKeys } from "../../lib/queries.ts";
import { DOT, keepUnits } from "../../lib/text.ts";
import { offerText } from "./text.ts";
import f from "../forms.module.css";
import { authorLabel } from "../houses/data.ts";
import { euro, qtyLabel } from "../pricing/format.ts";
import { PriceCredit } from "../pricing/PriceCredit.tsx";
import styles from "./lists.module.css";

/** Seen at once; the others are one tap away. */
const FIRST = 5;

/** Of one food, from the recipes, still to buy and with a price: what the server accepts. */
export const canChangeProduct = (item: ShoppingItem, checked: boolean): boolean =>
  item.origin === "recipe" && !!item.content?.ingredientId && !!item.content.product && item.state === "needed" && !isAtHome(item) && !checked && !item.checked && !item.topUp && !item.addedToPantry;

/** «Cambia prodotto» (docs/algoritmi/spesa.md A.4): a choice counts from now on, for whoever owns the list. */
export function ChangeProduct({ item, listId, house, disabled }: { item: ShoppingItem; listId: string; house: boolean; disabled: boolean }) {
  const id = useId();
  const qc = useQueryClient();
  const opener = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState(false);
  const current = item.content?.product;
  const products = useQuery({
    // The version: another need or another choice makes other packages.
    queryKey: [...queryKeys.list(listId), "products", item.id, item.version],
    queryFn: ({ signal }) => api<ItemProducts>(`/shopping-lists/${listId}/items/${item.id}/products`, { signal }),
    enabled: open,
    staleTime: 0,
  });
  const change = useMutation({
    mutationFn: (productId: string | null) =>
      api<ShoppingList>(`/shopping-lists/${listId}/items/${item.id}/product`, productId ? { method: "PUT", body: { productId } } : { method: "DELETE" }),
    onSuccess: (next) => {
      setOpen(false);
      setAll(false);
      opener.current?.focus();
      qc.setQueryData(queryKeys.list(listId), next);
      // Every price for this person or house is of what they buy.
      void qc.invalidateQueries({ queryKey: queryKeys.quotes });
      void qc.invalidateQueries({ queryKey: queryKeys.recipes });
      void qc.invalidateQueries({ queryKey: queryKeys.search });
      void qc.invalidateQueries({ queryKey: queryKeys.estimates });
    },
    onError: (err) => {
      if (err instanceof ApiError && err.status !== 422) void qc.invalidateQueries({ queryKey: queryKeys.list(listId), exact: true });
    },
  });
  const options = products.data?.options ?? [];
  const chosen = products.data?.chosen ?? null;
  const shown = all || options.length <= FIRST + 1 ? options : options.filter((o, i) => i < FIRST || o.productId === current?.productId);
  const busy = disabled || change.isPending;
  /** The button goes away: the focus moves to the first product that was not there. */
  const showAll = () => {
    const at = options.findIndex((o) => !shown.includes(o));
    flushSync(() => setAll(true));
    list.current?.children[at]?.querySelector("button")?.focus();
  };

  return (
    <div className={styles.change}>
      <Button
        ref={opener}
        variant="secondary"
        className="fill-narrow"
        aria-expanded={open}
        aria-controls={`${id}-products`}
        disabled={disabled}
        onClick={() => {
          change.reset();
          setOpen((v) => !v);
        }}
      >
        Cambia prodotto <Icon as={ChevronDown} size={18} className="disclosure-chevron" />
      </Button>
      {open ? (
        <div id={`${id}-products`} className={styles.changePanel}>
          <p className={f.hint}>
            {house ? "La scelta vale per le liste di tutta la casa, anche le prossime." : "Me lo ricordo per le tue prossime liste."}
            {chosen?.by ? ` L'ultima l'ha fatta ${authorLabel(chosen.by)}.` : ""}
          </p>
          {products.isPending ? (
            <p className={f.hint} role="status">
              Guardo sugli scaffali…
            </p>
          ) : products.isError ? (
            <p className={f.error} role="alert">
              {products.error instanceof Error ? products.error.message : "Non riusciamo a leggere i prodotti: riprova."}
            </p>
          ) : (
            <>
              {options[0]?.substitutes ? <p className={f.hint}>Quello che chiede la ricetta non lo troviamo qui: questi possono prenderne il posto.</p> : null}
              <ul ref={list} className={styles.products}>
                {shown.map((o) => {
                  const here = o.productId === current?.productId;
                  return (
                    <li key={o.productId}>
                      <button type="button" className={styles.product} aria-pressed={here} aria-disabled={busy || undefined} onClick={() => (busy ? undefined : change.mutate(o.productId))}>
                        <span className={styles.productWhat}>
                          <span className={styles.productName}>
                            {here ? <Icon as={Check} size={18} className={styles.productCheck} /> : null}
                            {o.name}
                            {o.brand ? ` (${o.brand})` : ""}
                          </span>
                          <span className={styles.muted}>{optionText(o)}</span>
                          {offerText(o) ? <span className={styles.muted}>{offerText(o)}</span> : null}
                        </span>
                        <span className={styles.productPrice}>
                          <span className={styles.itemCost}>{o.costCents !== null ? euro(o.costCents) : `circa ${euro(o.estimatedCostCents)}`}</span>
                          {o.unitPrice ? <span className={styles.muted}>{`${euro(o.unitPrice.cents)} al ${PER[o.unitPrice.per]}`}</span> : null}
                        </span>
                      </button>
                      {o.attribution ? (
                        <span className={`${styles.muted} ${styles.productCredit}`}>
                          <PriceCredit attribution={o.attribution} prefix="prezzo da " />
                        </span>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
              {options.length === 1 ? <p className={f.hint}>In questo negozio c'è solo questo con un prezzo.</p> : null}
              {shown.length < options.length || chosen ? (
                <div className={f.actions}>
                  {shown.length < options.length ? (
                    <Button variant="secondary" className="fill-narrow" onClick={showAll}>
                      Mostra tutti ({options.length})
                    </Button>
                  ) : null}
                  {chosen ? (
                    <Button variant="secondary" className="fill-narrow" disabled={busy} onClick={() => change.mutate(null)}>
                      Torna al più economico
                    </Button>
                  ) : null}
                </div>
              ) : null}
            </>
          )}
          {change.isError ? (
            <p className={f.error} role="alert">
              {change.error instanceof Error ? change.error.message : "Non siamo riusciti a salvare: riprova."}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

const PER = { kg: "kg", l: "litro", pz: "pezzo" } as const;

/** "2 × 150 g · avanzano 100 g" */
function optionText(o: ProductOption): string {
  const left = o.leftover && Number(o.leftover.value) > 0 ? `${DOT}${o.leftover.unit === "piece" && Number(o.leftover.value) === 1 ? "avanza" : "avanzano"} ${qtyLabel(o.leftover)}` : "";
  return `${o.packages} × ${keepUnits(o.packageLabel)}${left}`;
}
