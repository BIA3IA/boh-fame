import { Limits, type ManualItemRecipe, type ShoppingList, type StoreSuggestion } from "@boh/contracts";
import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import { Button } from "../../components/ui/Button.tsx";
import { Select } from "../../components/ui/Select.tsx";
import { api, newIdempotencyKey } from "../../lib/api.ts";
import { useDebounced } from "../../lib/hooks.ts";
import { useOnline } from "../../lib/online.ts";
import { storeSuggestionsQuery } from "../../lib/queries.ts";
import { cap, keepUnits } from "../../lib/text.ts";
import f from "../forms.module.css";
import { euro } from "../pricing/format.ts";
import { PriceCredits } from "../pricing/PriceCredit.tsx";
import styles from "./lists.module.css";
import { recipeOptions } from "./text.ts";

/** A row as the server takes it (`ManualItemCreate`). */
type NewRow = Pick<StoreSuggestion, "name"> & { quantityText?: string; recipeId?: string; department?: StoreSuggestion["department"] };

/** «Patatine classiche Marca», with its package as the amount, in its aisle. */
function rowOf(p: StoreSuggestion): NewRow {
  const brand = p.brand && !p.name.toLowerCase().includes(p.brand.toLowerCase()) ? ` ${p.brand}` : "";
  return { name: `${p.name}${brand}`.slice(0, Limits.title).trim(), ...(p.packageLabel.length <= 40 ? { quantityText: p.packageLabel } : {}), department: p.department };
}

/**
 * What no recipe asks for («patatine», «bicchieri»), always in sight over the food. With a store it is a combobox
 * (ARIA 1.2, like `IngredientPicker`) over what the store sells: the words as they are written come first, so
 * Enter adds them even while the answer is on its way, and a product is a tap or an arrow away.
 * It can be for a recipe of the list («le patatine per gli hamburger»), or for none.
 */
