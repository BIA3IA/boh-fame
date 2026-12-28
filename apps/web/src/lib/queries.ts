import type {
  AiKeyStatus,
  AppMeta,
  CookingProgress,
  CookingRecordList,
  Department,
  DietaryProfile,
  ShoppingList,
  ShoppingListSummary,
  BasicIngredients,
  ImportBatch,
  ImportedRecipeList,
  ImportToCheckList,
  IngredientSuggestResponse,
  LoyaltyCards,
  Me,
  OperatorCatalogQueue,
  OperatorDuplicates,
  OperatorProductLinks,
  OperatorMerges,
  OperatorUnmergePreview,
  MergePreview,
  OperatorQueueSection,
  OwnFoods,
  OwnMergePreview,
  OwnMerges,
  OwnUnmergePreview,
  PantryDetail,
  PantryOutlook,
  PantrySummary,
  RecipeBookmark,
  RecipeBookmarkList,
  RecipeDetail,
  RecipeDraft,
  RecipeList,
  SalesContext,
  SourceRegistry,
  StoreDepartments,
  StoreProducts,
  StoreSuggestions,
} from "@boh/contracts";
import { infiniteQueryOptions, keepPreviousData, queryOptions } from "@tanstack/react-query";
import { api, ApiError } from "./api.ts";

