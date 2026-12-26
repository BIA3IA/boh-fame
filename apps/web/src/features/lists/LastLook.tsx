import type { LastLook as Look, ShoppingList } from "@boh/contracts";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Button } from "../../components/ui/Button.tsx";
import { Disclosure } from "../../components/ui/Disclosure.tsx";
import { api } from "../../lib/api.ts";
import { useOnline } from "../../lib/online.ts";
import { queryKeys } from "../../lib/queries.ts";
import { cap } from "../../lib/text.ts";
import f from "../forms.module.css";
import { houseKeys } from "../houses/data.ts";
import styles from "./lists.module.css";
import { lastArrivalText } from "./text.ts";

type Item = Look["items"][number];

const NAMED = 3;
function hintOf(items: Item[]): string {
  const names = items.slice(0, NAMED).map((i) => i.ingredient.name);
  const rest = items.length - names.length;
  return cap(names.join(", ")) + (rest === 0 ? "" : rest === 1 ? " e un'altra cosa" : ` e altre ${rest} cose`);
}

/**
 * «Dai un'occhiata prima di uscire» (docs/decisions.md): the staples that still result in the
 * pantry, the ones bought longest ago first. It says what is known and leaves the looking to who
 * is at home: nothing is guessed, and only a tap puts something in the list.
 */
export function LastLook({ list }: { list: ShoppingList }) {
  const qc = useQueryClient();
  const online = useOnline();
  const look = useQuery({
    // The version: a row added or taken away changes what is left to look at.
    queryKey: [...queryKeys.list(list.id), "last-look", list.version],
    queryFn: ({ signal }) => api<Look>(`/shopping-lists/${list.id}/last-look`, { signal }),
    placeholderData: keepPreviousData,
  });
  const rows = useRef<HTMLUListElement>(null);
  const said = useRef<HTMLParagraphElement>(null);
  /** The last one added, and where it was: the focus goes to the one that took its place. */
  const [added, setAdded] = useState<{ id: string; name: string; at: number } | null>(null);
  const [open, setOpen] = useState(false);
  const add = useMutation({
    // One after the other, so a quick second tap waits instead of finding its button off.
    scope: { id: `last-look:${list.id}` },
    mutationFn: ({ item }: { item: Item; at: number }) => api<ShoppingList>(`/shopping-lists/${list.id}/last-look/${item.ingredient.id}`, { method: "PUT" }),
    onSuccess: (next, { item, at }) => {
      qc.setQueryData(queryKeys.list(list.id), next);
      void qc.invalidateQueries({ queryKey: queryKeys.lists, exact: true });
      if (next.owner.kind === "house") void qc.invalidateQueries({ queryKey: houseKeys.lists(next.owner.houseId) });
      setAdded({ id: item.ingredient.id, name: item.ingredient.name, at });
    },
  });
  const here = new Set(list.items.map((i) => i.content?.ingredientId));
  const items = (look.data?.items ?? []).filter((i) => !here.has(i.ingredient.id));
  // Only once its row is gone, and unless the focus is already somewhere else.
  const gone = added !== null && !items.some((i) => i.ingredient.id === added.id);
  useEffect(() => {
    if (!added || !gone || (document.activeElement && document.activeElement !== document.body)) return;
    const buttons = rows.current?.querySelectorAll("button") ?? [];
    (buttons[Math.min(added.at, buttons.length - 1)] ?? said.current)?.focus({ preventScroll: true });
  }, [added, gone]);
  // The names only while closed: they get longer or shorter with each one added, and would move the rows.
  const what = open ? "Le cose da tenere sempre che dovresti avere ancora. Se una sta finendo, aggiungila." : hintOf(items);
  const hint = items.length > 0 ? what : "Hai guardato tutto";
  // Not worth a word when it can't be read: the list works all the same.
  if (items.length === 0 && !added) return null;
  return (
    <div className={styles.lastLook}>
      <Disclosure look="box" heading="h2" title="Dai un'occhiata prima di uscire" hint={hint} open={open} onOpenChange={setOpen}>
        {add.isError ? (
          <p className={f.error} role="alert">
            {add.error.message}
          </p>
        ) : null}
        <ul ref={rows} className={styles.lookRows}>
          {items.map((item, at) => (
            <li key={item.ingredient.id} className={styles.lookRow}>
              <span className={styles.lookFood}>
                <span className={styles.lookName}>{cap(item.ingredient.name)}</span>
                <span className={styles.lookWhen}>{lastArrivalText(item.last)}</span>
              </span>
              <Button
                variant="secondary"
                disabled={!online}
                // The second tap of a double one lands on the row that came up in its place.
                onClick={(e) => e.detail < 2 && add.mutate({ item, at })}
                aria-label={`Aggiungi ${item.ingredient.name} alla lista`}
              >
                Aggiungi
              </Button>
            </li>
          ))}
        </ul>
        {/* Under the rows, so that it doesn't push them down under the finger. */}
        <p ref={said} tabIndex={-1} role="status" className={styles.lookSaid}>
          {added ? `${cap(added.name)}: aggiunto alla lista.` : null}
        </p>
      </Disclosure>
    </div>
  );
}
