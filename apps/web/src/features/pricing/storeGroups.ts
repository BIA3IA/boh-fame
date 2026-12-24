import type { SalesContext } from "@boh/contracts";
import { normaliseShopText, recognizeChain } from "@boh/domain";
import { observedLabel } from "./format.ts";
import { contextName } from "./labels.ts";

/** The stores of one chain, or one store alone. The first is the one with most prices. */
export interface StoreGroup {
  key: string;
  /** Null for a store of no chain. */
  chain: string | null;
  stores: SalesContext[];
}

const pricedCount = (ctx: SalesContext) => ctx.coverage?.pricedProducts ?? 0;

/** The chain of a store: the one it is tied to, or the one in its name (an uploaded store has only that). */
export const chainOf = (ctx: SalesContext): string | null => recognizeChain({ brand: ctx.retailerName, name: contextName(ctx) }) ?? ctx.retailerName;

/** The stores by chain, the ones with most prices first, both the chains and the stores inside them. */
export function groupStores(stores: readonly SalesContext[]): StoreGroup[] {
  const groups = new Map<string, StoreGroup>();
  // With as many prices, a shop one walks into comes before the chain's site.
  const online = (ctx: SalesContext) => Number(ctx.channel === "online");
  for (const ctx of [...stores].sort((a, b) => pricedCount(b) - pricedCount(a) || online(a) - online(b))) {
    const chain = chainOf(ctx);
    const key = chain ? `chain:${normaliseShopText(chain)}` : ctx.id;
    const group = groups.get(key);
    if (group) group.stores.push(ctx);
    else groups.set(key, { key, chain, stores: [ctx] });
  }
  return [...groups.values()];
}

/** The store of a chain that knows clearly more prices than every other one, if there is one. */
export function richestOf(group: StoreGroup): SalesContext | null {
  const [first, second] = group.stores;
  return first && second && pricedCount(first) > pricedCount(second) ? first : null;
}

/** Another store of the same chain that knows many more prices than this one: worth a look. */
export function fullerThan(ctx: SalesContext, stores: readonly SalesContext[]): SalesContext | null {
  const chain = chainOf(ctx);
  if (!chain) return null;
  const best = groupStores([ctx, ...stores.filter((s) => s.id !== ctx.id)]).find((g) => g.stores.includes(ctx))!.stores[0]!;
  return best.dataMode === ctx.dataMode && priceLevel(best) > priceLevel(ctx) ? best : null;
}

/**
 * What tells a store from the others of its chain: its name without the chain's («Esselunga Pavia»
 * under «Esselunga» is «Pavia»), or its address when it has no name of its own. That the prices of
 * its site are only indicative is said beside it, not in the name.
 */
export function nameInChain(ctx: SalesContext, chain: string): string {
  const name = contextName(ctx);
  if (normaliseShopText(name) === normaliseShopText(chain)) return ctx.address ?? ctx.city ?? name;
  if (!name.toLowerCase().startsWith(`${chain.toLowerCase()} `)) return name;
  const rest = name.slice(chain.length).replace(/^[\s,–-]+/, "").replace(/, prezzi indicativi$/, "");
  return rest ? rest[0]!.toUpperCase() + rest.slice(1) : name;
}

/** The name of a store away from its chain's card, with where it is: many are called just like the chain. */
export function fullName(ctx: SalesContext): string {
  const name = contextName(ctx);
  const apart = nameInChain(ctx, name);
  return apart === name ? name : `${name}, ${apart}`;
}

/** How much of the price list we know, 0 to 3. */
export type PriceLevel = 0 | 1 | 2 | 3;

/** From here on most of what one cooks has a price; under the second, most of it doesn't. */
const WIDE_LIST = 1000;
const PART_OF_LIST = 200;

export function priceLevel(ctx: SalesContext): PriceLevel {
  const n = pricedCount(ctx);
  return n >= WIDE_LIST ? 3 : n >= PART_OF_LIST ? 2 : n > 0 ? 1 : 0;
}

export const LEVEL_LABEL: Record<PriceLevel, string> = {
  0: "Ancora nessun prezzo",
  1: "Pochi prezzi",
  2: "Una parte del listino",
  3: "Listino ampio",
};

const romeDay = (d: Date) => Date.parse(new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Rome" }).format(d));

/** "Aggiornato ieri", "Aggiornato 5 giorni fa", then the date; null when no price was ever seen. */
export function freshLabel(ctx: SalesContext, now = new Date()): string | null {
  const last = ctx.coverage?.lastObservedAt;
  if (!last || pricedCount(ctx) === 0) return null;
  const days = Math.round((romeDay(now) - romeDay(new Date(last))) / 86_400_000);
  if (days <= 0) return "Aggiornato oggi";
  if (days === 1) return "Aggiornato ieri";
  if (days < 14) return `Aggiornato ${days} giorni fa`;
  return `Aggiornato il ${observedLabel(last, "date").replaceAll(" ", "\u00a0")}`;
}
