import { ATTRIBUTE_LABELS, Attribute, CATEGORY_LABELS, Category, DIFFICULTY_LABELS, Difficulty, OCCASION_LABELS, Occasion } from "@boh/contracts";
import { useId } from "react";
import { Chip } from "../../components/ui/Controls.tsx";
import f from "../forms.module.css";
import { FilterSection } from "./FilterSection.tsx";
import styles from "./tags.module.css";

export interface RecipeTags {
  difficulty: Difficulty;
  categories: Category[];
  occasions: Occasion[];
  attributes: Attribute[];
}

/**
 * What an import guessed, said by the recipe form next to the group it concerns while the value is still the
 * guessed one (`guess`): once the importer picks something else, the hint is about nothing.
 */
export type TagHints = {
  categories?: { text: string; guess: Category[] };
  difficulty?: { text: string; guess: Difficulty };
};

const toggle = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
const sameSet = <T,>(a: readonly T[], b: readonly T[]) => a.length === b.length && a.every((x) => b.includes(x));
const KNOWN_DIFFICULTIES = Difficulty.options.filter((d) => d !== "unknown");

/** A row of toggles, as many as wanted. */
export function TagChips<T extends string>({ options, labels, chosen, onChange }: { options: readonly T[]; labels: Record<T, string>; chosen: T[]; onChange: (v: T[]) => void }) {
  return (
    <div className={styles.chips}>
      {options.map((o) => (
        <Chip key={o} pressed={chosen.includes(o)} onClick={() => onChange(toggle(chosen, o))}>
          {labels[o]}
        </Chip>
      ))}
    </div>
  );
}

/** Difficulty is one choice; pressing the chosen one again leaves it «Non indicata». */
export function DifficultyChips({ value, onChange }: { value: Difficulty; onChange: (v: Difficulty) => void }) {
  return (
    <>
      <div className={styles.chips}>
        {KNOWN_DIFFICULTIES.map((d) => (
          <Chip key={d} pressed={value === d} onClick={() => onChange(value === d ? "unknown" : d)}>
            {DIFFICULTY_LABELS[d]}
          </Chip>
        ))}
      </div>
      {value === "unknown" ? null : <p className={f.hint}>Premi di nuovo quella scelta per tornare a «{DIFFICULTY_LABELS.unknown}».</p>}
    </>
  );
}

/** The hints of an import that still concern what is chosen. */
export const hintsFor = (hints: TagHints | undefined, value: Pick<RecipeTags, "categories" | "difficulty">) => ({
  categories: hints?.categories && sameSet(hints.categories.guess, value.categories) ? hints.categories.text : null,
  difficulty: hints?.difficulty && hints.difficulty.guess === value.difficulty ? hints.difficulty.text : null,
});

/**
 * The tags of a recipe as toggles (docs/decisions.md, «Tag delle ricette», 18/12/2026):
 * the picker of the recipe page; the recipe form lays out the same chips in its sheet. Each
 * kind of tag is a section that opens and closes, like the catalogue's filters (the owner: 28
 * chips in a row were too many on a phone); a section with a choice starts open.
 */
export function TagPicker({
  value,
  onChange,
  category,
}: {
  value: RecipeTags;
  onChange: (v: RecipeTags) => void;
  /**
   * An import needs a category to be saved (docs/algoritmi/import.md §6.2): marked
   * «obbligatoria», open while none is chosen, with the error after a save without one.
   * `attention` grows at each such save, to open the section again.
   */
  category?: { required: boolean; error: string | null; attention: number };
}) {
  const required = !!category?.required;
  const none = value.categories.length === 0;
  const errorId = useId();
  return (
    <div className={styles.picker}>
      <FilterSection
        legend="Categoria"
        note={required ? "obbligatoria" : undefined}
        chosen={value.categories.length}
        defaultOpen={value.categories.length > 0 || required}
        attention={category?.attention}
        describedBy={category?.error ? errorId : undefined}
        groupClassName={styles.group}
      >
        {category?.error ? (
          // A new element at each save without a category, so it is announced again.
          <p key={category.attention} id={errorId} className={f.error} role="alert">
            {category.error}
          </p>
        ) : required && none ? (
          <p className={f.hint}>Serve per salvarla: scegline una.</p>
        ) : null}
        <TagChips options={Category.options} labels={CATEGORY_LABELS} chosen={value.categories} onChange={(categories) => onChange({ ...value, categories })} />
      </FilterSection>
      <FilterSection legend="Difficoltà" chosen={value.difficulty === "unknown" ? 0 : 1} groupClassName={styles.group}>
        <DifficultyChips value={value.difficulty} onChange={(difficulty) => onChange({ ...value, difficulty })} />
      </FilterSection>
      <FilterSection legend="Occasione" chosen={value.occasions.length} groupClassName={styles.group}>
        <TagChips options={Occasion.options} labels={OCCASION_LABELS} chosen={value.occasions} onChange={(occasions) => onChange({ ...value, occasions })} />
      </FilterSection>
      <FilterSection legend="Caratteristiche" chosen={value.attributes.length} groupClassName={styles.group}>
        <TagChips options={Attribute.options} labels={ATTRIBUTE_LABELS} chosen={value.attributes} onChange={(attributes) => onChange({ ...value, attributes })} />
      </FilterSection>
    </div>
  );
}
