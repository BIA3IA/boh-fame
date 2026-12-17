import { type ReactNode, useId } from "react";
import { useOnline } from "../../lib/online.ts";
import styles from "./Controls.module.css";

/** Lost connection (spec §5.6, §15.5): what is on screen stays, nothing is claimed as saved. */
export function ConnectionBanner({ pending = 0 }: { pending?: number }) {
  const online = useOnline();
  if (online && pending === 0) return null;
  return (
    <p className={styles.banner} role="status" data-tone={online ? "pending" : "offline"}>
      <span className={styles.bannerDot} aria-hidden="true" />
      {online
        ? `${pending === 1 ? "1 modifica" : `${pending} modifiche`} non ancora salvata${pending === 1 ? "" : "e"}: riproviamo.`
        : pending > 0
          ? `Sei offline. ${pending === 1 ? "1 modifica non salvata" : `${pending} modifiche non salvate`}: restano su questa pagina e le inviamo quando torna la connessione.`
          : "Sei offline. Quello che vedi resta qui, ma non possiamo salvare nuove modifiche finché non torna la connessione."}
    </p>
  );
}

/** Toggle chip with aria-pressed: presets and filters that combine (spec §13.1). */
export function Chip({ pressed, onClick, children, disabled }: { pressed: boolean; onClick: () => void; children: ReactNode; disabled?: boolean }) {
  return (
    <button type="button" className={styles.chip} aria-pressed={pressed} onClick={onClick} disabled={disabled}>
      {pressed ? (
        <span aria-hidden="true" className={styles.tick}>
          ✓
        </span>
      ) : null}
      {children}
    </button>
  );
}

/** − value + with a real input, keyboard friendly. */
export function Stepper({
  label,
  value,
  min,
  max,
  onChange,
  unit,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (v: number) => void;
  unit?: (n: number) => string;
}) {
  const id = useId();
  const clamp = (v: number) => Math.min(max, Math.max(min, v));
  return (
    <div className={styles.stepperWrap}>
      <label htmlFor={id} className={styles.stepperLabel}>
        {label}
      </label>
      <div className={styles.stepper}>
        <button type="button" className={styles.stepperButton} aria-label={`${label}: meno`} onClick={() => onChange(clamp(value - 1))} disabled={value <= min}>
          −
        </button>
        <input
          id={id}
          className={styles.stepperInput}
          inputMode="numeric"
          value={value}
          onChange={(e) => {
            const v = Number(e.target.value.replace(/\D/g, "").slice(0, 3));
            if (v) onChange(clamp(v));
          }}
        />
        <button type="button" className={styles.stepperButton} aria-label={`${label}: più`} onClick={() => onChange(clamp(value + 1))} disabled={value >= max}>
          +
        </button>
        {unit ? <span className={styles.stepperUnit}>{unit(value)}</span> : null}
      </div>
    </div>
  );
}
