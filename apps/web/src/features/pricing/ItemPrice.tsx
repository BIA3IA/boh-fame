import type { PurchaseLine } from "@boh/contracts";
import { Segmented } from "../../components/ui/Segmented.tsx";
import type { HaveOrBuy } from "./costView.ts";
import { euro, qtyLabel } from "./format.ts";
import styles from "./item-price.module.css";

/**
 * The pieces a row with a price shares with the shopping list (docs/design.md, «Una riga con il
 * prezzo»): the price at the end of the row, and «Ce l'ho» / «Lo compro» for what has no amount.
 */

/** Whether a price is an estimate: sold by weight, from an indicative source, or packages counted as the recipe does. */
export const isEstimate = (line: Pick<PurchaseLine, "variableWeight" | "indicativeSource" | "packagesAssumed">) =>
  line.variableWeight || !!line.indicativeSource || !!line.packagesAssumed;

/** «2 × 1,29 €», «300 g a peso»; nothing for one package at its price. */
export function packsText(line: Pick<PurchaseLine, "variableWeight" | "purchased" | "packages" | "appliedPriceCents">): string | null {
  if (line.variableWeight) return `${qtyLabel(line.purchased)} a peso`;
  return line.packages > 1 ? `${line.packages}\u00a0×\u00a0${euro(line.appliedPriceCents)}` : null;
}

/**
 * The price at the end of a row. `counted`: it is in the total, and reads as strong as the total;
 * otherwise it is what one would spend, muted, with «se lo compri» under it. `approx`: one package
 * for an amount nobody wrote (q.b.), an estimate like in the shopping list.
 */
export function LinePrice({ line, counted, approx = false }: { line: PurchaseLine; counted: boolean; approx?: boolean }) {
  const packs = packsText(line);
  const offer = line.appliedPriceCents < line.basePriceCents;
  return (
    <span className={styles.price} data-counted={counted || undefined}>
      <span className={`${styles.value} num`}>
        {approx || isEstimate(line) ? "circa " : ""}
        {euro(line.estimatedCostCents)}
      </span>
      {packs ? <span className={styles.small}>{packs}</span> : null}
      {offer ? (
        <span className={styles.small}>
          in offerta, prima <s>{euro(line.basePriceCents)}</s>
          {line.packages > 1 ? " l'una" : ""}
        </span>
      ) : null}
      {counted ? null : <span className={styles.small}>se lo compri</span>}
    </span>
  );
}

/**
 * «Ce l'ho» / «Lo compro» on the row of something whose amount only the person knows: q.b., a pantry
 * lot without an amount. Pressing the chosen one takes the answer back. Without `canBuy` only
 * «Ce l'ho» can be said.
 */
export function HaveOrBuyChoice({ name, value, canBuy, onChange }: { name: string; value: HaveOrBuy | null; canBuy: boolean; onChange: (v: HaveOrBuy | null) => void }) {
  return (
    <div className={styles.choice}>
      <Segmented<HaveOrBuy>
        label={`${name}: ce l'hai o lo compri?`}
        value={value}
        onChange={onChange}
        onClear={() => onChange(null)}
        fill="words"
        options={canBuy ? [{ value: "have", label: "Ce l'ho" }, { value: "buy", label: "Lo compro" }] : [{ value: "have", label: "Ce l'ho" }]}
      />
    </div>
  );
}
