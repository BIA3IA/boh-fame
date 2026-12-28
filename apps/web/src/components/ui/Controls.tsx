import { type ComponentPropsWithRef, type ReactNode, useEffect, useId, useState } from "react";
import { useOnline } from "../../lib/online.ts";
import styles from "./Controls.module.css";

/** A save that takes less is not news: the banner would only push the page down and back up at every tick. */
const SAVE_MS = 2000;

/** Lost connection (spec §5.6, §15.5): what is on screen stays, nothing is claimed as saved. */
export function ConnectionBanner({ pending = 0 }: { pending?: number }) {
  const online = useOnline();
  const saving = online && pending > 0;
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!saving) return;
    const timer = setTimeout(() => setLate(true), SAVE_MS);
    return () => {
      clearTimeout(timer);
      setLate(false);
    };
  }, [saving]);
  if (online && !(saving && late)) return null;
  return (
    <p className={styles.banner} role="status" data-tone={online ? "pending" : "offline"}>
      <span className={styles.bannerDot} aria-hidden="true" />
      {online
        ? `${pending === 1 ? "1 modifica" : `${pending} modifiche`} non ancora ${pending === 1 ? "salvata" : "salvate"}: riproviamo.`
        : pending > 0
          ? `Sei offline. ${pending === 1 ? "1 modifica non salvata" : `${pending} modifiche non salvate`}: restano su questa pagina e le inviamo quando torna la connessione.`
          : "Sei offline. Quello che vedi resta qui, ma non possiamo salvare nuove modifiche finché non torna la connessione."}
    </p>
  );
}

/**
 * Toggle chip with aria-pressed: presets and filters that combine (spec §13.1). `pending`
 * (a click being saved) uses aria-disabled, not disabled, so the chip keeps focus.
 */
export function Chip({
  pressed,
  onClick,
  children,
  disabled,
  pending,
  label,
  ref,
}: {
  pressed: boolean;
  onClick: () => void;
  children: ReactNode;
  disabled?: boolean;
  pending?: boolean;
  /** For screen readers, when the text on the chip needs its context; it starts with that text. */
  label?: string;
  ref?: ComponentPropsWithRef<"button">["ref"];
}) {
  return (
    <button
      ref={ref}
      type="button"
      className={styles.chip}
      aria-label={label}
      aria-pressed={pressed}
      aria-disabled={pending || undefined}
      onClick={() => {
        if (!pending) onClick();
      }}
      disabled={disabled}
    >
      {pressed ? (
        <span aria-hidden="true" className={styles.tick}>
          ✓
        </span>
      ) : null}
      {children}
    </button>
  );
}

/**
 * − value + with a real input, keyboard friendly. While typing the field keeps what you wrote,
 * even empty or out of range: a value in range is used at once, anything else is clamped
 * (or put back, when empty) on blur or Enter. `row`: label on the left and the control, in one
 * frame, at the end of the row, for a card whose rows all end with their control. `field`: as wide
 * as its column and in the frame of the other fields, in a form among them.
 */
export function Stepper({
  label,
  value,
  min,
  max,
  onChange,
  unit,
  row = false,
  field = false,
  hideLabel = false,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (v: number) => void;
  unit?: (n: number) => string;
  row?: boolean;
  field?: boolean;
  /** The label is only read aloud: what the number is for is already written over it. */
  hideLabel?: boolean;
}) {
  const id = useId();
  // What the person is typing; null when the field just shows the value.
  const [draft, setDraft] = useState<string | null>(null);
  const clamp = (v: number) => Math.min(max, Math.max(min, v));
  const commit = () => {
    if (draft === null) return;
    setDraft(null);
    if (draft === "") return;
    const v = clamp(Number(draft));
    if (v !== value) onChange(v);
  };
  return (
    <div className={[styles.stepperWrap, row && styles.stepperRow, field && styles.stepperField].filter(Boolean).join(" ")}>
      <label htmlFor={id} className={hideLabel ? "visually-hidden" : styles.stepperLabel}>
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
          value={draft ?? value}
          onChange={(e) => {
            const text = e.target.value.replace(/\D/g, "").slice(0, 3);
            setDraft(text);
            const v = Number(text);
            if (text !== "" && v >= min && v <= max && v !== value) onChange(v);
          }}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || draft === null) return;
            // A value already in use lets Enter submit the form around it; one still to clamp
            // or put back is fixed first, so the form never sends what the field doesn't show.
            if (draft !== String(value)) e.preventDefault();
            commit();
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