export const queryKeys = {
  meta: ["meta"] as const,
  cookPreview: ["cook-preview"] as const,
  me: ["me"] as const,
  pantries: ["pantries"] as const,
  pantry: (id: string) => ["pantries", id] as const,
  /** Under the pantry: whatever refreshes the pantry refreshes «Da ricomprare» too. */
  pantryOutlook: (id: string) => ["pantries", id, "outlook"] as const,
  sources: ["sources"] as const,
  salesContexts: (q: string) => ["sales-contexts", q] as const,
  salesContextsAll: ["sales-contexts"] as const,
  salesContext: (id: string) => ["sales-contexts", "one", id] as const,
  /** Under "products": a new price refreshes the counts and the rows of its store. */
  storeDepartments: (contextId: string) => ["products", contextId, "departments"] as const,
  storeSuggestions: (contextId: string, q: string) => ["products", contextId, "suggestions", q] as const,
  storeProducts: (contextId: string, filter: StoreFilter) => ["products", contextId, "list", filter.department ?? "", filter.q ?? ""] as const,
  productsAll: ["products"] as const,
  quotes: ["quotes"] as const,
  basics: ["ingredients", "basics"] as const,
  /** One's own private foods, their duplicates and the merges made. */
  ownFoods: ["ingredients", "own"] as const,
  suggest: (q: string) => ["ingredients", "suggest", q] as const,
  recipes: ["recipes"] as const,
  recipeList: (search: string) => ["recipes", "list", search] as const,
  recipe: (id: string, versionId?: string) => ["recipes", "detail", id, versionId ?? "current"] as const,
  favorites: ["recipes", "favorites"] as const,
  /** Under "recipes": editing, deleting or saving a recipe refreshes the home's picks too. */
  today: ["recipes", "today"] as const,
  importedRecipes: ["recipes", "imported"] as const,
  /** Under "recipes": writing a recipe from a bookmark takes it out of «Da completare». */
  bookmarks: ["recipes", "bookmarks"] as const,
  bookmark: (id: string) => ["recipes", "bookmarks", id] as const,
  imports: ["imports"] as const,
  /** «Da controllare», under "imports": whatever changes an import refreshes it too. */
  importsToCheck: ["imports", "to-check"] as const,
  importsToCheckRows: (limit: number) => ["imports", "to-check", limit] as const,
  importBatch: (id: string) => ["imports", "batch", id] as const,
  draft: (id: string) => ["drafts", id] as const,
  search: ["search"] as const,
  estimates: ["estimates"] as const,
  lists: ["lists"] as const,
  list: (id: string) => ["lists", id] as const,
  cookingRecords: ["cooking-records"] as const,
  progress: (versionId: string) => ["cooking-progress", versionId] as const,
  dietary: ["me", "dietary"] as const,
  aiKey: ["me", "ai-key"] as const,
  loyaltyCards: ["me", "loyalty-cards"] as const,
  /** Every catalogue page of the operator: one decision can change the queue, the pairs and the merges. */
  operatorCatalog: ["operator", "catalog"] as const,
  operatorCatalogQueue: ["operator", "catalog", "queue"] as const,
  operatorProductLinks: ["operator", "catalog", "product-links"] as const,
  operatorDuplicates: ["operator", "catalog", "duplicates"] as const,
  operatorMerges: ["operator", "catalog", "merges"] as const,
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

/**
 * No session (401) or no account (ACCOUNT_REQUIRED): pages and pickers that
 * list pantries, lists or history show nothing instead of an error.
 */
export const noAccount = (err: unknown) => err instanceof ApiError && (err.status === 401 || err.code === "ACCOUNT_REQUIRED");

export const pantriesQuery = queryOptions({
  queryKey: queryKeys.pantries,
  queryFn: async ({ signal }) => {
    try {
      return (await api<{ items: PantrySummary[] }>("/pantries", { signal })).items;
    } catch (err) {
      if (noAccount(err)) return [];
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

/**
 * «Da controllare» («Importa»): drafts to check, pages being read and failures, from every import.
 * Polls like `importBatchQuery` below while something is pending.
 */
export const importsToCheckQuery = (limit: number) =>
  queryOptions({
    queryKey: queryKeys.importsToCheckRows(limit),
    queryFn: ({ signal }) => api<ImportToCheckList>(`/recipe-imports/to-check?limit=${limit}`, { signal }),
    // «Mostra le altre»: the rows on screen stay while the longer list comes.
    placeholderData: keepPreviousData,
    refetchInterval: (q) => (q.state.data?.pending ? 2_000 : false),
    refetchIntervalInBackground: false,
  });

/** The account's last imported recipes («Importa»): under "recipes", so saving or deleting one refreshes it. */
export const importedRecipesQuery = queryOptions({
  queryKey: queryKeys.importedRecipes,
  queryFn: ({ signal }) => api<ImportedRecipeList>("/recipe-imports/recipes?limit=4", { signal }),
});

/** «Da completare» (docs/algoritmi/import.md §3.3): the account's bookmarks, newest first. */
export const bookmarksQuery = queryOptions({
  queryKey: queryKeys.bookmarks,
  queryFn: ({ signal }) => api<RecipeBookmarkList>("/recipe-bookmarks", { signal }),
});

export const bookmarkQuery = (id: string) =>
  queryOptions({
    queryKey: queryKeys.bookmark(id),
    queryFn: ({ signal }) => api<RecipeBookmark>(`/recipe-bookmarks/${id}`, { signal }),
  });

/**
 * Polls while something is still pending. TanStack Query pauses interval
 * refetches while the tab is hidden (refetchIntervalInBackground: false).
 */
export const importBatchQuery = (id: string) =>
  queryOptions({
    queryKey: queryKeys.importBatch(id),
    queryFn: ({ signal }) => api<ImportBatch>(`/recipe-imports/${id}`, { signal }),
    refetchInterval: (q) => (q.state.data?.status === "running" ? 2_000 : false),
    refetchIntervalInBackground: false,
  });

export const draftQuery = (id: string) =>
  queryOptions({
    queryKey: queryKeys.draft(id),
    queryFn: ({ signal }) => api<RecipeDraft>(`/recipe-drafts/${id}`, { signal }),
    // Never read again under the form being edited; always read again when the page is opened, since
    // it may have been saved, discarded or put back from the list meanwhile.
    staleTime: Infinity,
    gcTime: 0,
  });

export const pantryDetailQuery = (id: string) =>
  queryOptions({
    queryKey: queryKeys.pantry(id),
    queryFn: ({ signal }) => api<PantryDetail>(`/pantries/${encodeURIComponent(id)}`, { signal }),
    retry: (count, err) => !(err instanceof ApiError && (err.status === 404 || err.status === 401)) && count < 2,
  });

/** «Da tenere sempre» and «Da ricomprare» of a pantry (docs/algoritmi/frigo.md §5.5, A.6). */
export const pantryOutlookQuery = (id: string) =>
  queryOptions({
    queryKey: queryKeys.pantryOutlook(id),
    queryFn: ({ signal }) => api<PantryOutlook>(`/pantries/${encodeURIComponent(id)}/outlook`, { signal }),
    retry: (count, err) => !(err instanceof ApiError && (err.status === 404 || err.status === 401)) && count < 2,
  });

export const salesContextQuery = (id: string) =>
  queryOptions({
    queryKey: queryKeys.salesContext(id),
    queryFn: ({ signal }) => api<SalesContext>(`/sales-contexts/${encodeURIComponent(id)}`, { signal }),
    retry: (count, err) => !(err instanceof ApiError && err.status === 404) && count < 2,
  });

/** What part of a store's foods to read: one department, what a search finds, or all of them. */
export interface StoreFilter {
  department?: Department;
  q?: string;
}

export const storeDepartmentsQuery = (contextId: string) =>
  queryOptions({
    queryKey: queryKeys.storeDepartments(contextId),
    queryFn: ({ signal }) => api<StoreDepartments>(`/sales-contexts/${encodeURIComponent(contextId)}/departments`, { signal }),
  });

/** What to propose for the words of «Aggiungi a mano»; from two letters. */
export const storeSuggestionsQuery = (contextId: string, q: string) =>
  queryOptions({
    queryKey: queryKeys.storeSuggestions(contextId, q),
    queryFn: ({ signal }) => api<StoreSuggestions>(`/sales-contexts/${encodeURIComponent(contextId)}/suggestions?${new URLSearchParams({ q })}`, { signal }),
    staleTime: 60_000,
    // Without them one still writes: not worth waiting for a second try.
    retry: false,
  });

export const storeProductsQuery = (contextId: string, filter: StoreFilter) =>
  infiniteQueryOptions({
    queryKey: queryKeys.storeProducts(contextId, filter),
    queryFn: ({ signal, pageParam }) => {
      const params = new URLSearchParams({ ...filter, ...(pageParam ? { cursor: pageParam } : {}) });
      return api<StoreProducts>(`/sales-contexts/${encodeURIComponent(contextId)}/products${params.size ? `?${params}` : ""}`, { signal });
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
  });

export const basicsQuery = queryOptions({
  queryKey: queryKeys.basics,
  queryFn: ({ signal }) => api<BasicIngredients>("/ingredients/basics", { signal }),
  staleTime: Infinity,
});

export const suggestQuery = (q: string) =>
  queryOptions({
    queryKey: queryKeys.suggest(q),
    queryFn: ({ signal }) => api<IngredientSuggestResponse>(`/ingredients/suggest?q=${encodeURIComponent(q)}`, { signal }),
    staleTime: 60_000,
    enabled: q.trim().length >= 2,
  });

export const listsQuery = queryOptions({
  queryKey: queryKeys.lists,
  queryFn: async ({ signal }) => {
    try {
      return (await api<{ items: ShoppingListSummary[] }>("/shopping-lists", { signal })).items;
    } catch (err) {
      if (noAccount(err)) return [];
      throw err;
    }
  },
});

export const listQuery = (id: string) =>
  queryOptions({
    queryKey: queryKeys.list(id),
    queryFn: ({ signal }) => api<ShoppingList>(`/shopping-lists/${encodeURIComponent(id)}`, { signal }),
    retry: (count, err) => !(err instanceof ApiError && (err.status === 404 || err.status === 401)) && count < 2,
  });

export const cookingRecordsQuery = queryOptions({
  queryKey: queryKeys.cookingRecords,
  queryFn: async ({ signal }) => {
    try {
      return (await api<CookingRecordList>("/cooking-records", { signal })).items;
    } catch (err) {
      if (noAccount(err)) return [];
      throw err;
    }
  },
});

/** null without a session: progress then lives only in this tab. */
export const progressQuery = (versionId: string) =>
  queryOptions({
    queryKey: queryKeys.progress(versionId),
    queryFn: async ({ signal }) => {
      try {
        return await api<CookingProgress>(`/cooking-progress/${encodeURIComponent(versionId)}`, { signal });
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) return null;
        throw err;
      }
    },
    staleTime: Infinity,
  });

/** The chains whose card this person has: accounts only. */
export const loyaltyCardsQuery = queryOptions({
  queryKey: queryKeys.loyaltyCards,
  queryFn: ({ signal }) => api<LoyaltyCards>("/me/loyalty-cards", { signal }),
});

/** The account's own AI key, for TikTok: provider, last 4 characters, date and state. Never the key. */
export const aiKeyQuery = queryOptions({
  queryKey: queryKeys.aiKey,
  queryFn: ({ signal }) => api<AiKeyStatus>("/me/ai-key", { signal }),
});

/** Allergies and foods not eaten: accounts only. A visitor reads an empty profile, never an error. */
export const dietaryQuery = queryOptions({
  queryKey: queryKeys.dietary,
  queryFn: async ({ signal }): Promise<DietaryProfile> => {
    try {
      return await api<DietaryProfile>("/me/dietary", { signal });
    } catch (err) {
      if (noAccount(err)) return { allergens: [], avoidedIngredients: [] };
      throw err;
    }
  },
});

/** Operator catalogue queue (docs/algoritmi/alimenti.md §3.4, §6.8, §10 step 9a). */
export const operatorCatalogQueueQuery = (limits: Partial<Record<OperatorQueueSection, number>> = {}) => {
  const params = new URLSearchParams(Object.entries(limits).map(([section, n]) => [section, String(n)]));
  return queryOptions({
    queryKey: [...queryKeys.operatorCatalogQueue, limits] as const,
    queryFn: ({ signal }) => api<OperatorCatalogQueue>(`/operator/catalog/queue${params.size ? `?${params}` : ""}`, { signal }),
    retry: (count, err) => !(err instanceof ApiError && (err.status === 401 || err.status === 403)) && count < 1,
  });
};

const isDenied = (err: unknown) => err instanceof ApiError && (err.status === 401 || err.status === 403);

/** The loaded products linked from their name (docs/algoritmi/prodotti.md §4). */
export const operatorProductLinksQuery = ({ q, limit }: { q: string; limit: number }) => {
  const params = new URLSearchParams({ ...(q ? { q } : {}), limit: String(limit) });
  return queryOptions({
    queryKey: [...queryKeys.operatorProductLinks, q, limit] as const,
    queryFn: ({ signal }) => api<OperatorProductLinks>(`/operator/catalog/product-links?${params}`, { signal }),
    retry: (count, err) => !isDenied(err) && count < 1,
  });
};

/** The suspicious pairs, and those told apart (docs/algoritmi/alimenti.md §3.6). */
export const operatorDuplicatesQuery = (limits: { pairs: number; distinct: number }) =>
  queryOptions({
    queryKey: [...queryKeys.operatorDuplicates, limits] as const,
    queryFn: ({ signal }) => api<OperatorDuplicates>(`/operator/catalog/duplicates?pairs=${limits.pairs}&distinct=${limits.distinct}`, { signal }),
    retry: (count, err) => !isDenied(err) && count < 1,
  });

/** The merges in force, latest first. */
export const operatorMergesQuery = (limit: number) =>
  queryOptions({
    queryKey: [...queryKeys.operatorMerges, limit] as const,
    queryFn: ({ signal }) => api<OperatorMerges>(`/operator/catalog/merges?limit=${limit}`, { signal }),
    retry: (count, err) => !isDenied(err) && count < 1,
  });

/** What a merge would do, computed by the server on the rows of now: never from the cache. */
export const mergePreviewQuery = (sourceId: string, targetId: string) =>
  queryOptions({
    queryKey: [...queryKeys.operatorCatalog, "merge-preview", sourceId, targetId] as const,
    queryFn: ({ signal }) => api<MergePreview>(`/operator/catalog/merges/preview?sourceId=${sourceId}&targetId=${targetId}`, { signal }),
    retry: false,
    gcTime: 0,
  });

export const unmergePreviewQuery = (mergeId: string) =>
  queryOptions({
    queryKey: [...queryKeys.operatorCatalog, "unmerge-preview", mergeId] as const,
    queryFn: ({ signal }) => api<OperatorUnmergePreview>(`/operator/catalog/merges/${mergeId}/undo`, { signal }),
    retry: false,
    gcTime: 0,
  });

export const ownFoodsQuery = queryOptions({
  queryKey: [...queryKeys.ownFoods, "foods"] as const,
  queryFn: ({ signal }) => api<OwnFoods>("/ingredients/own", { signal }),
});

export const ownMergesQuery = queryOptions({
  queryKey: [...queryKeys.ownFoods, "merges"] as const,
  queryFn: ({ signal }) => api<OwnMerges>("/ingredients/own/merges", { signal }),
});

export const ownMergePreviewQuery = (sourceId: string, targetId: string) =>
  queryOptions({
    queryKey: [...queryKeys.ownFoods, "merge-preview", sourceId, targetId] as const,
    queryFn: ({ signal }) => api<OwnMergePreview>(`/ingredients/own/merges/preview?sourceId=${sourceId}&targetId=${targetId}`, { signal }),
    retry: false,
    gcTime: 0,
  });

export const ownUnmergePreviewQuery = (mergeId: string) =>
  queryOptions({
    queryKey: [...queryKeys.ownFoods, "unmerge-preview", mergeId] as const,
    queryFn: ({ signal }) => api<OwnUnmergePreview>(`/ingredients/own/merges/${mergeId}/undo`, { signal }),
    retry: false,
    gcTime: 0,
  });
