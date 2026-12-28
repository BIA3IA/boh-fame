import type { Recalculation, ShoppingList, StoreComparison as Comparison, StoreSplit, StoreTotal, TwoStoresPolicy } from "@boh/contracts";
import { zonedDate } from "@boh/domain";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Store } from "lucide-react";
import { useRef, useState } from "react";
import { Button } from "../../components/ui/Button.tsx";
import { Disclosure } from "../../components/ui/Disclosure.tsx";
import { KeepInPlace } from "../../components/ui/KeepInPlace.tsx";
import { Select } from "../../components/ui/Select.tsx";
import { Switch } from "../../components/ui/Switch.tsx";
import { api } from "../../lib/api.ts";
import { queryKeys } from "../../lib/queries.ts";
import { DOT } from "../../lib/text.ts";
import f from "../forms.module.css";
import { euro, observedLabel } from "../pricing/format.ts";
import { contextName, distanceLabel } from "../pricing/labels.ts";
import { PriceCredit } from "../pricing/PriceCredit.tsx";
import { fromList, Preview, recipesOf, useApplyRecalculation } from "./RecipesEditor.tsx";
import styles from "./lists.module.css";

export const rowsLabel = (n: number) => (n === 1 ? "1 riga" : `${n} righe`);

/** «circa 15,20 €», «almeno 15,20 €»: like the total of the list, never a figure where there is no price. `storeNote` says how many rows have one. */
export const storeAmount = (x: StoreTotal): string =>
  x.estimatedCents === null ? "Nessun prezzo" : `${x.exact ? (x.unpricedRows > 0 ? "almeno " : "") : "circa "}${euro(x.estimatedCents)}`;

/** «9 righe su 11 con un prezzo · prezzi dal 12 dic 2026» */
export function storeNote(x: StoreTotal): string {
  const priced = x.rows - x.unpricedRows;
  const rows = x.unpricedRows === 0 ? (x.rows === 1 ? "La riga ha un prezzo" : `Tutte le ${x.rows} righe con un prezzo`) : `${rowsLabel(priced)} su ${x.rows} con un prezzo`;
  if (!x.oldestObservedAt) return rows;
  const old = x.freshness === "stale" ? "prezzi vecchi, " : x.freshness === "mixed" ? "alcuni prezzi vecchi, " : "prezzi ";
  return `${rows}${DOT}${old}dal ${observedLabel(x.oldestObservedAt, "date")}`;
}

