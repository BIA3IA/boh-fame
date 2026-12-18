import { useQuery } from "@tanstack/react-query";
import { usePreference } from "../../lib/preferences.ts";
import { salesContextsQuery } from "../../lib/queries.ts";
import { useAllPantries } from "../houses/data.ts";
import { contextName } from "../pricing/labels.ts";

/**
 * Pantry and store preferences, checked against what still exists: a stale id
 * is never sent (the server would answer 404 for a foreign or deleted one).
 */
export function useResolvedPlaces() {
  const [pantryPref, setPantryId] = usePreference("pantryId");
  const [contextPref, setContextId] = usePreference("salesContextId");
  const [loyalty] = usePreference("loyalty");
  // One's own pantries and those of one's houses (docs/algoritmi/condivisione.md §7.4).
  const pantries = useAllPantries();
  const contexts = useQuery(salesContextsQuery(""));
  const pantry = pantries.items.find((p) => p.id === pantryPref) ?? null;
  const store = contexts.data?.items.find((c) => c.id === contextPref) ?? null;
  return {
    ready: pantries.ready && !contexts.isPending,
    /** `name` carries the house's name for a house pantry. */
    pantries: pantries.items.map((p) => ({ id: p.id, name: p.label, houseId: p.houseId })),
    contexts: contexts.data?.items ?? [],
    pantryId: pantry?.id ?? null,
    pantryName: pantry?.label ?? null,
    salesContextId: store?.id ?? null,
    storeName: store ? contextName(store) : null,
    storeIsDemo: store?.dataMode === "demo",
    loyalty: loyalty === "1",
    setPantryId,
    setContextId,
  };
}
