import { ATTRIBUTE_LABELS, Attribute, CATEGORY_LABELS, Category, DIFFICULTY_LABELS, Difficulty, OCCASION_LABELS, Occasion } from "@boh/contracts";
import type { ReactNode } from "react";
import { Chip } from "../../components/ui/Controls.tsx";
import f from "../forms.module.css";
import styles from "./tags.module.css";

export interface RecipeTags {
  difficulty: Difficulty;
  categories: Category[];
  occasions: Occasion[];
  attributes: Attribute[];
}

/** What the import guessed, said next to the group it concerns. */
export type TagHints = Partial<Record<"categories" | "difficulty", string>>;

const toggle = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
const KNOWN_DIFFICULTIES = Difficulty.options.filter((d) => d !== "unknown");

function Group({ legend, hint, children }: { legend: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <fieldset className={styles.group}>
      <legend className={f.label}>{legend}</legend>
      {hint ? <p className={f.hint}>{hint}</p> : null}
      <div className={styles.chips}>{children}</div>
    </fieldset>
  );
}

/**
 * The tags of a recipe as toggles (docs/decisions.md, «Tag delle ricette», 18/12/2026):
 * the same picker in the form, on the import review and on the recipe page. Difficulty is
 * one choice; pressing the chosen one again leaves it «non indicata».
 */
export function TagPicker({ value, onChange, hints }: { value: RecipeTags; onChange: (v: RecipeTags) => void; hints?: TagHints }) {
  return (
    <div className={styles.picker}>
      <Group legend="Categoria" hint={hints?.categories}>
        {Category.options.map((c) => (
          <Chip key={c} pressed={value.categories.includes(c)} onClick={() => onChange({ ...value, categories: toggle(value.categories, c) })}>
            {CATEGORY_LABELS[c]}
          </Chip>
        ))}
      </Group>
      <Group legend="Difficoltà" hint={hints?.difficulty}>
        {KNOWN_DIFFICULTIES.map((d) => (
          <Chip key={d} pressed={value.difficulty === d} onClick={() => onChange({ ...value, difficulty: value.difficulty === d ? "unknown" : d })}>
            {DIFFICULTY_LABELS[d]}
          </Chip>
        ))}
      </Group>
      <Group legend="Occasioni">
        {Occasion.options.map((o) => (
          <Chip key={o} pressed={value.occasions.includes(o)} onClick={() => onChange({ ...value, occasions: toggle(value.occasions, o) })}>
            {OCCASION_LABELS[o]}
          </Chip>
        ))}
      </Group>
      <Group legend="Caratteristiche">
        {Attribute.options.map((a) => (
          <Chip key={a} pressed={value.attributes.includes(a)} onClick={() => onChange({ ...value, attributes: toggle(value.attributes, a) })}>
            {ATTRIBUTE_LABELS[a]}
          </Chip>
        ))}
      </Group>
    </div>
  );
}