/** «Due negozi, solo se conviene» (docs/algoritmi/spesa.md §7.2): said, never done for the person. */
function Split({ split, stores }: { split: StoreSplit; stores: StoreTotal[] }) {
  const name = (id: string) => contextName(stores.find((x) => x.context.id === id)!.context);
  // Only the shorter half is spelled out: the other is all the rest.
  const few = split.parts[1]!.rows.length <= split.parts[0]!.rows.length ? split.parts[1]! : split.parts[0]!;
  const rest = split.parts.find((p) => p !== few)!;
  return (
    <section className={styles.split} aria-label="Due negozi convengono">
      <p className={styles.storeName}>Dividi in due e risparmi {euro(split.savingCents)}</p>
      <ul className={styles.stores}>
        {[few, rest].map((p) => (
          <li key={p.contextId}>
            <div className={styles.storeHead}>
              <span className={styles.storeName}>{name(p.contextId)}</span>
              <span className={styles.itemCost}>{euro(p.totalCents)}</span>
            </div>
            <span className={styles.muted}>{p === few ? capital(p.rows.join(", ")) : `Tutto il resto, ${rowsLabel(p.rows.length)}`}</span>
          </li>
        ))}
      </ul>
      <p className={f.hint}>
        Rispetto a prendere tutto da {name(split.bestContextId)}. I due negozi distano {distanceLabel(split.distanceMeters)} in linea d'aria.
      </p>
    </section>
  );
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const SAVINGS = [0, 200, 500, 1000, 1500];
const DISTANCES = [500, 1000, 2000, 5000];
/** A value saved some other way stays among the choices. */
const choices = (known: number[], now: number) => [...new Set([...known, now])].sort((a, b) => a - b);
const savingLabel = (cents: number) => (cents === 0 ? "Qualsiasi cifra" : `Almeno ${euro(cents)}`);

function TwoStoresSettings({ listId, saved }: { listId: string; saved: TwoStoresPolicy }) {
  const client = useQueryClient();
  const save = useMutation({
    // One at a time: each one sends all the settings.
    scope: { id: "two-stores" },
    mutationFn: (body: TwoStoresPolicy) => api<TwoStoresPolicy>("/me/two-stores", { method: "PUT", body }),
    // Pending until the comparison is read again: the choice never jumps back for a moment.
    onSuccess: () => client.invalidateQueries({ queryKey: [...queryKeys.list(listId), "stores"] }),
  });
  const now = save.isPending ? save.variables : saved;
  const change = (part: Partial<TwoStoresPolicy>) => save.mutate({ ...now, ...part });
  return (
    <KeepInPlace active={save.isPending}>
      <Disclosure
        title="Quando proporti due negozi"
        hint={now.enabled ? `${savingLabel(now.minSavingCents)}${now.minSavingCents === 0 ? " di risparmio" : " in meno"}, entro ${distanceLabel(now.maxDistanceMeters)}` : "Mai"}
      >
        <div className={styles.twoStores}>
          <Switch label="Proponimi due negozi" word={now.enabled ? "Sì" : "No"} checked={now.enabled} pending={save.isPending} onChange={(enabled) => change({ enabled })}>
            Proponimi due negozi
          </Switch>
          {now.enabled ? (
            <>
              <Select
                label="Se risparmio"
                value={String(now.minSavingCents)}
                onChange={(v) => change({ minSavingCents: Number(v) })}
                options={choices(SAVINGS, now.minSavingCents).map((x) => ({ value: String(x), label: savingLabel(x) }))}
              />
              <Select
                label="Se distano al massimo"
                value={String(now.maxDistanceMeters)}
                onChange={(v) => change({ maxDistanceMeters: Number(v) })}
                options={choices(DISTANCES, now.maxDistanceMeters).map((x) => ({ value: String(x), label: distanceLabel(x) }))}
              />
            </>
          ) : null}
          <p className={f.hint}>Vale per tutte le tue liste. Solo negozi con un prezzo recente per ogni riga.</p>
          {save.isError ? (
            <p className={f.error} role="alert">
              {(save.error as Error).message}
            </p>
          ) : null}
        </div>
      </Disclosure>
    </KeepInPlace>
  );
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

  /** Where to find what the store of the list has no price for (§7.3). */
  const elsewhere = stores.data?.elsewhere ?? [];

  const row = (x: StoreTotal) => (
    <li key={x.context.id}>
      <div className={styles.storeHead}>
        <span className={styles.storeName}>{contextName(x.context)}</span>
        <span className={styles.itemCost}>{storeAmount(x)}</span>
      </div>
      <span className={styles.muted}>
        {[x.current ? "Il negozio della lista" : null, x.context.address, x.context.city, x.distanceMeters === null ? null : `a ${distanceLabel(x.distanceMeters)}`, x.context.dataMode === "demo" ? "prezzi demo" : null].filter(Boolean).join(DOT)}
      </span>
      <span className={styles.muted}>{storeNote(x)}</span>
      {x.current
        ? all.flatMap((o) => {
            const found = elsewhere.filter((e) => e.contextId === o.context.id);
            return found.length > 0
              ? [
                  <span key={o.context.id} className={styles.muted}>
                    Da {contextName(o.context)}: {found.map((e) => `${e.name} ${e.exact ? "" : "circa "}${euro(e.estimatedCents)}`).join(", ")}
                  </span>,
                ]
              : [];
          })
        : null}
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
    <Disclosure look="box" heading="h3" icon={Store} title="Altri negozi" hint="Quanto costa la stessa lista altrove" open={open} onOpenChange={setOpen} className={styles.noPrint}>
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
            {stores.data.split ? <Split split={stores.data.split} stores={all} /> : null}
            {physical.length > 0 ? <ul className={styles.stores}>{physical.map(row)}</ul> : null}
            {online.length > 0 ? (
              <>
                <h3 className={styles.storesTitle}>Online</h3>
                <p className={f.hint}>Consegna e minimo d'ordine non sono nel conto.</p>
                <ul className={styles.stores}>{online.map(row)}</ul>
              </>
            ) : null}
            {others ? null : <p className={f.hint}>Nessun altro negozio ha prezzi per queste cose.</p>}
            <TwoStoresSettings listId={list.id} saved={stores.data.twoStores} />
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
