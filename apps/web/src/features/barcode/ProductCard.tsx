import type { BarcodeLookup, IngredientRef } from "@boh/contracts";
import { type ReactNode, type Ref, useId } from "react";
import { Button } from "../../components/ui/Button.tsx";
import { cap, DOT, keepUnits } from "../../lib/text.ts";
import f from "../forms.module.css";
import { euro, observedLabel, qtyLabel } from "../pricing/format.ts";
import { PriceCredit } from "../pricing/PriceCredit.tsx";
import styles from "./barcode.module.css";
import { spacedCode } from "./code.ts";
import { allergenNames, labelText } from "./labelText.ts";
import type { Scan } from "./useLookup.ts";

/**
 * What was read: the product, whose words they are, its allergens and its price here
 * (codice-a-barre.md §1). Nothing is saved from here; the page around it does that.
 */
export function ProductCard({
  ref,
  scan,
  chosen,
  onPick,
  inList = false,
  children,
}: {
  ref?: Ref<HTMLElement>;
  scan: Scan;
  chosen: IngredientRef | null;
  onPick: (food: IngredientRef) => void;
  /** In a shopping list a row is looked for: there is no ingredient to choose under it. */
  inList?: boolean;
  children?: ReactNode;
}) {
  const titleId = useId();
  const { code, lookup } = scan;
  const product = lookup?.product ?? null;
  const food = lookup?.food;
  const size = product ? (product.packageLabel ?? (product.netQuantity ? qtyLabel(product.netQuantity) : null)) : null;
  const sub = [product?.brand, size ? keepUnits(size) : null].filter((x) => !!x).join(DOT);
  const price = lookup?.prices[0];
  const warning = food?.allergenWarning;
  return (
    <section ref={ref} tabIndex={-1} aria-labelledby={titleId} className={styles.product}>
      <h3 id={titleId} className={styles.productName}>
        {product ? cap(product.name) : <>Codice <span className="num">{spacedCode(code.gtin)}</span></>}
      </h3>
      {sub ? <p className={styles.productSub}>{sub}</p> : null}
      {product ? null : <p className={styles.productText}>{unknownText(scan, inList)}</p>}
      {food?.isFood === false ? <p className={styles.productText}>È segnato come «non è un alimento».{inList ? null : " Se non è giusto, scegli l'ingrediente qui sotto."}</p> : null}
      {warning?.ingredientName && warning.allergens.length ? (
        <p className={styles.notice}>
          Questo prodotto dichiara {allergenNames(warning.allergens)}, «{warning.ingredientName}» no. {inList ? "Controlla l'etichetta prima di prenderlo." : "Puoi sceglierlo lo stesso, ma la prossima volta te lo chiediamo di nuovo."}
        </p>
      ) : null}
      {product?.declaredAllergens ? (
        <p className={styles.productText}>{labelText(product.declaredAllergens, product.allergensAttribution?.label ?? "l'etichetta")}</p>
      ) : warning && !product ? (
        <p className={styles.productText}>{labelText({ contains: warning.allergens, mayContain: warning.mayContain, incomplete: warning.incomplete }, warning.attribution.label)}</p>
      ) : null}
      {price ? (
        <p className={styles.productText}>
          <strong>{euro(price.observation.price.amountCents)}</strong> nel tuo negozio, {observedLabel(price.observation.observedAt, price.observation.observedAtPrecision)}
          {price.packageMismatch ? ", ma per una confezione diversa" : null}
          {price.observation.sourceType === "manual" ? ", inserito da te" : null}
          {price.observation.attribution ? <PriceCredit attribution={price.observation.attribution} prefix=", prezzo da " /> : null}.
        </p>
      ) : null}
      {!chosen && food?.candidates.length ? (
        <div className={styles.candidates} role="group" aria-label="Forse è">
          <span>Forse è</span>
          {food.candidates.map((c) => (
            <Button key={c.ingredientId} variant="secondary" onClick={() => onPick({ id: c.ingredientId, name: c.name })}>
              {cap(c.name)}
            </Button>
          ))}
        </div>
      ) : null}
      {product?.attribution ? (
        <p className={f.hint}>
          <PriceCredit attribution={product.attribution} prefix="Dati prodotto: " />
        </p>
      ) : !product && warning ? (
        <p className={f.hint}>
          <PriceCredit attribution={warning.attribution} prefix="Dati: " />
        </p>
      ) : product?.allergensAttribution ? (
        <p className={f.hint}>
          <PriceCredit attribution={product.allergensAttribution} prefix="Allergeni: " />
        </p>
      ) : product?.source === "yours" ? (
        <p className={f.hint}>Come l'hai scritto tu.</p>
      ) : null}
      {children}
    </section>
  );
}

function unknownText({ code, lookup }: Scan, inList: boolean): string {
  if (inList) {
    if (!lookup) return "Non siamo riusciti a cercare che prodotto è.";
    if (lookup.food.proposal) return "Il prodotto non lo conosciamo, l'ingrediente sì.";
    if (lookup.outcome === "source_unavailable") return "Ora non riusciamo a cercarlo fuori dai nostri dati.";
    return code.kind === "store_internal" ? "È un codice stampato dal negozio." : "Non lo conosciamo ancora.";
  }
  if (!lookup) return "Non siamo riusciti a cercarlo. Scegli tu l'ingrediente qui sotto.";
  if (lookup.food.proposal) return "Il prodotto non lo conosciamo, l'ingrediente sì.";
  if (lookup.outcome === "source_unavailable") return "Ora non riusciamo a cercarlo fuori dai nostri dati. Scegli tu l'ingrediente qui sotto, o riprova tra poco.";
  if (code.kind === "store_internal") return "È un codice stampato dal negozio: scegli tu l'ingrediente qui sotto.";
  return "Non lo conosciamo ancora. Scegli tu l'ingrediente qui sotto: la prossima volta ce lo ricordiamo.";
}
