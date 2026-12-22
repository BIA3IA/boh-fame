import { ScanBarcode } from "lucide-react";
import { useState } from "react";
import { Button } from "../../components/ui/Button.tsx";
import { Icon } from "../../components/ui/Icon.tsx";
import { BarcodeButton } from "../barcode/BarcodeButton.tsx";
import { type ScannedCode, spacedCode } from "../barcode/code.ts";
import styles from "./pantry.module.css";

/** The barcode beside the add field: an icon, with its words for whoever cannot see it. */
export function BarcodeToggle({ open, panelId, onToggle }: { open: boolean; panelId: string; onToggle: () => void }) {
  return (
    <Button
      variant="secondary"
      className={styles.iconButton}
      aria-label="Aggiungi con il codice"
      title="Aggiungi con il codice"
      aria-expanded={open}
      aria-controls={open ? panelId : undefined}
      onClick={onToggle}
    >
      <Icon as={ScanBarcode} />
    </Button>
  );
}

/**
 * «Aggiungi con il codice» in a pantry (`codice-a-barre.md` §1). This step reads the code (camera
 * or by hand) and checks it; finding the product behind it is the next steps' job (§3, §4, work
 * order 2–4). Until then the code is shown and you pick the food yourself, as for a code nobody
 * knows (§5). Nothing is saved from the code yet (docs/decisions.md, «Codice a barre, il lettore»).
 */
export function BarcodePanel({ id, onFood }: { id: string; onFood: () => void }) {
  const [code, setCode] = useState<ScannedCode | null>(null);
  return (
    <div id={id} className={styles.barcodePanel}>
      <BarcodeButton
        onStart={() => setCode(null)}
        onCode={(c) => {
          setCode(c);
          if (c.kind !== "not_food") onFood();
        }}
      />
      <p role="status" className={styles.barcodeResult}>
        {code ? <CodeText code={code} /> : null}
      </p>
    </div>
  );
}

function CodeText({ code }: { code: ScannedCode }) {
  const digits = <data value={code.gtin} className="num">{spacedCode(code.gtin)}</data>;
  if (code.kind === "not_food") {
    return <>Il codice {digits} è di un libro, una rivista o un buono, non di un alimento.</>;
  }
  return (
    <>
      Codice {digits} letto. Il prodotto dal codice non lo cerchiamo ancora: per ora scegli tu l'ingrediente qui sopra.
    </>
  );
}
