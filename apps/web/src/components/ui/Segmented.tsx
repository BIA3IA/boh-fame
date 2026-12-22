import { Check } from "lucide-react";
import { useId } from "react";
import { Link } from "react-router";
import f from "../../features/forms.module.css";
import { Icon } from "./Icon.tsx";
import { Select, type SelectOption } from "./Select.tsx";
import styles from "./Segmented.module.css";

/**
 * One choice among a few, in one control (docs/design.md, «Selettore a segmenti»): a frame with
 * the segments inside, the chosen one filled. A field of a form passes `name` and gets radios,
 * with the arrow keys that come with them; anything else is buttons (`aria-pressed`). Pressing
 * the chosen one does nothing, unless `onClear` says it is taken back: then it has a tick too.
 * `fill`: as wide as its place, segments of the same width, or with `"words"` each as wide as its
 * words need. `wrap`: more of them than a phone has room for go on more rows, in columns of the
 * same width. `flow`: names nobody knows the number or the length of go on as many rows as they
 * need, each as wide as its words, and the chosen one has the tick.
 */
export function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
  name,
  fill = false,
  wrap = false,
  flow = false,
  onClear,
  pending = false,
}: {
  label: string;
  options: ReadonlyArray<{ value: T; label: string; disabled?: boolean }>;
  value: T | null;
  onChange: (value: T) => void;
  name?: string;
  fill?: boolean | "words";
  wrap?: boolean;
  flow?: boolean;
  onClear?: () => void;
  /** Being saved: aria-disabled, not disabled, so the button keeps the focus. */
  pending?: boolean;
}) {
  return (
    <div className={styles.segmented} role={name ? "radiogroup" : "group"} aria-label={label} data-fill={fill === true ? "" : fill || undefined} data-wrap={wrap || undefined} data-flow={flow || undefined}>
      {options.map((o) => {
        const chosen = o.value === value;
        return name ? (
          <label key={o.value} className={styles.option}>
            <input type="radio" name={name} checked={chosen} disabled={o.disabled} onChange={() => onChange(o.value)} />
            <span className={styles.segment}>{o.label}</span>
          </label>
        ) : (
          <button
            key={o.value}
            type="button"
            className={styles.segment}
            aria-pressed={chosen}
            aria-disabled={pending || undefined}
            onClick={() => {
              if (pending) return;
              if (!chosen) onChange(o.value);
              else onClear?.();
            }}
          >
            {chosen && (onClear || flow) ? <Icon as={Check} size={16} /> : null}
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/** The same look as `flow`, for places one goes to: links, the open one with `aria-current`. */
export function SegmentedLinks({ label, options }: { label: string; options: ReadonlyArray<{ to: string; label: string; current: boolean; state?: unknown }> }) {
  return (
    <nav className={styles.segmented} data-flow aria-label={label}>
      {options.map((o) => (
        // The page below changes, not the place one is looking at.
        <Link key={o.to} to={o.to} state={o.state} preventScrollReset className={styles.segment} aria-current={o.current ? "page" : undefined}>
          {o.current ? <Icon as={Check} size={16} /> : null}
          {o.label}
        </Link>
      ))}
    </nav>
  );
}

/** Above these the names no longer fit side by side on a 320 px phone. */
const MAX_SEGMENTS = 3;
const MAX_LETTERS = 30;

/** Whether the options can stand side by side, or need a list. */
export const fitsSegments = (options: readonly SelectOption[]) =>
  options.length <= MAX_SEGMENTS && options.reduce((n, o) => n + o.label.length, 0) <= MAX_LETTERS;

/**
 * A field whose options come from the data, so their number and names are not known: segments
 * when they are three at most with short names, the common `Select` otherwise.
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
  const name = useId();
  if (!fitsSegments(options)) return <Select label={label} value={value} onChange={onChange} options={options} className={className} />;
  return (
    <div className={[styles.field, className].filter(Boolean).join(" ")}>
      {/* The group below has the same name. */}
      <span className={f.label} aria-hidden="true">
        {label}
      </span>
      <Segmented fill="words" label={label} name={name} value={value} onChange={onChange} options={options} />
    </div>
  );
}
