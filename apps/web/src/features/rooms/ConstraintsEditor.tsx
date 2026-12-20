import { DIET_LABELS, type Allergen, type Diet, type DietaryProfile, type IngredientRef, type RoomConstraintsInput } from "@boh/contracts";
import { useId } from "react";
import { AllergenChips, AvoidedIngredients } from "../../components/dietary/Dietary.tsx";
import f from "../forms.module.css";
import styles from "./rooms.module.css";

export type ConstraintsDraft = { diet: Diet | null; excluded: IngredientRef[]; allergens: Allergen[] };

export const EMPTY_DRAFT: ConstraintsDraft = { diet: null, excluded: [], allergens: [] };

export const toConstraints = (d: ConstraintsDraft): RoomConstraintsInput => ({ diet: d.diet, excludedIngredientIds: d.excluded.map((i) => i.id), allergens: d.allergens });

export function draftOf(c: { diet: Diet | null; excludedIngredientIds: string[]; allergens?: Allergen[] }, names: Record<string, string>): ConstraintsDraft {
  return { diet: c.diet, excluded: c.excludedIngredientIds.map((id) => ({ id, name: names[id] ?? "ingrediente" })), allergens: c.allergens ?? [] };
}

/** A signed-in person's profile as the starting copy for a room (spec §14.2): they can still change it here. */
export const draftFromProfile = (p: DietaryProfile): ConstraintsDraft => ({ diet: null, excluded: p.avoidedIngredients, allergens: p.allergens });

const key = (d: ConstraintsDraft) => [d.diet ?? "", d.excluded.map((i) => i.id).sort().join(), [...d.allergens].sort().join()].join("|");
export const sameDraft = (a: ConstraintsDraft, b: ConstraintsDraft) => key(a) === key(b);

/**
 * Hard constraints for this room (spec §14.3): typed in here, or copied from
 * one's own Settings when signed in. In R1 they are all rigid: a dish that
 * breaks them is never proposed.
 */
export function ConstraintsEditor({
  value,
  onChange,
  legend,
  anyLabel = "Mangio di tutto",
  excludeLabel = "Non mangio…",
  allergensLegend = "Allergie e intolleranze",
  fromProfile = false,
}: {
  value: ConstraintsDraft;
  onChange: (v: ConstraintsDraft) => void;
  legend: string;
  anyLabel?: string;
  excludeLabel?: string;
  allergensLegend?: string;
  /** The starting copy came from the person's Settings: say so. */
  fromProfile?: boolean;
}) {
  const name = useId();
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
      <AllergenChips legend={allergensLegend} value={value.allergens} onChange={(allergens) => onChange({ ...value, allergens })} />
      <div className={styles.field}>
        <AvoidedIngredients label={excludeLabel} value={value.excluded} onChange={(excluded) => onChange({ ...value, excluded })} />
      </div>
      <p className={f.hint}>
        {fromProfile ? "Li abbiamo presi dalle tue impostazioni: qui valgono solo per questa stanza. " : "Valgono solo in questa stanza. "}
        Gli altri non vedono chi ha messo cosa.
      </p>
    </fieldset>
  );
}
