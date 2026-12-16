import { useQuery } from "@tanstack/react-query";
import { usePreference } from "../../lib/preferences.ts";
import { pantriesQuery, salesContextsQuery } from "../../lib/queries.ts";
import { contextName } from "../pricing/labels.ts";

/**
 * Pantry and store preferences, checked against what still exists: a stale id
 * is never sent (the server would answer 404 for a foreign or deleted one).
 */
export function useResolvedPlaces() {
  const [pantryPref, setPantryId] = usePreference("pantryId");
  const [contextPref, setContextId] = usePreference("salesContextId");
  const [loyalty] = usePreference("loyalty");
  const pantries = useQuery(pantriesQuery);
  const contexts = useQuery(salesContextsQuery(""));
  const pantry = pantries.data?.find((p) => p.id === pantryPref) ?? null;
  const store = contexts.data?.items.find((c) => c.id === contextPref) ?? null;
  return {
    ready: !pantries.isPending && !contexts.isPending,
    pantries: pantries.data ?? [],
    contexts: contexts.data?.items ?? [],
    pantryId: pantry?.id ?? null,
    pantryName: pantry?.name ?? null,
    salesContextId: store?.id ?? null,
    storeName: store ? contextName(store) : null,
    storeIsDemo: store?.dataMode === "demo",
    loyalty: loyalty === "1",
    setPantryId,
    setContextId,
  };
}
