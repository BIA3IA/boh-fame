import { Check } from "lucide-react";
import { useId } from "react";
import f from "../../features/forms.module.css";
import { Icon } from "./Icon.tsx";
import { Select, type SelectOption } from "./Select.tsx";
import s from "./Segmented.module.css";

/** Above these the names no longer fit side by side on a 320 px phone. */
const MAX_SEGMENTS = 3;
const MAX_LETTERS = 30;

/** Whether the options can stand side by side, or need a list. */
export const fitsSegments = (options: readonly SelectOption[]) =>
  options.length <= MAX_SEGMENTS && options.reduce((n, o) => n + o.label.length, 0) <= MAX_LETTERS;

/**
 * One choice out of a few (docs/design.md, «Segmenti, non pillole»): side by side when the
 * options are three at most with short names, the common `Select` otherwise. Always one chosen.
 */
export function Choice({
  label,
  value,
  onChange,
  options,
  className,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: readonly SelectOption[];
  className?: string;
}) {
  const id = useId();
  if (!fitsSegments(options)) return <Select label={label} value={value} onChange={onChange} options={options} className={className} />;
  return (
    <div role="radiogroup" aria-labelledby={id} className={[s.field, className].filter(Boolean).join(" ")}>
      <span id={id} className={f.label}>
        {label}
      </span>
      <div className={s.track}>
        {options.map((o) => (
          <label key={o.value} className={s.segment}>
            <input type="radio" name={id} value={o.value} checked={value === o.value} disabled={o.disabled} onChange={() => onChange(o.value)} />
            <span className={s.face}>{o.label}</span>
          </label>
        ))}
      </div>
    </div>
  );
}

/**
 * The same look for an answer you can also take back: pressing the chosen one clears it.
 * `pending` (being saved) uses aria-disabled, not disabled, so the button keeps focus.
 */
export function SegmentedToggle<T extends string>({
  label,
  value,
  onChange,
  options,
  pending = false,
}: {
  /** The name of the group, for screen readers only. */
  label: string;
  value: T | null;
  onChange: (value: T | null) => void;
  options: readonly { value: T; label: string }[];
  pending?: boolean;
}) {
  return (
    <div role="group" aria-label={label} className={s.track}>
      {options.map((o) => {
        const on = value === o.value;
        return (
          <button
            key={o.value}
            type="button"
            className={`${s.segment} ${s.face}`}
            aria-pressed={on}
            aria-disabled={pending || undefined}
            onClick={() => {
              if (!pending) onChange(on ? null : o.value);
            }}
          >
            {/* The state is not in the colour alone. */}
            {on ? <Icon as={Check} size={16} /> : null}
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
