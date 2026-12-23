import { useQuery } from "@tanstack/react-query";
import { usePreference } from "../../lib/preferences.ts";
import { salesContextsQuery } from "../../lib/queries.ts";
import { useAllPantries } from "../houses/data.ts";
import { contextName, onlyPricedStore } from "../pricing/labels.ts";

/**
 * The store to work out costs with, the same on every screen: the chosen one or, for someone who
 * never chose, the only one with prices. The suggestion is never saved: with a second store with
 * prices there is nothing to guess any more. "" is saved for «none», which is a choice too.
 */
export function useStoreChoice() {
  const [chosenId, setContextId] = usePreference("salesContextId");
  const contexts = useQuery(salesContextsQuery(""));
  const suggested = chosenId === null ? onlyPricedStore(contexts.data?.items ?? []) : null;
  return { contexts, contextId: suggested?.id ?? chosenId, suggested: suggested !== null, setContextId };
}

/**
 * Pantry and store preferences, checked against what still exists: a stale id
 * is never sent (the server would answer 404 for a foreign or deleted one).
 */
export function useResolvedPlaces() {
  const [pantryPref, setPantryId] = usePreference("pantryId");
  const { contexts, contextId, suggested, setContextId } = useStoreChoice();
  const [loyalty] = usePreference("loyalty");
  // One's own pantries and those of one's houses (docs/algoritmi/condivisione.md §7.4).
  const pantries = useAllPantries();
  const pantry = pantries.items.find((p) => p.id === pantryPref) ?? null;
  const store = contexts.data?.items.find((c) => c.id === contextId) ?? null;
  return {
    ready: pantries.ready && !contexts.isPending,
    /** `name` carries the house's name for a house pantry. */
    pantries: pantries.items.map((p) => ({ id: p.id, name: p.label, houseId: p.houseId })),
    contexts: contexts.data?.items ?? [],
    pantryId: pantry?.id ?? null,
    pantryName: pantry?.label ?? null,
    salesContextId: store?.id ?? null,
    storeName: store ? contextName(store) : null,
    /** Nobody chose it: it is the only one with prices. */
    storeSuggested: suggested,
    storeIsDemo: store?.dataMode === "demo",
    loyalty: loyalty === "1",
    setPantryId,
    setContextId,
  };
}

/**
 * The pantry a new list of this house, or of mine (null), starts from (condivisione.md §7.4): the
 * one in use if the list may use it, else the house's only one, else none.
 */
export function pantryForList(places: Pick<ReturnType<typeof useResolvedPlaces>, "pantries" | "pantryId">, houseId: string | null) {
  if (!houseId) return places.pantries.find((p) => p.id === places.pantryId) ?? null;
  const ofHouse = places.pantries.filter((p) => p.houseId === houseId);
  return ofHouse.find((p) => p.id === places.pantryId) ?? (ofHouse.length === 1 ? ofHouse[0]! : null);
}
