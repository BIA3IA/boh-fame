import type { HouseDetail, HouseInvite, HouseSummary, ItemAuthor, Ownership, PantrySummary, ShoppingListSummary } from "@boh/contracts";
import { queryOptions, useQueries, useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "../../lib/api.ts";
import { usePreference } from "../../lib/preferences.ts";
import { meQuery, noAccount, pantriesQuery } from "../../lib/queries.ts";
import { pollDelay } from "../rooms/data.ts";

/**
 * Houses (docs/algoritmi/condivisione.md): a few people with an account who
 * share pantries and shopping lists. An open house list polls every 4 s and a
 * house pantry every 15 s (§10.2), only while the tab is visible, slower after
 * errors. The server answers 304 to an unchanged list (ETag, `no-cache`), and
 * the browser turns that back into the body it already has, as for rooms.
 */
export const LIST_POLL_MS = 4_000;
export const PANTRY_POLL_MS = 15_000;

export const houseKeys = {
  all: ["houses"] as const,
  one: (id: string) => ["houses", id] as const,
  invites: (id: string) => ["houses", id, "invites"] as const,
  pantries: (id: string) => ["houses", id, "pantries"] as const,
  lists: (id: string) => ["houses", id, "lists"] as const,
};

/** A house one left, or that was deleted, answers 404 to everything: no retries, no polling. */
export const gone = (err: unknown) => err instanceof ApiError && (err.status === 404 || err.status === 401 || err.status === 403);

export const housesQuery = queryOptions({
  queryKey: houseKeys.all,
  queryFn: async ({ signal }) => {
    try {
      return await api<{ items: HouseSummary[]; maxHouses: number }>("/houses", { signal });
    } catch (err) {
      if (noAccount(err)) return { items: [], maxHouses: 0 };
      throw err;
    }
  },
});

export const houseQuery = (id: string) =>
  queryOptions({
    queryKey: houseKeys.one(id),
    queryFn: ({ signal }) => api<HouseDetail>(`/houses/${encodeURIComponent(id)}`, { signal }),
    retry: (count, err) => !gone(err) && count < 2,
  });

export const houseInvitesQuery = (id: string) =>
  queryOptions({
    queryKey: houseKeys.invites(id),
    queryFn: async ({ signal }) => (await api<{ items: HouseInvite[] }>(`/houses/${encodeURIComponent(id)}/invites`, { signal })).items,
    retry: (count, err) => !gone(err) && count < 2,
  });

export const housePantriesQuery = (id: string) =>
  queryOptions({
    queryKey: houseKeys.pantries(id),
    queryFn: async ({ signal }) => (await api<{ items: PantrySummary[] }>(`/houses/${encodeURIComponent(id)}/pantries`, { signal })).items,
    retry: (count, err) => !gone(err) && count < 2,
  });

/** The house's lists change while someone shops: the overview follows at the pantry pace. */
export const houseListsQuery = (id: string) =>
  queryOptions({
    queryKey: houseKeys.lists(id),
    queryFn: async ({ signal }) => (await api<{ items: ShoppingListSummary[] }>(`/houses/${encodeURIComponent(id)}/shopping-lists`, { signal })).items,
    refetchInterval: (q) => (gone(q.state.error) ? false : pollDelay(q.state.fetchFailureCount, PANTRY_POLL_MS)),
    refetchIntervalInBackground: false,
    retry: (count, err) => !gone(err) && count < 2,
  });

/** Polling for one list or pantry: only a house's, and never after a 404 (§10.2). */
export function housePoll(base: number) {
  return (q: { state: { data?: { owner: Ownership } | undefined; error: unknown; fetchFailureCount: number } }) =>
    q.state.data?.owner.kind === "house" && !gone(q.state.error) ? pollDelay(q.state.fetchFailureCount, base) : false;
}

/** «Casa Milano», «Casa NonLoSo», but «La nostra casa» and «Casetta»: a house's name where nothing else says it is a house. */
export const houseLabel = (name: string) => (/\b(casa|casetta|casina)\b/i.test(name) ? name : `Casa ${name}`);

/** «Mie» or a house: what Liste and Calendario show. */
export type Scope = { kind: "me" } | { kind: "house"; house: HouseSummary };

/**
 * The last choice is remembered per person in this browser (§3.3). A house one
 * left, or that was deleted, falls back to «Mie» without an error.
 */
export function useScope(): { scope: Scope; houses: HouseSummary[]; setScope: (houseId: string | null) => void; ready: boolean } {
  const me = useQuery(meQuery);
  const houses = useQuery(housesQuery);
  const [saved, setSaved] = usePreference(`owner.${me.data?.principalId ?? "nobody"}`);
  const items = houses.data?.items ?? [];
  const house = saved ? items.find((h) => h.id === saved) : undefined;
  return {
    scope: house ? { kind: "house", house } : { kind: "me" },
    houses: items,
    setScope: setSaved,
    // An answer that failed and is asked again (another reader mounts) is pending once more, but not
    // new: a page that waited for it again would unmount that reader, and so on without end.
    ready: (houses.isFetched || !houses.isPending) && !me.isPending,
  };
}

/** A pantry one can use, with the house's name when it is a house's: stocks of different houses never add up (§3.3). */
export type PantryChoice = { id: string; name: string; label: string; houseId: string | null; houseName: string | null; version: number };

/**
 * Every pantry the person sees: their own, then those of their houses. Quotes,
 * personal lists and «Ho cucinato» may use any of them (§7.4); a house list only
 * its house's (`usePantryOptions`).
 */
export function useAllPantries(): {
  ready: boolean;
  items: PantryChoice[];
  houses: HouseSummary[];
  /** The houses that surely have no pantry yet: not those whose answer failed. */
  without: HouseSummary[];
  /** The houses whose answer is still on its way. */
  waiting: HouseSummary[];
  /** Something could not be read, so a pantry may be missing from `items`. */
  error: unknown;
  /** One's own are known, or could not be read. */
  ownReady: boolean;
  ownError: unknown;
  retry: () => void;
} {
  const me = useQuery(meQuery);
  const account = Boolean(me.data && me.data.kind !== "guest");
  const mine = useQuery(pantriesQuery);
  const houses = useQuery({ ...housesQuery, enabled: account });
  const list = account ? (houses.data?.items ?? []) : [];
  const housePantries = useQueries({ queries: list.map((h) => housePantriesQuery(h.id)) });
  const items: PantryChoice[] = [
    ...(mine.data ?? []).map((p) => ({ id: p.id, name: p.name, label: p.name, houseId: null, houseName: null, version: p.version })),
    ...list.flatMap((h, i) => (housePantries[i]?.data ?? []).map((p) => ({ id: p.id, name: p.name, label: `${p.name} (${houseLabel(h.name)})`, houseId: h.id, houseName: h.name, version: p.version }))),
  ];
  const ready = !mine.isPending && !me.isPending && (!account || (!houses.isPending && housePantries.every((q) => !q.isPending)));
  // A house one has just left answers 404: it is not a failure, it has nothing to show.
  const failed = [mine, ...(account ? [houses] : []), ...housePantries].filter((q) => q.isError && q.data === undefined && !gone(q.error));
  return {
    ready,
    items,
    houses: list,
    // Nor a house one is no longer in, whose list was emptied here and now answers 404.
    without: list.filter((_, i) => housePantries[i]?.data?.length === 0 && !gone(housePantries[i].error)),
    waiting: list.filter((_, i) => housePantries[i]?.isPending),
    error: failed[0]?.error ?? null,
    ownReady: !mine.isPending && !me.isPending,
    ownError: failed.includes(mine) ? mine.error : null,
    retry: () => failed.forEach((q) => void q.refetch()),
  };
}

/** The pantries a list may be computed with (§7.4): a house list only its house's, a personal list any. */
export function usePantryOptions(owner: Ownership): { value: string; label: string }[] {
  const all = useAllPantries();
  return all.items
    .filter((p) => (owner.kind === "house" ? p.houseId === owner.houseId : true))
    .map((p) => ({ value: p.id, label: owner.kind === "house" ? p.name : p.label }));
}

/**
 * The pantry the ideas (home, wheel) look at for food to use soon (docs/algoritmi/frigo.md §8.1):
 * the one in use, else the only one there is, when all of them could be read. With several and none
 * chosen, none: a recipe must not ask for the food of another home. `version` says when what it
 * holds changed.
 */
export function useIdeasPantry(): { ready: boolean; pantry: { id: string; version: number } | null } {
  const [preferred] = usePreference("pantryId");
  const { ready, items, error } = useAllPantries();
  const chosen = items.find((p) => p.id === preferred);
  const pantry = chosen ?? (ready && !error && items.length === 1 ? items[0]! : null);
  return { ready: ready || !!chosen, pantry: pantry && { id: pantry.id, version: pantry.version } };
}

/** How long the ideas wait to know the pantry: then they come without it. */
const PANTRY_WAIT_MS = 1_000;

/**
 * `useIdeasPantry` for ideas that show by themselves (home): they wait a moment, not for a slow or
 * failing answer. Once they came without a pantry they stay so, or they would change under the eyes.
 */
export function usePantryInTime(): ReturnType<typeof useIdeasPantry> {
  const { ready, pantry } = useIdeasPantry();
  const [without, setWithout] = useState(false);
  const none = ready && !pantry;
  useEffect(() => {
    if (without || (ready && !none)) return;
    if (none) return setWithout(true);
    const t = window.setTimeout(() => setWithout(true), PANTRY_WAIT_MS);
    return () => window.clearTimeout(t);
  }, [without, ready, none]);
  return without ? { ready: true, pantry: null } : { ready, pantry };
}

/** The same for ideas asked with a button (wheel): the wait starts when it is pressed. */
export function usePantryOnPress(): () => Promise<{ id: string } | null> {
  const now = useIdeasPantry();
  const latest = useRef(now);
  const arrived = useRef<(() => void) | null>(null);
  useEffect(() => {
    latest.current = now;
    if (now.ready) arrived.current?.();
  });
  return useCallback(async () => {
    if (!latest.current.ready)
      await new Promise<void>((resolve) => {
        const t = window.setTimeout(resolve, PANTRY_WAIT_MS);
        arrived.current = () => {
          window.clearTimeout(t);
          resolve();
        };
      });
    return latest.current.pantry;
  }, []);
}

const timeFmt = new Intl.DateTimeFormat("it-IT", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Rome" });
const dayFmt = new Intl.DateTimeFormat("it-IT", { day: "numeric", month: "short", timeZone: "Europe/Rome" });
const dayKey = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Rome" });

/** «alle 18:42» today, «il 3 dic alle 18:42» on another day. */
export function whenLabel(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const same = dayKey.format(d) === dayKey.format(now);
  return same ? `alle ${timeFmt.format(d)}` : `il ${dayFmt.format(d)} alle ${timeFmt.format(d)}`;
}

/**
 * Who wrote or ticked a row of a house list (§6.2, §6.4): a name, a name of
 * someone who left, or nobody any more (account deleted).
 */
export function authorLabel(a: ItemAuthor): string {
  if (a.name === null) return "una persona che non è più in casa";
  return a.inHouse ? a.name : `${a.name} (non è più in casa)`;
}

export const memberCountLabel = (n: number) => (n === 1 ? "1 persona" : `${n} persone`);

/** The token travels in the fragment, like the rooms' (§5.1): never in a server log. */
export const houseInviteLink = (token: string) => `${window.location.origin}/casa/invito#${token}`;

/**
 * Why a list's pantry changed without a recalculation (§6.2, §7.4). Both mean
 * the rows may lack what that pantry covered.
 */
export const LIST_NOTICES = {
  pantry_left_house: "Calcolata con la dispensa di una casa in cui non sei più: ricalcolala con una delle tue, o senza dispensa, per sapere cosa manca davvero.",
  pantry_not_in_house:
    "La dispensa con cui era calcolata non è di questa casa, quindi l'abbiamo tolta: la casa non vede le dispense personali. Ricalcola la lista con una dispensa di casa, o senza, per sapere cosa manca davvero.",
} as const;
