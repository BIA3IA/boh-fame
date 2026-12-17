import type { PriceAttribution } from "@boh/contracts";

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