export function AddByHand({
  path,
  store,
  recipes,
  onAdded,
}: {
  /** Where the rows of this list are added. */
  path: string;
  /** The store of the list; null without one, or when its prices can't be read: the field only takes words. */
  store: { id: string; name: string } | null;
  /** The recipes of the list (`listRecipes`). Without any there is nothing to choose. */
  recipes: ManualItemRecipe[];
  onAdded: (next: ShoppingList) => void;
}) {
  const online = useOnline();
  const [name, setName] = useState("");
  const [open, setOpen] = useState(false);
  /** The product under the arrows, by its id: other products may come in while one goes down. Null: the words as they are. */
  const [active, setActive] = useState<string | null>(null);
  /** Kept for the next thing: they are often for the same recipe. One that has left the list is nobody's. */
  const [chosen, setChosen] = useState("");
  const recipe = recipes.find((r) => r.recipeId === chosen) ?? null;
  /** Pressed again after an error it is the same request; another thing is another one. */
  const request = useRef({ of: "", key: "" });
  const id = useId();
  const field = useRef<HTMLInputElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const found = useRef<HTMLDivElement>(null);
  const written = name.trim();
  const q = useDebounced(written, 300);
  const suggest = useQuery({
    ...storeSuggestionsQuery(store?.id ?? "", q.slice(0, 80)),
    enabled: store !== null && q.length >= 2,
    placeholderData: keepPreviousData,
  });
  const products = store && q.length >= 2 ? (suggest.data?.items ?? []) : [];
  const at = products.findIndex((p) => p.id === active) + 1;
  const shown = store !== null && open && written.length >= 2;
  // The products on screen are for older words; one that is pressed is still the one that goes in.
  const stale = q !== written || suggest.isPlaceholderData;
  const add = useMutation({
    mutationFn: ({ row }: { row: NewRow; typed: string; to: string | null }) => {
      const of = JSON.stringify(row);
      if (request.current.of !== of) request.current = { of, key: newIdempotencyKey() };
      return api<ShoppingList>(path, { method: "POST", body: row, idempotencyKey: request.current.key });
    },
    onSuccess: (next, sent) => {
      onAdded(next);
      request.current = { of: "", key: "" };
      // Unless the next one is being written already.
      setName((now) => (now === sent.typed ? "" : now));
      field.current?.focus();
    },
  });
  const send = (row: NewRow) => {
    if (add.isPending || !online) return;
    setOpen(false);
    setActive(null);
    add.mutate({ row: { ...row, ...(recipe ? { recipeId: recipe.recipeId } : {}) }, typed: name, to: recipe?.title ?? null });
  };
  const choose = (n: number) => {
    if (n === 0) return written ? send({ name: written }) : field.current?.focus();
    const product = products[n - 1];
    if (product) send(rowOf(product));
  };
  // On a phone what the store has would open under the keyboard: the field goes up, once, to leave it room.
  useEffect(() => {
    if (!shown || !found.current) return;
    const seen = window.visualViewport ? window.visualViewport.offsetTop + window.visualViewport.height : window.innerHeight;
    if (found.current.getBoundingClientRect().bottom > seen) form.current?.scrollIntoView?.({ block: "start" });
  }, [shown, products.length]);
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    // An accent or a word still being composed: the keys are its own.
    if (e.nativeEvent.isComposing) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (store === null) return;
      e.preventDefault();
      setOpen(true);
      const n = Math.max(0, Math.min(at + (e.key === "ArrowDown" ? 1 : -1), products.length));
      setActive(products[n - 1]?.id ?? null);
      document.getElementById(`${id}-${n}`)?.scrollIntoView?.({ block: "nearest" });
    } else if (e.key === "Enter" && shown && at > 0) {
      e.preventDefault();
      choose(at);
    } else if (e.key === "Escape") {
      // It closed the list: a panel around it stays.
      if (shown) e.preventDefault();
      setOpen(false);
    }
  };
  const option = (n: number) => ({
    id: `${id}-${n}`,
    role: "option",
    "aria-selected": n === at,
    className: styles.addOption,
    onClick: () => choose(n),
  });

  return (
    <form
      ref={form}
      className={styles.addByHand}
      onSubmit={(e) => {
        e.preventDefault();
        choose(0);
      }}
    >
      <label htmlFor={`${id}-name`} className={f.label}>
        Aggiungi a mano
      </label>
      <div className={styles.addLine}>
        <input
          ref={field}
          id={`${id}-name`}
          className={f.input}
          value={name}
          maxLength={Limits.title}
          autoComplete="off"
          enterKeyHint="done"
          placeholder={store ? "Cerca o scrivi, es. patatine" : "es. patatine"}
          onChange={(e) => {
            setName(e.target.value);
            setActive(null);
            setOpen(true);
          }}
          // Back from choosing the recipe, or after «Esc»: what the store has opens again.
          onClick={() => setOpen(true)}
          onKeyDown={onKeyDown}
          onBlur={() => setOpen(false)}
          {...(store
            ? {
                role: "combobox",
                "aria-expanded": shown,
                "aria-controls": `${id}-list`,
                "aria-autocomplete": "list" as const,
                "aria-activedescendant": shown ? `${id}-${at}` : undefined,
              }
            : {})}
        />
        <Button type="submit" variant="secondary" disabled={add.isPending || !online}>
          Aggiungi
        </Button>
      </div>
      {recipes.length > 0 ? <Select label="Per quale ricetta" value={recipe?.recipeId ?? ""} onChange={setChosen} options={recipeOptions(recipes)} className={styles.addRecipe} /> : null}
      {store ? (
        // Pressing in here leaves the focus, and a phone's keyboard, where they are.
        <div ref={found} className={styles.addFound} hidden={!shown} onMouseDown={(e) => e.preventDefault()}>
          <ul id={`${id}-list`} role="listbox" aria-label={`Cose di ${store.name}`} aria-busy={stale || undefined}>
            <li {...option(0)}>
              <span>
                «{written}»<span className={styles.addFacts}>Così come l'hai scritto</span>
              </span>
            </li>
            {products.map((p, i) => (
              <li key={p.id} {...option(i + 1)}>
                <span>
                  {p.name}
                  <span className={styles.addFacts}>{[p.brand, keepUnits(p.packageLabel)].filter(Boolean).join(" · ")}</span>
                </span>
                {p.observation ? <span className="num">{euro(p.observation.price.amountCents)}</span> : null}
              </li>
            ))}
          </ul>
          {products.length > 0 ? (
            <PriceCredits items={products} />
          ) : (
            <p className={f.hint} role="status">
              {suggest.isError ? null : stale || suggest.isPending ? `Cerco da ${store.name}…` : `Da ${store.name} non lo troviamo: puoi aggiungerlo lo stesso.`}
            </p>
          )}
        </div>
      ) : null}
      {add.isError ? (
        <p className={f.error} role="alert">
          {(add.error as Error).message}
        </p>
      ) : (
        // The new row is further down, among its aisle: here it says it is in.
        <p className={styles.added} role="status">
          {add.isSuccess ? `${cap(add.variables.row.name)}: in lista${add.variables.to ? `, per ${add.variables.to}` : ""}.` : null}
        </p>
      )}
    </form>
  );
}
