import styles from "./Segmented.module.css";

/**
 * One choice among a few, in one control (docs/design.md, «Selettore a segmenti»): a frame with
 * the segments inside, the chosen one filled. Views of a page are buttons (`aria-pressed`); a
 * field of a form passes `name` and gets radios, with the arrow keys that come with them.
 * Pressing the chosen one does nothing. `fill`: as wide as its place, segments of the same width.
 * `wrap`: more of them than a phone has room for go on more rows, in columns of the same width.
 */
export function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
  name,
  fill = false,
  wrap = false,
}: {
  label: string;
  options: ReadonlyArray<{ value: T; label: string }>;
  value: T;
  onChange: (value: T) => void;
  name?: string;
  fill?: boolean;
  wrap?: boolean;
}) {
  return (
    <div className={styles.segmented} role={name ? "radiogroup" : "group"} aria-label={label} data-fill={fill || undefined} data-wrap={wrap || undefined}>
      {options.map((o) =>
        name ? (
          <label key={o.value} className={styles.option}>
            <input type="radio" name={name} checked={o.value === value} onChange={() => onChange(o.value)} />
            <span className={styles.segment}>{o.label}</span>
          </label>
        ) : (
          <button key={o.value} type="button" className={styles.segment} aria-pressed={o.value === value} onClick={() => o.value !== value && onChange(o.value)}>
            {o.label}
          </button>
        ),
      )}
    </div>
  );
}
