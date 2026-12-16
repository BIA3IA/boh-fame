import type { RecipeEstimateResponse, RecipeEvaluation } from "@boh/contracts";
import { useQueries } from "@tanstack/react-query";
import { api } from "../../lib/api.ts";
import { useSearchContext } from "../../lib/context.ts";
import { queryKeys } from "../../lib/queries.ts";
import { useResolvedPlaces } from "../decide/resolved.ts";

const CHUNK = 24;

/**
 * Card estimates for a page of recipes: one batch request per page, never one
 * per card, and never a live price fetch (spec §13.6). Nothing to show without
 * a store or a pantry, so nothing is asked then.
 */
export function useCardEstimates(recipeIds: string[]): Map<string, RecipeEvaluation> {
  const [ctx] = useSearchContext();
  const places = useResolvedPlaces();
  const enabled = places.ready && (places.salesContextId !== null || places.pantryId !== null);
  const chunks: string[][] = [];
  for (let i = 0; i < recipeIds.length; i += CHUNK) chunks.push(recipeIds.slice(i, i + CHUNK));
  const results = useQueries({
    queries: chunks.map((ids) => ({
      queryKey: [...queryKeys.estimates, places.salesContextId, places.pantryId, ctx.people, ids.join(",")],
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        api<RecipeEstimateResponse>("/recipe-estimates", {
          method: "POST",
          body: { recipeIds: ids, pantryId: places.pantryId, salesContextId: places.salesContextId, people: ctx.people },
          signal,
        }),
      enabled,
      staleTime: 5 * 60_000,
      retry: 1,
    })),
  });
  const out = new Map<string, RecipeEvaluation>();
  for (const r of results) for (const item of r.data?.items ?? []) out.set(item.recipeId, item);
  return out;
}
