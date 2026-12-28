import type { PriceAttribution, ProductWithPrice } from "@boh/contracts";
import { Fragment } from "react";
import f from "../forms.module.css";

/**
 * Credit line for a price from a real provider: source, licence and link
 * (Open Prices data is ODbL). Renders nothing for manual and demo prices.
 */
export function PriceCredit({ attribution, prefix = " · fonte " }: { attribution: PriceAttribution | null | undefined; prefix?: string }) {
  if (!attribution) return null;
  return (
    <>
      {prefix}
      {attribution.url ? (
        <a href={attribution.url} target="_blank" rel="noopener noreferrer">
          {attribution.label}
        </a>
      ) : (
        attribution.label
      )}
      {attribution.licence ? `, licenza ${attribution.licence}` : ""}
    </>
  );
}

/** Whose prices these are, once under the list instead of on every row. */
export function PriceCredits({ items }: { items: ProductWithPrice[] }) {
  const sources = new Map<string, PriceAttribution>();
  for (const { observation } of items) {
    const a = observation?.attribution;
    if (a) sources.set([a.label, a.url, a.licence].join("|"), a);
  }
  if (sources.size === 0) return null;
  return (
    <p className={f.hint}>
      Prezzi da{" "}
      {[...sources].map(([key, a], i) => (
        <Fragment key={key}>
          <PriceCredit attribution={a} prefix={i ? "; " : ""} />
        </Fragment>
      ))}
      .
    </p>
  );
}
