import { ScanBarcode } from "lucide-react";
import { useId, useState } from "react";
import { Button } from "../../components/ui/Button.tsx";
import { Icon } from "../../components/ui/Icon.tsx";
import { BarcodeButton } from "../barcode/BarcodeButton.tsx";
import { type ScannedCode, spacedCode } from "../barcode/code.ts";
import styles from "./pantry.module.css";

/**
 * «Aggiungi con il codice» in a pantry (`codice-a-barre.md` §1). This step reads the code (camera
 * or by hand) and checks it; finding the product behind it is the next steps' job (§3, §4, work
 * order 2–4). Until then the code is shown and you pick the food yourself, as for a code nobody
 * knows (§5). Nothing is saved from the code yet (docs/decisions.md, «Codice a barre, il lettore»).
 */
export function BarcodeAdd({ onFood }: { onFood: () => void }) {
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState<ScannedCode | null>(null);
  const panelId = useId();

  return (
    <div className={styles.barcode}>
      <Button variant="secondary" aria-expanded={open} aria-controls={open ? panelId : undefined} onClick={() => setOpen((o) => !o)}>
        <Icon as={ScanBarcode} />
        Aggiungi con il codice
      </Button>
      {open ? (
        <div id={panelId} className={styles.barcodePanel}>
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
      ) : null}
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
      Codice {digits} letto. Il prodotto dal codice non lo cerchiamo ancora: per ora scegli tu l'ingrediente qui sotto.
    </>
  );
}
