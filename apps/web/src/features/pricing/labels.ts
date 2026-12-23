import { type NearbyStore, SALES_CONTEXTS_MAX, type SalesContext } from "@boh/contracts";
import { DOT } from "../../lib/text.ts";

export const CHANNEL: Record<SalesContext["channel"], string> = { physical: "Negozio fisico", online: "Catalogo online per questa area" };
export const FULFILLMENT: Record<NonNullable<SalesContext["fulfillment"]>, string> = {
  in_store: "In negozio",
  pickup: "Ritiro",
  delivery: "Consegna",
};

export const contextName = (ctx: Pick<SalesContext, "storeName" | "area" | "retailerName">) =>
  ctx.storeName ?? ctx.area ?? ctx.retailerName ?? "Negozio";

/** Where it is, in a few words. A shop one walks into goes without saying: only the other kinds are named. */
export const contextPlace = (ctx: SalesContext): string[] =>
  [
    ctx.retailerName && ctx.retailerName !== contextName(ctx) ? ctx.retailerName : null,
    ctx.address,
    [ctx.postalCode, ctx.city].filter(Boolean).join(" "),
    ctx.channel === "physical" ? null : CHANNEL[ctx.channel],
    ctx.fulfillment && ctx.fulfillment !== "in_store" ? FULFILLMENT[ctx.fulfillment] : null,
  ].filter((part) => !!part) as string[];

export const contextDetails = (ctx: SalesContext) => contextPlace(ctx).join(DOT);

export const coverageLabel = (ctx: SalesContext) => {
  const n = ctx.coverage?.pricedProducts ?? 0;
  if (n === 0) return "Nessun prezzo disponibile";
  return n === 1 ? "1 cibo con prezzo" : `${n} cibi con prezzo`;
};

export const ONLY_STORE_HINT = "Per ora è l'unico negozio con i prezzi: lo usiamo finché non ne scegli un altro.";

/** The only store with prices, if it is the only one: with several, which one to use is for the person to say.
 * A full page of stores may not be all of them (`SALES_CONTEXTS_MAX`), so then nothing is guessed. */
export function onlyPricedStore(stores: readonly SalesContext[]): SalesContext | null {
  if (stores.length >= SALES_CONTEXTS_MAX) return null;
  const priced = stores.filter((c) => (c.coverage?.pricedProducts ?? 0) > 0);
  return priced.length === 1 ? priced[0]! : null;
}

export const SHOP_KIND: Record<NearbyStore["kind"], string> = { supermarket: "Supermercato", convenience: "Alimentari" };

/** "350 m", "1,2 km": metres to the nearest 10 under a kilometre, then one decimal. The unit never wraps alone. */
export function distanceLabel(meters: number): string {
  if (meters < 995) return `${Math.max(10, Math.round(meters / 10) * 10)}\u00a0m`;
  return `${(Math.round(meters / 100) / 10).toLocaleString("it-IT", { maximumFractionDigits: 1 })}\u00a0km`;
}

/** A store found nearby has the person's own prices only (no chain source is active). */
export const NEARBY_PRICES_NOTE = "I prezzi di questo negozio non sono automatici: li inserisci tu quando fai la spesa.";
