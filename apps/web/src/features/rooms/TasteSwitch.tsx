import { useId } from "react";
import styles from "./rooms.module.css";
import f from "../forms.module.css";

/**
 * «Usa i miei gusti per i suggerimenti» (docs/algoritmi/consigli.md §6, decision 6): off by
 * default, only for an account. On, what you liked comes out more often in the host's suggestions
 * and what you would not cook again never does. A room is open to anyone with the link, so the
 * hint says plainly that the host can guess a vetoed recipe (searching for it by name, say).
 */
export function TasteSwitch({ checked, onChange, pending = false }: { checked: boolean; onChange: (next: boolean) => void; pending?: boolean }) {
  const hint = useId();
  return (
    <div>
      <label className={styles.switch}>
        <input
          type="checkbox"
          role="switch"
          checked={checked}
          // aria-disabled, not disabled: the switch keeps focus while the change is saved.
          aria-disabled={pending || undefined}
          aria-describedby={hint}
          onChange={() => {
            if (!pending) onChange(!checked);
          }}
        />
        <span className={styles.track} aria-hidden="true" />
        Usa i miei gusti per i suggerimenti
      </label>
      <p id={hint} className={f.hint}>
        {checked
          ? "Le ricette che ti sono piaciute escono più spesso, quelle che non rifaresti non escono. Nessuno vede i tuoi giudizi, ma chi propone le ricette potrebbe intuire quelle che hai bocciato."
          : "Spento: le ricette proposte alla stanza non guardano cosa hai cucinato e come ti è andata."}
      </p>
    </div>
  );
}
