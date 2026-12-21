import type { RecipeList } from "@boh/contracts";
import { useQuery } from "@tanstack/react-query";
import { api } from "../../lib/api.ts";
import { useDebounced } from "../../lib/hooks.ts";
import { authorLabel } from "../houses/data.ts";
import { recipeSharesQuery } from "./data.ts";

/** A recipe to put in a calendar. `needsShare`: mine and private, the house can't open it yet. */
export type RecipePick = { id: string; title: string; tag: string | null; needsShare: boolean };

/**
 * What the sheets «Aggiungi» and «Aggiungi un'opzione» offer: the catalog and one's own recipes
 * that match, then (in a house) the ones the others shared with it (§3.4).
 */
export function useRecipeSearch(houseId: string | null, q: string) {
  const query = useDebounced(q.trim(), 250);
  const results = useQuery({
    queryKey: ["calendar-recipe-search", query],
    queryFn: ({ signal }) => api<RecipeList>(`/recipes?limit=8${query ? `&q=${encodeURIComponent(query)}` : ""}`, { signal }),
    placeholderData: (previous) => previous,
  });
  const shares = useQuery({ ...recipeSharesQuery(houseId ?? ""), enabled: houseId !== null });
  const sharedIds = new Set((shares.data ?? []).map((s) => s.recipeId));
  const needle = query.toLocaleLowerCase("it");
  const options: RecipePick[] = [
    ...(results.data?.items ?? []).map((r) => {
      const privateOwn = r.isOwn && r.visibility === "private";
      const needsShare = houseId !== null && privateOwn && !sharedIds.has(r.id);
      return { id: r.id, title: r.title, tag: r.isOwn ? (houseId !== null && privateOwn ? (needsShare ? "tua, privata" : "tua, condivisa") : "tua") : null, needsShare };
    }),
    ...(shares.data ?? [])
      .filter((s) => !s.mine && (!needle || s.title.toLocaleLowerCase("it").includes(needle)) && !(results.data?.items ?? []).some((r) => r.id === s.recipeId))
      .slice(0, 8)
      .map((s) => ({ id: s.recipeId, title: s.title, tag: `di ${authorLabel(s.sharedBy)}`, needsShare: false })),
  ];
  return { results, options };
}
