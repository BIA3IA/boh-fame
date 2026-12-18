import type { CSSProperties } from "react";
import type { MovingCarrot } from "./MovingIcons.tsx";
import styles from "./PresetCards.module.css";

export type PresetOption = {
  key: string;
  label: string;
  hint: string;
  icon: typeof MovingCarrot;
  pressed: boolean;
  onToggle: () => void;
};

/**
 * «Come la vuoi?»: the ways you want it today, as cards you switch on and off, the same on
 * «Boh, scegli tu» and on the catalogue. Toggle buttons (aria-pressed); orange when on.
 */
export function PresetCards({ id, title, options }: { id: string; title: string; options: readonly PresetOption[] }) {
  return (
    <div className={styles.presets} role="group" aria-labelledby={id}>
      <h2 id={id} className={styles.title}>
        {title}
      </h2>
      <div className={styles.cards} data-count={options.length} style={{ "--count": options.length } as CSSProperties}>
        {options.map(({ key, label, hint, icon: Glyph, pressed, onToggle }) => (
          <button key={key} type="button" className={styles.card} aria-pressed={pressed} onClick={onToggle}>
            <Glyph size={28} className={styles.icon} />
            <span className={styles.text}>
              <span className={styles.cardTitle}>{label}</span>
              <span className={styles.hint}>{hint}</span>
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}
