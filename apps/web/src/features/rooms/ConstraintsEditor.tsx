import { DIET_LABELS, type Diet, type IngredientRef, type RoomConstraintsInput } from "@boh/contracts";
import { useEffect, useId, useRef, useState } from "react";
import { IngredientPicker } from "../../components/ingredients/IngredientPicker.tsx";
import f from "../forms.module.css";
import styles from "./rooms.module.css";

export type ConstraintsDraft = { diet: Diet | null; excluded: IngredientRef[] };

export const EMPTY_DRAFT: ConstraintsDraft = { diet: null, excluded: [] };

export const toConstraints = (d: ConstraintsDraft): RoomConstraintsInput => ({ diet: d.diet, excludedIngredientIds: d.excluded.map((i) => i.id) });

export function draftOf(c: { diet: Diet | null; excludedIngredientIds: string[] }, names: Record<string, string>): ConstraintsDraft {
  return { diet: c.diet, excluded: c.excludedIngredientIds.map((id) => ({ id, name: names[id] ?? "ingrediente" })) };
}

export const sameDraft = (a: ConstraintsDraft, b: ConstraintsDraft) =>
  a.diet === b.diet && a.excluded.map((i) => i.id).sort().join() === b.excluded.map((i) => i.id).sort().join();

/**
 * Hard constraints typed in explicitly for this room (spec §14.3): nothing is
 * copied from elsewhere. In R1 they are all rigid: a dish that breaks them is
 * never proposed.
 */
export function ConstraintsEditor({
  value,
  onChange,
  legend,
  anyLabel = "Mangio di tutto",
  excludeLabel = "Non mangio…",
}: {
  value: ConstraintsDraft;
  onChange: (v: ConstraintsDraft) => void;
  legend: string;
  anyLabel?: string;
  excludeLabel?: string;
}) {
  const name = useId();
  const [pickerKey, setPickerKey] = useState(0);
  const pickerBox = useRef<HTMLDivElement>(null);
  // The picker is remounted empty after each choice: keep the focus in it.
  useEffect(() => {
    if (pickerKey > 0) pickerBox.current?.querySelector("input")?.focus();
  }, [pickerKey]);
  const diets: Array<[Diet | null, string]> = [[null, anyLabel], ...(Object.entries(DIET_LABELS) as Array<[Diet, string]>)];
  return (
    <fieldset className={styles.constraints}>
      <legend className={f.label}>{legend}</legend>
      <div className={styles.segmented} role="radiogroup" aria-label="Dieta">
        {diets.map(([diet, label]) => (
          <label key={diet ?? "all"} className={styles.segment}>
            <input type="radio" name={name} checked={value.diet === diet} onChange={() => onChange({ ...value, diet })} />
            <span>{label}</span>
          </label>
        ))}
      </div>
      <div ref={pickerBox}>
      <IngredientPicker
        key={pickerKey}
        label={excludeLabel}
        value={null}
        onChange={(v) => {
          if (!v) return;
          if (!value.excluded.some((i) => i.id === v.id) && value.excluded.length < 30) onChange({ ...value, excluded: [...value.excluded, v] });
          setPickerKey((k) => k + 1);
        }}
      />
      </div>
      {value.excluded.length > 0 ? (
        <ul className={styles.tags} aria-label="Ingredienti esclusi">
          {value.excluded.map((i) => (
            <li key={i.id} className={styles.tag}>
              {i.name}
              <button type="button" className={styles.tagRemove} aria-label={`Togli ${i.name}`} onClick={() => onChange({ ...value, excluded: value.excluded.filter((x) => x.id !== i.id) })}>
                ×
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <p className={f.hint}>Valgono solo in questa stanza. Gli altri non vedono chi ha messo cosa.</p>
    </fieldset>
  );
}
