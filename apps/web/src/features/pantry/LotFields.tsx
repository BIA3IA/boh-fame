import type { Unit } from "@boh/contracts";
import { useId } from "react";
import { Segmented } from "../../components/ui/Segmented.tsx";
import { Select } from "../../components/ui/Select.tsx";
import f from "../forms.module.css";
import { UNIT_OPTIONS } from "../pricing/format.ts";
import styles from "./pantry.module.css";

/** A number, or «it's there, I don't know how much»: never a zero (spec §10.2). */
export type Mode = "known" | "present_unknown";

export function ModeToggle({ mode, setMode, name }: { mode: Mode; setMode: (m: Mode) => void; name: string }) {
  return (
    <Segmented
      fill
      label="Quanto ne hai?"
      name={name}
      value={mode}
      onChange={setMode}
      options={[
        { value: "known", label: "So quanto" },
        { value: "present_unknown", label: "Ce l'ho ma non so quanto" },
      ]}
    />
  );
}

export function QuantityFields({ amount, setAmount, unit, setUnit, invalid }: { amount: string; setAmount: (v: string) => void; unit: Unit; setUnit: (u: Unit) => void; invalid: boolean }) {
  const amountId = useId();
  return (
    <div className={`${styles.qtyRow} ${styles.short}`}>
      <div className={f.field}>
        <label htmlFor={amountId} className={f.label}>
          Quantità
        </label>
        <input
          id={amountId}
          className={f.input}
          inputMode="decimal"
          value={amount}
          aria-invalid={invalid}
          onChange={(e) => setAmount(e.target.value)}
          placeholder="es. 500"
        />
      </div>
      <Select label="Unità" value={unit} onChange={(v) => setUnit(v as Unit)} options={UNIT_OPTIONS} className={styles.unitField} />
    </div>
  );
}
