import type { SalesContext } from "@boh/contracts";

export const CHANNEL: Record<SalesContext["channel"], string> = { physical: "Negozio fisico", online: "Catalogo online per questa area" };
export const FULFILLMENT: Record<NonNullable<SalesContext["fulfillment"]>, string> = {
  in_store: "In negozio",
  pickup: "Ritiro",
  delivery: "Consegna",
};

export const contextName = (ctx: Pick<SalesContext, "storeName" | "area" | "retailerName">) =>
  ctx.storeName ?? ctx.area ?? ctx.retailerName ?? "Negozio";

export const contextDetails = (ctx: SalesContext) =>
  [ctx.retailerName && ctx.retailerName !== ctx.storeName ? ctx.retailerName : null, ctx.city, ctx.postalCode, CHANNEL[ctx.channel], ctx.fulfillment ? FULFILLMENT[ctx.fulfillment] : null]
    .filter(Boolean)
    .join(" · ");

export const coverageLabel = (ctx: SalesContext) => {
  const n = ctx.coverage?.pricedProducts ?? 0;
  if (n === 0) return "Nessun prezzo disponibile";
  return n === 1 ? "1 prodotto con prezzo" : `${n} prodotti con prezzo`;
};
