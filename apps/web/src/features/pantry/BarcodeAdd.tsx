import { ScanBarcode } from "lucide-react";
import type { Ref } from "react";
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
 * «Aggiungi con il codice» in a pantry (`codice-a-barre.md` §1): the reader. What it is doing is
 * said by the page around it, and what the code is comes in the form's card, and nothing is saved before you say so.
 */
export function BarcodePanel({ ref, id, onStart, onCode }: { ref: Ref<HTMLDivElement>; id: string; onStart: () => void; onCode: (code: ScannedCode) => void }) {
  return (
    <div ref={ref} id={id} tabIndex={-1} role="group" aria-label="Aggiungi con il codice" className={styles.barcodePanel}>
      <BarcodeButton onStart={onStart} onCode={onCode} />
    </div>
  );
}

export function CodeDigits({ code }: { code: ScannedCode }) {
  return <data value={code.gtin} className="num">{spacedCode(code.gtin)}</data>;
}
