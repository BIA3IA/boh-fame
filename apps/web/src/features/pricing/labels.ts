import { type NearbyStore, type PriceObservation, SALES_CONTEXTS_MAX, type SalesContext } from "@boh/contracts";
import { DOT } from "../../lib/text.ts";
import { euro } from "./format.ts";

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

/** The offer of a price, in words: «In offerta a 1,99 € fino al 31 dicembre, con carta»; null when there is none now. */
export function offerLabel(o: Pick<PriceObservation, "price" | "promotion" | "offerOnly">, now = new Date()): string | null {
  const p = o.promotion;
  if (!p || (p.validUntil && new Date(p.validUntil) <= now)) return null;
  const card = p.requiresLoyaltyCard ? ", con carta" : "";
  if (p.description) return `${p.description}${card}`;
  // The price of the row is already the offer's when the chain says nothing else.
  const price = !o.offerOnly && p.modeled && p.priceCents !== null && p.priceCents < o.price.amountCents ? ` a ${euro(p.priceCents)}` : "";
  const until = p.validUntil ? ` fino al ${new Date(p.validUntil).toLocaleDateString("it-IT", { day: "numeric", month: "long", timeZone: "Europe/Rome" })}` : "";
  return `In offerta${price}${until}${card}`;
}

/**
 * A product that stands in for what the shop doesn't have (docs/algoritmi/spesa.md §5.6), said on the
 * row that asked for the food. `needs`: how many the row has. Null when it is just that food.
 */
export function insteadText(substitutes: ReadonlyArray<{ name: string }> | undefined, needs = 1): string | null {
  if (!substitutes?.length) return null;
  const by = [...new Set(substitutes.map((x) => x.name))].join(" e ");
  const missing = substitutes.length < needs ? "in parte non c'è qui: al suo posto" : substitutes.length > 1 ? "non li troviamo qui: al loro posto" : "non lo troviamo qui: al suo posto";
  return `${missing} ${by}, controlla l'etichetta`;
}
