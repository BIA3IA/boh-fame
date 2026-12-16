import type { AppMeta, Me, PantrySummary, RecipeDetail, RecipeList, SalesContext, SourceRegistry } from "@boh/contracts";
import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import { api, ApiError } from "./api.ts";

export const queryKeys = {
  meta: ["meta"] as const,
  me: ["me"] as const,
  pantries: ["pantries"] as const,
  pantry: (id: string) => ["pantries", id] as const,
  sources: ["sources"] as const,
  salesContexts: (q: string) => ["sales-contexts", q] as const,
  recipes: ["recipes"] as const,
  recipeList: (search: string) => ["recipes", "list", search] as const,
  recipe: (id: string, versionId?: string) => ["recipes", "detail", id, versionId ?? "current"] as const,
  favorites: ["recipes", "favorites"] as const,
};

export const metaQuery = queryOptions({
  queryKey: queryKeys.meta,
  queryFn: ({ signal }) => api<AppMeta>("/meta", { signal }),
  staleTime: Infinity,
});

/** null means "no session yet": not an error, reads stay possible (spec §23.1). */
export const meQuery = queryOptions({
  queryKey: queryKeys.me,
  queryFn: async ({ signal }) => {
    try {
      return await api<Me>("/me", { signal });
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return null;
      throw err;
    }
  },
  staleTime: 60_000,
});

export const pantriesQuery = queryOptions({
  queryKey: queryKeys.pantries,
  queryFn: async ({ signal }) => {
    try {
      return (await api<{ items: PantrySummary[] }>("/pantries", { signal })).items;
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return [];
      throw err;
    }
  },
});

export const sourcesQuery = queryOptions({
  queryKey: queryKeys.sources,
  queryFn: ({ signal }) => api<SourceRegistry>("/sources", { signal }),
  staleTime: 5 * 60_000,
});

export const salesContextsQuery = (q: string) =>
  queryOptions({
    queryKey: queryKeys.salesContexts(q),
    queryFn: ({ signal }) => api<{ items: SalesContext[] }>(`/sales-contexts${q ? `?q=${encodeURIComponent(q)}` : ""}`, { signal }),
  });

/** The guest session is created on the first save, not on the first read (spec §23.1). */
export async function ensureGuestSession(): Promise<Me> {
  return api<Me>("/sessions/guest", { method: "POST" });
}

/** `search` is the canonical query string of the non-private filters (see features/recipes/filters.ts). */
export const recipeListQuery = (search: string) =>
  infiniteQueryOptions({
    queryKey: queryKeys.recipeList(search),
    queryFn: ({ signal, pageParam }) =>
      api<RecipeList>(`/recipes?${search}${pageParam ? `${search ? "&" : ""}cursor=${encodeURIComponent(pageParam)}` : ""}`, { signal }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
  });

export const recipeQuery = (id: string, versionId?: string) =>
  queryOptions({
    queryKey: queryKeys.recipe(id, versionId),
    queryFn: ({ signal }) => api<RecipeDetail>(versionId ? `/recipes/${id}/versions/${versionId}` : `/recipes/${id}`, { signal }),
  });

export const favoritesQuery = queryOptions({
  queryKey: queryKeys.favorites,
  queryFn: ({ signal }) => api<RecipeList>("/favorites", { signal }),
});
