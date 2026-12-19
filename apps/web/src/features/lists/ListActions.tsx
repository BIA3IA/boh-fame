import type { QuoteRecipeInput, RecipeDetail, ShoppingList } from "@boh/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { Button } from "../../components/ui/Button.tsx";
import { Select } from "../../components/ui/Select.tsx";
import { api, newIdempotencyKey } from "../../lib/api.ts";
import { ensureGuestSession, listsQuery, queryKeys } from "../../lib/queries.ts";
import { SignInPanel } from "../account/AccountGate.tsx";
import { useAccess } from "../account/account.ts";
import { useResolvedPlaces } from "../decide/resolved.ts";
import { houseKeys, useScope } from "../houses/data.ts";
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
interface Props {
  recipe: RecipeDetail;
  target: string;
  choices: IngredientChoices;
  /**
   * The page's main action (the recipe page's «Cucina passo passo»), first in the row of
   * buttons: then the list buttons are outlines of the same height, and «Per chi è la lista»
   * sits on its own line above the whole row, in the order it is read.
   */
  lead?: ReactNode;
}

export function ListActions(props: Props) {
  const access = useAccess();
  if (access === "loading") return props.lead ? <div className={styles.listActions}><div className={styles.actionRow}>{props.lead}</div></div> : null;
  if (access === "visitor") {
    return (
      <div className={styles.listActions}>
        {props.lead ? <div className={styles.actionRow}>{props.lead}</div> : null}
        <SignInPanel title="Lista della spesa e preferiti" compact>
          Con un account fai la lista della spesa di questa ricetta, con quello che manca in dispensa, e la salvi tra i preferiti.
        </SignInPanel>
      </div>
    );
  }
  return <AccountListActions {...props} />;
}

function AccountListActions({ recipe, target, choices, lead }: Props) {
  const quiet = lead !== undefined;
  const qc = useQueryClient();
  const navigate = useNavigate();
  const places = useResolvedPlaces();
  const lists = useQuery(listsQuery);
  const active = (lists.data ?? []).filter((l) => l.status === "active");
  const [picking, setPicking] = useState(false);
  const [listId, setListId] = useState("");
  // «Per me» or «Per Casa Milano» (docs/algoritmi/condivisione.md §4): only with houses.
  // Starts from the owner chosen last in Liste and Dispensa (§3.3); a house since left is «Per me».
  const { scope, houses: myHouses } = useScope();
  const [picked, setForHouse] = useState<string | null>(null);
  const forHouse = picked ?? (scope.kind === "house" ? scope.house.id : "");
  const house = myHouses.find((h) => h.id === forHouse) ?? null;
  const key = useRef(newIdempotencyKey());
  const input = recipeInput(recipe, target, choices);
  // A house list may use only a pantry of that house (§7.4): the one in use if it is the house's,
  // else the house's only pantry, else none.
  const housePantries = places.pantries.filter((p) => house && p.houseId === house.id);
  const pantryId = house ? (housePantries.find((p) => p.id === places.pantryId)?.id ?? (housePantries.length === 1 ? housePantries[0]!.id : null)) : places.pantryId;

  const create = useMutation({
    mutationFn: async () => {
      await ensureGuestSession();
      return api<ShoppingList>(house ? `/houses/${house.id}/shopping-lists` : "/shopping-lists", {
        method: "POST",
        body: { recipes: [input], pantryId, salesContextId: places.salesContextId, loyaltyEligibility: places.loyalty },
        idempotencyKey: key.current,
      });
    },
    onSuccess: (list) => {
      key.current = newIdempotencyKey();
      qc.setQueryData(queryKeys.list(list.id), list);
      void qc.invalidateQueries({ queryKey: queryKeys.lists, exact: true });
      if (house) void qc.invalidateQueries({ queryKey: houseKeys.lists(house.id) });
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
      {myHouses.length > 0 ? (
        <Select
          label="Per chi è la lista"
          className={styles.forWhom}
          value={forHouse}
          onChange={(v) => {
            setForHouse(v);
            key.current = newIdempotencyKey();
          }}
          options={[{ value: "", label: "Per me" }, ...myHouses.map((h) => ({ value: h.id, label: `Per ${h.name}` }))]}
        />
      ) : null}
      <div className={styles.actionRow}>
      {lead}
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
              className={quiet ? styles.pickLarge : undefined}
              value={listId}
              onChange={setListId}
              autoFocus
              options={[{ value: "", label: "Scegli una lista…" }, ...active.map((l) => ({ value: l.id, label: l.name }))]}
            />
            <Button type="submit" variant="secondary" size={quiet ? "large" : "normal"} disabled={!listId}>
              Aggiungi
            </Button>
          </form>
        ) : (
          <Button variant="secondary" size={quiet ? "large" : "normal"} onClick={() => setPicking(true)} disabled={!recipe.capabilities.canEstimateCost}>
            Aggiungi a una lista
          </Button>
        )
      ) : null}
      </div>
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
