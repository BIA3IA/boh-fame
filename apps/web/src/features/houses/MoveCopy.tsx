import type { PantryDetail, ShoppingList } from "@boh/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { Button } from "../../components/ui/Button.tsx";
import { Select } from "../../components/ui/Select.tsx";
import { api, newIdempotencyKey } from "../../lib/api.ts";
import { queryKeys } from "../../lib/queries.ts";
import f from "../forms.module.css";
import { houseKeys, houseLabel, housesQuery } from "./data.ts";
import styles from "./houses.module.css";

type Kind = "list" | "pantry";

const PATHS = { list: "/shopping-lists", pantry: "/pantries" } as const;
const WHAT = { list: "la lista", pantry: "la dispensa" } as const;

/**
 * «Porta in casa» (docs/algoritmi/condivisione.md §4): one's own pantry or list
 * becomes the house's. There is no way back except a copy, so the page says so
 * before doing it. Nothing shows for a person without houses. `titled`: false where the title is
 * already there, as in a window.
 */
export function MoveToHouse({ kind, id, name, storeName = null, titled = true }: { kind: Kind; id: string; name: string; storeName?: string | null; titled?: boolean }) {
  const qc = useQueryClient();
  const houses = useQuery(housesQuery);
  const items = houses.data?.items ?? [];
  const [chosen, setChosen] = useState("");
  const headingId = useId();
  const houseId = chosen || (items.length === 1 ? items[0]!.id : "");
  const house = items.find((h) => h.id === houseId);
  const move = useMutation({
    mutationFn: (target: string) => api<ShoppingList | PantryDetail>(`${PATHS[kind]}/${id}/move-to-house`, { method: "POST", body: { houseId: target } }),
    onSuccess: (next) => {
      if (kind === "list") qc.setQueryData(queryKeys.list(id), next);
      else qc.setQueryData(queryKeys.pantry(id), next);
      void qc.invalidateQueries({ queryKey: kind === "list" ? queryKeys.lists : queryKeys.pantries, exact: true });
      void qc.invalidateQueries({ queryKey: houseKeys.all });
    },
  });
  if (items.length === 0) return null;

  const confirmText = [
    `Portare ${WHAT[kind]} «${name}» in ${house ? houseLabel(house.name) : "casa"}?`,
    "Tutti in casa la vedranno e potranno cambiarla.",
    kind === "list" && storeName ? `Vedranno anche il negozio (${storeName}) e i prezzi usati in questa lista.` : null,
    "Non si torna indietro: potrai solo farne una copia tra le tue.",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <section className={styles.moveBox} data-titled={titled} aria-labelledby={titled ? headingId : undefined}>
      {titled ? (
        <h3 id={headingId} className={styles.moveTitle}>
          Porta in casa
        </h3>
      ) : null}
      <p className={f.hint}>
        {kind === "list"
          ? "La lista diventa della casa: tutti la vedono, la spuntano e la cambiano."
          : "La dispensa diventa della casa: tutti la vedono e la aggiornano."}{" "}
        Non si torna indietro, ma chiunque in casa può farne una copia tra le sue.
        {kind === "list" && storeName ? ` Chi è in casa vedrà il nome del negozio e i prezzi usati in questa lista.` : ""}
      </p>
      <div className={styles.inline}>
        {items.length > 1 ? (
          <Select
            label="In quale casa"
            value={chosen}
            onChange={setChosen}
            options={[{ value: "", label: "Scegli una casa…" }, ...items.map((h) => ({ value: h.id, label: houseLabel(h.name) }))]}
          />
        ) : null}
        <Button
          variant="secondary"
          disabled={!houseId || move.isPending}
          onClick={() => {
            if (window.confirm(confirmText)) move.mutate(houseId);
          }}
        >
          {move.isPending ? "Porto in casa…" : items.length === 1 ? `Porta in ${houseLabel(items[0]!.name)}` : "Porta in casa"}
        </Button>
      </div>
      {move.isError ? (
        <p className={f.error} role="alert">
          {(move.error as Error).message}
        </p>
      ) : null}
    </section>
  );
}

/**
 * «Copia tra le mie»: a personal copy of a house's pantry or list; the house
 * keeps the original. Opens the copy. `titled`: as in `MoveToHouse`.
 */
export function CopyToMine({ kind, id, name, titled = true }: { kind: Kind; id: string; name: string; titled?: boolean }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  // One key per intent: a retry after a network error does not make a second copy.
  const key = useRef(newIdempotencyKey());
  const headingId = useId();
  const copy = useMutation({
    mutationFn: () => api<ShoppingList | PantryDetail>(`${PATHS[kind]}/${id}/copy`, { method: "POST", idempotencyKey: key.current }),
    onSuccess: (created) => {
      key.current = newIdempotencyKey();
      if (kind === "list") qc.setQueryData(queryKeys.list(created.id), created);
      else qc.setQueryData(queryKeys.pantry(created.id), created);
      void qc.invalidateQueries({ queryKey: kind === "list" ? queryKeys.lists : queryKeys.pantries, exact: true });
      void navigate(kind === "list" ? `/liste/${created.id}` : `/dispense/${created.id}`);
    },
  });
  return (
    <section className={styles.moveBox} data-titled={titled} aria-labelledby={titled ? headingId : undefined}>
      {titled ? (
        <h3 id={headingId} className={styles.moveTitle}>
          Copia tra le mie
        </h3>
      ) : null}
      <p className={f.hint}>Una copia personale di «{name}», solo tua. La casa tiene la sua, così com'è.</p>
      <div>
        <Button variant="secondary" disabled={copy.isPending} onClick={() => copy.mutate()}>
          {copy.isPending ? "Copio…" : "Copia tra le mie"}
        </Button>
      </div>
      {copy.isError ? (
        <p className={f.error} role="alert">
          {(copy.error as Error).message}
        </p>
      ) : null}
    </section>
  );
}
