import type { HouseSummary, PantrySummary } from "@boh/contracts";
import type { QueryClient } from "@tanstack/react-query";
import { readPreference, writePreference } from "../../lib/preferences.ts";
import { queryKeys } from "../../lib/queries.ts";
import { houseKeys, houseLabel, type PantryChoice } from "../houses/data.ts";

/** «Boh, dispensa» on one's own pantry, or where the first one is made. */
export const OWN_PANTRY_HREF = "/dispense?mia";
/** «Boh, dispensa» on a pantry of that house, or where its first one is made. */
export const housePantryHref = (houseId: string) => `/dispense?casa=${encodeURIComponent(houseId)}`;

/**
 * Which pantry `/dispense` opens: the last one looked at on this browser, else the one in use for
 * the shopping, else the first (one's own come before the houses'). A saved id that is not among
 * them (deleted, someone else's, a house one left) counts for nothing.
 */
export function pantryToOpen<T extends { id: string }>(items: readonly T[], saved: { last: string | null; inUse: string | null }): T | undefined {
  return items.find((p) => p.id === saved.last) ?? items.find((p) => p.id === saved.inUse) ?? items[0];
}

/**
 * What to call each pantry where they stand side by side: whose it is, and its name only when that
 * is not enough. «La mia», «Casa Milano»; two of one's own have their names, two of a house the
 * house and the name. One's own called «Casa…» next to a house's says it is not the house's.
 */
export function pantryLabels(items: readonly PantryChoice[], houses: readonly HouseSummary[]): Map<string, string> {
  const own = items.filter((p) => p.houseId === null).length;
  return new Map(
    items.map((p) => {
      if (p.houseId === null) {
        if (own === 1) return [p.id, "La mia"];
        return [p.id, houses.length > 0 && houseLabel(p.name) === p.name ? `${p.name} (mia)` : p.name];
      }
      const house = houseLabel(p.houseName ?? "");
      return [p.id, items.filter((x) => x.houseId === p.houseId).length === 1 ? house : `${house} · ${p.name}`];
    }),
  );
}

/** Any house's pantries, whichever the house. */
const housePantries = (q: { queryKey: readonly unknown[] }) => q.queryKey[0] === houseKeys.all[0] && q.queryKey[2] === "pantries";

/**
 * A pantry that is no longer there leaves the lists at once, before the server says so: otherwise
 * `/dispense` would open it again. Only the lists: the pantry's own page is still on screen.
 */
export function forgetPantry(qc: QueryClient, id: string) {
  const without = (cur: PantrySummary[] | undefined) => cur?.filter((p) => p.id !== id);
  qc.setQueryData<PantrySummary[]>(queryKeys.pantries, without);
  qc.setQueriesData<PantrySummary[]>({ predicate: housePantries }, without);
  if (readPreference("lastPantryId") === id) writePreference("lastPantryId", null);
  void qc.invalidateQueries({ queryKey: queryKeys.pantries, exact: true });
  void qc.invalidateQueries({ predicate: housePantries });
  // It may be gone because one is no longer in its house: the house goes too.
  void qc.invalidateQueries({ queryKey: houseKeys.all, exact: true });
}

/** The pantries deleted from this tab: «Indietro» may still come across their pages. */
const deleted = new WeakMap<QueryClient, Set<string>>();
export const markDeleted = (qc: QueryClient, id: string) => void deleted.set(qc, new Set(deleted.get(qc)).add(id));
export const wasDeleted = (qc: QueryClient, id: string) => deleted.get(qc)?.has(id) ?? false;
