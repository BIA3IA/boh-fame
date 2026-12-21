import type { Meal } from "@boh/contracts";
import f from "../forms.module.css";
import { copyMax, optionsOf, optionUnavailable } from "./choice.ts";
import own from "./options.module.css";

/**
 * Which options go in the copy of a meal to be decided (docs/algoritmi/calendario-proposte.md
 * §7.3): asked only when not all of them can (at most four in a house, none that can't be
 * chosen any more), so nothing is left behind in silence. The first ones that fit are ticked
 * already, and a line names the ones that stay out.
 */
export function CopyOptions({ meal, chosen, onChange }: { meal: Meal; chosen: readonly string[]; onChange: (ids: string[]) => void }) {
  const max = copyMax(meal);
  const options = optionsOf(meal);
  const out = options.filter((o) => !chosen.includes(o.id));
  return (
    <fieldset className={own.copy}>
      <legend className={f.label}>{options.length > max ? `Quali opzioni copiare (al massimo ${max})` : "Quali opzioni copiare"}</legend>
      {options.map((o) => {
        const checked = chosen.includes(o.id);
        return (
          <label key={o.id} className={own.copyRow}>
            <input type="checkbox" checked={checked} disabled={!o.selectable || (!checked && chosen.length >= max)} onChange={() => onChange(checked ? chosen.filter((id) => id !== o.id) : [...chosen, o.id])} />
            <span>
              {o.title}
              {o.selectable ? "" : ` (${optionUnavailable(o).toLowerCase()})`}
            </span>
          </label>
        );
      })}
      <p className={f.hint} role="status">
        {!options.some((o) => o.selectable)
          ? "Nessuna di queste opzioni si può copiare."
          : chosen.length === 0
            ? "Scegli almeno un'opzione da copiare."
            : out.length > 0
              ? `${out.length === 1 ? "Resta fuori" : "Restano fuori"}: ${out.map((o) => o.title).join(", ")}.`
              : null}
      </p>
    </fieldset>
  );
}
