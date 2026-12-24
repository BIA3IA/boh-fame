import type { QuoteRecipeInput, RecipeDetail, ShoppingList } from "@boh/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { useNavigate } from "react-router";
import { Button } from "../../components/ui/Button.tsx";
import { Choice } from "../../components/ui/Segmented.tsx";
import { Window, WindowActions } from "../../components/ui/Window.tsx";
import { api, newIdempotencyKey } from "../../lib/api.ts";
import { ensureGuestSession, listsQuery, pantryOutlookQuery, queryKeys } from "../../lib/queries.ts";
import { pantryForList, useResolvedPlaces } from "../decide/resolved.ts";
import { houseKeys, houseLabel, houseListsQuery, housesQuery, useScope } from "../houses/data.ts";
import type { IngredientChoices } from "../recipes/IngredientList.tsx";
import f from "../forms.module.css";
import type { PendingAdd } from "./RecipesEditor.tsx";
import styles from "./lists.module.css";

/** The same recipe input the cost panel uses: portions, alternatives, optionals, roundings. */
export function recipeInput(recipe: RecipeDetail, target: string, choices: IngredientChoices): QuoteRecipeInput {
  const groups = new Set(recipe.ingredients.map((l) => l.alternativeGroup).filter(Boolean) as string[]);
  const alternatives = [...groups].map((g) => choices.alternatives[g] ?? recipe.ingredients.find((l) => l.alternativeGroup === g)!.id);
  const scaled = recipe.capabilities.canScale && recipe.yield.kind !== "unknown" && target !== (recipe.yield.value ?? "1");
  return {
    recipeVersionId: recipe.shownVersion.id,
    targetYield: scaled ? { kind: recipe.yield.kind as "servings" | "pieces" | "weight", value: target } : null,
    selectedAlternativeIds: alternatives,
    selectedOptionalIngredientIds: choices.optionals,
    quantityOverrides: Object.entries(choices.rounding).map(([lineId, value]) => ({ lineId, value })),
  };
}

/** «olio, latte e uova», «olio, latte, uova e altre 2». */
export function restockNames(names: string[]): string {
  if (names.length <= 3) return names.length === 1 ? names[0]! : `${names.slice(0, -1).join(", ")} e ${names.at(-1)}`;
  const rest = names.length - 3;
  return `${names.slice(0, 3).join(", ")} e ${rest === 1 ? "un'altra" : `altre ${rest}`}`;
}

/** Something the panel asks about that couldn't be read, said where the question would be. */
function Unread({ text, onRetry }: { text: string; onRetry: () => void }) {
  return (
    <div className={styles.putUnread}>
      <p className={f.error} role="alert">
        {text}
      </p>
      <Button variant="secondary" onClick={onRetry}>
        Riprova
      </Button>
    </div>
  );
}

/**
 * «In lista» on the recipe page (docs/decisions.md, 22/12/2026): for whom, in which list, what
 * else to buy, and one button that says what happens. A question with one possible answer is not
 * asked. It stays mounted while its window is closed (`open`), so its answers are ready, and kept,
 * on opening.
 */
