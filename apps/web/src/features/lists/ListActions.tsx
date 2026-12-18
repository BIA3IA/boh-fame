import type { QuoteRecipeInput, RecipeDetail, ShoppingList } from "@boh/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { useNavigate } from "react-router";
import { Button } from "../../components/ui/Button.tsx";
import { Select } from "../../components/ui/Select.tsx";
import { api, newIdempotencyKey } from "../../lib/api.ts";
import { ensureGuestSession, listsQuery, queryKeys } from "../../lib/queries.ts";
import { SignInPanel } from "../account/AccountGate.tsx";
import { useAccess } from "../account/account.ts";
import { useResolvedPlaces } from "../decide/resolved.ts";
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

/**
 * "Crea la lista" / "Aggiungi a una lista" from a recipe (spec §4.3, §15.1).
 * Personal lists and favorites need an account: guests get one sign-in prompt
 * for both, in the same place.
 */
export function ListActions(props: { recipe: RecipeDetail; target: string; choices: IngredientChoices; quiet?: boolean }) {
  const access = useAccess();
  if (access === "loading") return null;
  if (access === "visitor") {
    return (
      <SignInPanel title="Lista della spesa e preferiti" compact>
        Con un account fai la lista della spesa di questa ricetta, con quello che manca in dispensa, e la salvi tra i preferiti.
      </SignInPanel>
    );
  }
  return <AccountListActions {...props} />;
}

/** `quiet`: next to another main action (the recipe page's «Cucina passo passo»), the list is an outline button. */
function AccountListActions({ recipe, target, choices, quiet = false }: { recipe: RecipeDetail; target: string; choices: IngredientChoices; quiet?: boolean }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const places = useResolvedPlaces();
  const lists = useQuery(listsQuery);
  const active = (lists.data ?? []).filter((l) => l.status === "active");
  const [picking, setPicking] = useState(false);
  const [listId, setListId] = useState("");
  const key = useRef(newIdempotencyKey());
  const input = recipeInput(recipe, target, choices);

  const create = useMutation({
    mutationFn: async () => {
      await ensureGuestSession();
      return api<ShoppingList>("/shopping-lists", {
        method: "POST",
        body: { recipes: [input], pantryId: places.pantryId, salesContextId: places.salesContextId, loyaltyEligibility: places.loyalty },
        idempotencyKey: key.current,
      });
    },
    onSuccess: (list) => {
      key.current = newIdempotencyKey();
      qc.setQueryData(queryKeys.list(list.id), list);
      void qc.invalidateQueries({ queryKey: queryKeys.lists, exact: true });
      void qc.invalidateQueries({ queryKey: queryKeys.me });
      void navigate(`/liste/${list.id}`);
    },
  });

  const addTo = (id: string) => {
    const add: PendingAdd = {
      title: recipe.title,
      recipeId: recipe.id,
      yieldKind: recipe.yield.kind,
      originalYield: recipe.yield.value,
      input,
    };
    void navigate(`/liste/${id}`, { state: { add } });
  };

  return (
    <div className={styles.listActions}>
      <Button variant={quiet ? "secondary" : "primary"} size={quiet ? "large" : "normal"} onClick={() => create.mutate()} disabled={create.isPending || !recipe.capabilities.canEstimateCost}>
        {create.isPending ? "Creo la lista…" : "Crea la lista della spesa"}
      </Button>
      {active.length > 0 ? (
        picking ? (
          <form
            className={styles.pick}
            onSubmit={(e) => {
              e.preventDefault();
              if (listId) addTo(listId);
            }}
          >
            <Select
              label="Lista a cui aggiungere la ricetta"
              labelHidden
              value={listId}
              onChange={setListId}
              autoFocus
              options={[{ value: "", label: "Scegli una lista…" }, ...active.map((l) => ({ value: l.id, label: l.name }))]}
            />
            <Button type="submit" variant="secondary" disabled={!listId}>
              Aggiungi
            </Button>
          </form>
        ) : (
          <Button variant="secondary" size={quiet ? "large" : "normal"} onClick={() => setPicking(true)} disabled={!recipe.capabilities.canEstimateCost}>
            Aggiungi a una lista
          </Button>
        )
      ) : null}
      {!recipe.capabilities.canEstimateCost ? <p className={f.hint}>Servono ingredienti strutturati per fare una lista.</p> : null}
      {!places.salesContextId && recipe.capabilities.canEstimateCost ? (
        <p className={f.hint}>Senza negozio la lista avrà le quantità ma non i prezzi.</p>
      ) : null}
      {create.isError ? (
        <p className={f.error} role="alert">
          {(create.error as Error).message}
        </p>
      ) : null}
    </div>
  );
}
