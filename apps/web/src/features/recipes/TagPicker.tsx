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
 * What the import guessed, said next to the group it concerns while the value is still the
 * guessed one (`guess`): once the importer picks something else, the hint is about nothing.
 */
export type TagHints = {
  categories?: { text: string; guess: Category[] };
  difficulty?: { text: string; guess: Difficulty };
};

const toggle = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
const sameSet = <T,>(a: readonly T[], b: readonly T[]) => a.length === b.length && a.every((x) => b.includes(x));
const KNOWN_DIFFICULTIES = Difficulty.options.filter((d) => d !== "unknown");

/**
 * The tags of a recipe as toggles (docs/decisions.md, «Tag delle ricette», 18/12/2026):
 * the same picker in the form, on the import review and on the recipe page. Each kind of tag
 * is a section that opens and closes, like the catalogue's filters (the owner: 28 chips in a
 * row were too many on a phone); a section with a choice, or with something to check, starts
 * open. Difficulty is one choice; pressing the chosen one again leaves it «Non indicata».
 */
export function TagPicker({
  value,
  onChange,
  hints,
  category,
}: {
  value: RecipeTags;
  onChange: (v: RecipeTags) => void;
  hints?: TagHints;
  /**
   * An import needs a category to be saved (docs/algoritmi/import.md §6.2): marked
   * «obbligatoria», open while none is chosen, with the error after a save without one.
   * `attention` grows at each such save, to open the section again.
   */
  category?: { required: boolean; error: string | null; attention: number };
}) {
  const categoryHint = hints?.categories && sameSet(hints.categories.guess, value.categories) ? hints.categories.text : null;
  const required = !!category?.required;
  const none = value.categories.length === 0;
  const errorId = useId();
  const difficultyHint = hints?.difficulty && hints.difficulty.guess === value.difficulty ? hints.difficulty.text : null;
  return (
    <div className={styles.picker}>
      <FilterSection
        legend="Categoria"
        note={required ? "obbligatoria" : undefined}
        chosen={value.categories.length}
        defaultOpen={value.categories.length > 0 || !!categoryHint || required}
        attention={category?.attention}
        describedBy={category?.error ? errorId : undefined}
        name="categoria"
        groupClassName={styles.group}
      >
        {categoryHint ? <p className={f.hint}>{categoryHint}</p> : null}
        {category?.error ? (
          // A new element at each save without a category, so it is announced again.
          <p key={category.attention} id={errorId} className={f.error} role="alert">
            {category.error}
          </p>
        ) : required && none && !categoryHint ? (
          <p className={f.hint}>Serve per salvarla: scegline una.</p>
        ) : null}
        <div className={styles.chips}>
          {Category.options.map((c) => (
            <Chip key={c} pressed={value.categories.includes(c)} onClick={() => onChange({ ...value, categories: toggle(value.categories, c) })}>
              {CATEGORY_LABELS[c]}
            </Chip>
          ))}
        </div>
      </FilterSection>
      <FilterSection legend="Difficoltà" chosen={value.difficulty === "unknown" ? 0 : 1} defaultOpen={value.difficulty !== "unknown" || !!difficultyHint} groupClassName={styles.group}>
        {difficultyHint ? <p className={f.hint}>{difficultyHint}</p> : null}
        <div className={styles.chips}>
          {KNOWN_DIFFICULTIES.map((d) => (
            <Chip key={d} pressed={value.difficulty === d} onClick={() => onChange({ ...value, difficulty: value.difficulty === d ? "unknown" : d })}>
              {DIFFICULTY_LABELS[d]}
            </Chip>
          ))}
        </div>
        <p className={f.hint}>Premi di nuovo quella scelta per tornare a «{DIFFICULTY_LABELS.unknown}».</p>
      </FilterSection>
      <FilterSection legend="Occasione" chosen={value.occasions.length} groupClassName={styles.group}>
        <div className={styles.chips}>
          {Occasion.options.map((o) => (
            <Chip key={o} pressed={value.occasions.includes(o)} onClick={() => onChange({ ...value, occasions: toggle(value.occasions, o) })}>
              {OCCASION_LABELS[o]}
            </Chip>
          ))}
        </div>
      </FilterSection>
      <FilterSection legend="Caratteristiche" chosen={value.attributes.length} groupClassName={styles.group}>
        <div className={styles.chips}>
          {Attribute.options.map((a) => (
            <Chip key={a} pressed={value.attributes.includes(a)} onClick={() => onChange({ ...value, attributes: toggle(value.attributes, a) })}>
              {ATTRIBUTE_LABELS[a]}
            </Chip>
          ))}
        </div>
      </FilterSection>
    </div>
  );
}