export function PutInList({ open, onClose, recipe, target, choices }: { open: boolean; onClose: () => void; recipe: RecipeDetail; target: string; choices: IngredientChoices }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const places = useResolvedPlaces();
  // Mine or a house's (docs/algoritmi/condivisione.md §4). Starts from the owner chosen last in
  // Liste and Dispensa (§3.3); a house since left is «Per me».
  const { ready, scope, houses } = useScope();
  const readHouses = useQuery(housesQuery);
  // Without the houses one can't tell whose list it would be: nothing is asked or made before.
  const housesFailed = readHouses.isError && !readHouses.data;
  const [picked, setPicked] = useState<string | null>(null);
  const house = houses.find((h) => h.id === (picked ?? (scope.kind === "house" ? scope.house.id : ""))) ?? null;

  // The open lists of whoever it is for, the latest first; anything gone falls back to a new list.
  const mine = useQuery({ ...listsQuery, enabled: ready && !house });
  const theirs = useQuery({ ...houseListsQuery(house?.id ?? ""), enabled: Boolean(house), refetchInterval: false });
  const read = house ? theirs : mine;
  const listsFailed = read.isError && !read.data;
  const lists = (read.data ?? []).filter((l) => l.status === "active").sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const [where, setWhere] = useState("");
  const addTo = lists.find((l) => l.id === where) ?? null;

  const input = recipeInput(recipe, target, choices);
  const pantryId = pantryForList(places, house?.id ?? null)?.id ?? null;
  // «Da ricomprare» of that pantry goes in the new list too, unless you say no (frigo.md §8.2);
  // what another active list already has to buy is not proposed twice.
  const outlook = useQuery({ ...pantryOutlookQuery(pantryId ?? ""), enabled: Boolean(pantryId) });
  // Only rows the checkbox has named: while the outlook loads, or if it failed, none are added.
  const restock = pantryId ? (outlook.data?.restock ?? []).filter((r) => !r.inList) : [];
  const [withRestock, setWithRestock] = useState(true);

  // The same request keeps its key when it is tried again; a different one gets its own.
  const lastKey = useRef<{ request: string; key: string } | null>(null);
  const keyFor = (path: string, body: unknown) => {
    const request = JSON.stringify([path, body]);
    if (lastKey.current?.request !== request) lastKey.current = { request, key: newIdempotencyKey() };
    return lastKey.current.key;
  };

  const create = useMutation({
    // Offline it says so, instead of waiting for the network with the window held open.
    networkMode: "always",
    mutationFn: async () => {
      await ensureGuestSession();
      const path = house ? `/houses/${house.id}/shopping-lists` : "/shopping-lists";
      const body = { recipes: [input], pantryId, salesContextId: places.salesContextId, loyaltyEligibility: places.loyalty, restock: withRestock && restock.length > 0 };
      return api<ShoppingList>(path, { method: "POST", body, idempotencyKey: keyFor(path, body) });
    },
    onSuccess: (list) => {
      lastKey.current = null;
      qc.setQueryData(queryKeys.list(list.id), list);
      void qc.invalidateQueries({ queryKey: queryKeys.lists, exact: true });
      if (list.owner.kind === "house") void qc.invalidateQueries({ queryKey: houseKeys.lists(list.owner.houseId) });
      if (pantryId) void qc.invalidateQueries({ queryKey: queryKeys.pantryOutlook(pantryId) });
      void qc.invalidateQueries({ queryKey: queryKeys.me });
      void navigate(`/liste/${list.id}`);
    },
  });

  // An answer changed: what went wrong was about the request before.
  const answered = () => {
    if (create.isError) create.reset();
  };
  const waiting = create.isPending || read.isPending;

  const submit = () => {
    if (waiting) return;
    if (!addTo) return create.mutate();
    // The list's own page adds it, where the portions and the other recipes are in view.
    const add: PendingAdd = { title: recipe.title, recipeId: recipe.id, yieldKind: recipe.yield.kind, originalYield: recipe.yield.value, input };
    void navigate(`/liste/${addTo.id}`, { state: { add } });
  };

  // An old error isn't there again on opening; the answers are.
  const close = () => {
    answered();
    onClose();
  };

  if (!open) return null;
  if (!ready || housesFailed) {
    return (
      <Window title="Metti in lista" onClose={onClose}>
        {ready ? (
          <Unread text="Non riusciamo a leggere le tue case." onRetry={() => void readHouses.refetch()} />
        ) : (
          <p className={f.hint} role="status">
            Guardo le liste aperte…
          </p>
        )}
      </Window>
    );
  }

  return (
    <Window title="Metti in lista" busy={create.isPending} onClose={close}>
      {houses.length > 0 ? (
        <Choice
          label="Per chi"
          className={styles.putField}
          value={house?.id ?? ""}
          onChange={(v) => {
            setPicked(v);
            setWhere("");
            answered();
          }}
          options={[{ value: "", label: "Per me" }, ...houses.map((h) => ({ value: h.id, label: houseLabel(h.name) }))]}
        />
      ) : null}
      {lists.length > 0 ? (
        <Choice
          label="Dove"
          className={styles.putField}
          value={addTo?.id ?? ""}
          onChange={(v) => {
            setWhere(v);
            answered();
          }}
          options={[{ value: "", label: "Lista nuova" }, ...lists.map((l) => ({ value: l.id, label: l.name }))]}
        />
      ) : read.isPending ? (
        <p className={f.hint} role="status">
          Guardo le liste aperte…
        </p>
      ) : listsFailed ? (
        <Unread text="Non riusciamo a leggere le liste che hai già. Puoi farne una nuova." onRetry={() => void read.refetch()} />
      ) : null}
      {!addTo && restock.length > 0 ? (
        <label className={f.radio}>
          <input
            type="checkbox"
            checked={withRestock}
            onChange={(e) => {
              setWithRestock(e.target.checked);
              answered();
            }}
          />
          Anche {restockNames(restock.map((r) => r.ingredient.name))}, da ricomprare
        </label>
      ) : null}
      {!addTo && !places.salesContextId ? <p className={f.hint}>Senza negozio la lista avrà le quantità ma non i prezzi.</p> : null}
      {create.isError ? (
        <p className={f.error} role="alert">
          {(create.error as Error).message}
        </p>
      ) : null}
      <WindowActions>
        <Button className={styles.putSubmit} onClick={submit} aria-disabled={waiting || undefined}>
          {create.isPending ? "Creo la lista…" : addTo ? `Aggiungi a «${addTo.name}»` : "Crea la lista"}
        </Button>
        <Button variant="secondary" onClick={close} disabled={create.isPending}>
          Annulla
        </Button>
      </WindowActions>
    </Window>
  );
}
