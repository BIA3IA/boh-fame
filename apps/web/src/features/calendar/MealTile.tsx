import type { Meal, MealSlot } from "@boh/contracts";
import { House, MessageCircle, MessageSquareText, Plus } from "lucide-react";
import { Icon } from "../../components/ui/Icon.tsx";
import { optionsOf, optionsPreview, proposalsLabel } from "./choice.ts";
import { commentsLabel, dayTitle, mealsIn, newLabel, portionsLabel, SLOT_LABEL, unavailableLabel } from "./data.ts";
import { inListsLabel } from "./shopping.ts";
import { absentLabel, warningSign } from "./TableSection.tsx";
import styles from "./week.module.css";

/** The meals of a place that count for its three: in «Mie» the house meals don't (§3.1). */
export const ownCount = (meals: readonly Meal[], slot: MealSlot) => mealsIn(meals, slot).filter((m) => !m.readOnly).length;

export type TileProps = {
  swapping: boolean;
  /** The one open in the panel beside the grid; undefined where nothing stays beside it. */
  selectedId?: string | null;
  onMeal: (meal: Meal, el: HTMLElement) => void;
};

/** Where focus goes when the «+» that put a meal is gone. */
export const tileId = (mealId: string) => `tessera-${mealId}`;

/**
 * The meals of a place in the week, as tiles (docs/design.md, «La settimana»): the photo when the
 * recipe has one, the title, the portions, then only the signs that ask for something. The whole
 * tile is pressed; what it is short on is in its name and in its panel.
 */
export function MealTiles({ meals, side = false, swapping, selectedId, onMeal }: TileProps & { meals: Meal[]; side?: boolean }) {
  if (meals.length === 0) return null;
  // In «Mie», a house meal next to one of mine: «ci sei alla cena di casa?» (§3.1).
  const ownHere = meals.some((m) => !m.readOnly);
  return (
    <ul className={styles.tiles}>
      {meals.map((m) => (
        <li key={m.id}>
          <button
            type="button"
            id={tileId(m.id)}
            className={styles.tile}
            data-side={side || undefined}
            data-undecided={m.kind === "undecided" || undefined}
            data-swapping={swapping || undefined}
            aria-pressed={selectedId === undefined ? undefined : selectedId === m.id}
            disabled={swapping && m.readOnly}
            aria-label={mealLabel(m, ownHere)}
            onClick={(e) => onMeal(m, e.currentTarget)}
          >
            {m.recipe?.available && m.recipe.imageUrl ? (
              <span className={styles.photo}>
                <img src={m.recipe.imageUrl} alt="" loading="lazy" referrerPolicy="no-referrer" />
              </span>
            ) : null}
            <span className={styles.text}>
              {m.readOnly && m.houseName ? (
                <span className={styles.house}>
                  <Icon as={House} size={14} />
                  {m.houseName}
                </span>
              ) : null}
              <span className={styles.title}>{m.kind === "undecided" ? "Da decidere" : m.title}</span>
              <Facts meal={m} preview={side} />
              <Signs meal={m} ownHere={ownHere} />
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function Facts({ meal: m, preview }: { meal: Meal; preview: boolean }) {
  if (m.kind === "undecided") {
    const n = optionsOf(m).length;
    return (
      <>
        <span className="num">{n > 0 ? proposalsLabel(n) : optionsPreview(m)}</span>
        {preview && n > 0 ? <span className={styles.preview}>{optionsPreview(m)}</span> : null}
      </>
    );
  }
  if (m.kind === "free") return <span>Non nella spesa</span>;
  return m.servings !== null ? <span className="num">{portionsLabel(m.servings)}</span> : null;
}

function Signs({ meal: m, ownHere }: { meal: Meal; ownHere: boolean }) {
  const absent = absentLabel(m.table);
  const warning = warningSign(m);
  const comments = m.comments?.count ?? 0;
  return (
    <>
      {m.recipe && !m.recipe.available ? <span className={styles.warn}>{unavailableLabel(m)}</span> : null}
      {warning ? <span className={styles.warn}>{warning}</span> : null}
      {absent ? <span className={styles.warn}>{absent}</span> : null}
      {m.readOnly && ownHere ? <span>Hai anche un pasto tuo</span> : null}
      {inListsLabel(m) ? <span>In lista</span> : null}
      {m.note || comments > 0 || m.comments?.unread ? (
        <span className={styles.marks}>
          {m.note ? <Icon as={MessageSquareText} size={14} /> : null}
          {comments > 0 ? (
            <span className={styles.count}>
              <Icon as={MessageCircle} size={14} />
              <span className="num">{comments}</span>
            </span>
          ) : null}
          {m.comments && m.comments.unread > 0 ? <span className={styles.new}>{newLabel(m.comments)}</span> : null}
        </span>
      ) : null}
    </>
  );
}

/** What a screen reader says for a meal: the same facts as the tile, with commas. */
function mealLabel(m: Meal, ownHere = false): string {
  const parts = [m.kind === "undecided" ? "Da decidere" : m.title];
  if (m.readOnly && m.houseName) parts.push(`pasto di ${m.houseName}`);
  if (m.kind === "recipe" && m.servings !== null) parts.push(portionsLabel(m.servings));
  if (m.kind === "free") parts.push("non nella spesa");
  if (inListsLabel(m)) parts.push(inListsLabel(m)!.replace("In lista", "in lista"));
  if (m.kind === "undecided") parts.push(optionsOf(m).length > 0 ? `${proposalsLabel(optionsOf(m).length)}: ${optionsPreview(m)}` : optionsPreview(m));
  if (m.recipe && !m.recipe.available) parts.push(unavailableLabel(m));
  const absent = absentLabel(m.table);
  // «Giulia non c'è» keeps the name as it is; «Non ci sei» goes in the middle of the sentence.
  if (absent) parts.push(absent.startsWith("Non ") ? absent.toLowerCase() : absent);
  const warning = warningSign(m);
  if (warning) parts.push(warning.toLowerCase());
  if (m.readOnly && ownHere) parts.push("hai anche un pasto tuo");
  if (m.note) parts.push("ha una nota");
  if (m.comments && m.comments.count > 0) parts.push(commentsLabel(m.comments.count));
  if (m.comments && m.comments.unread > 0) parts.push(newLabel(m.comments));
  return parts.join(", ");
}

export type OnAdd = (date: string, slot: MealSlot, el: HTMLElement) => void;

/**
 * An empty place: just a quiet «+», never the word twenty times over the dishes. `quiet`, under a
 * meal, for a second one; `word`, on phones, says which place, since there is no row to say it.
 */
export function AddButton({ date, slot, onAdd, quiet = false, word = false }: { date: string; slot: MealSlot; onAdd: OnAdd; quiet?: boolean; word?: boolean }) {
  return (
    <button
      type="button"
      className={styles.plus}
      data-quiet={quiet || undefined}
      data-word={word || undefined}
      aria-label={`Aggiungi ${SLOT_LABEL[slot].toLowerCase()}, ${dayTitle(date).toLowerCase()}`}
      onClick={(e) => onAdd(date, slot, e.currentTarget)}
    >
      {word ? SLOT_LABEL[slot] : null}
      <Icon as={Plus} size={18} />
    </button>
  );
}
