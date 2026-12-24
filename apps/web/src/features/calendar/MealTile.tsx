import type { Meal, MealSlot } from "@boh/contracts";
import { CALENDAR_LIMITS, MEAL_SLOTS } from "@boh/contracts";
import { House } from "lucide-react";
import { useState } from "react";
import { RecipeArt } from "../../components/ui/RecipeArt.tsx";
import { Icon } from "../../components/ui/Icon.tsx";
import { deadlineShort, isTied, optionsLabel, optionsOf, optionsPreview } from "./choice.ts";
import { commentsLabel, mealsIn, newLabel, portionsLabel, unavailableLabel } from "./data.ts";
import { useDrag } from "react-aria-components";
import { houseLabel } from "../houses/data.ts";
import { cookForText, originSign } from "./leftovers-text.ts";
import { inListsLabel } from "./shopping.ts";
import { absentLabel, warningSign } from "./TableSection.tsx";
import type { WeekDrag } from "./WeekPlace.tsx";
import styles from "./week.module.css";

/** Whether a place of a day takes one more: in «Mie» the house meals don't count for its three (§3.1). */
export const hasRoom = (meals: readonly Meal[], slot: MealSlot) => mealsIn(meals, slot).filter((m) => !m.readOnly).length < CALENDAR_LIMITS.mealsPerSlot;

/**
 * Where a meal added to a whole day can go, and where it goes unless one says otherwise: the first
 * empty place among those of the week on screen, then among the others. Null with no room at all.
 */
export function placesFor(meals: readonly Meal[], shown: readonly MealSlot[]): { slot: MealSlot; places: MealSlot[] } | null {
  const places = MEAL_SLOTS.filter((s) => hasRoom(meals, s));
  const empty = places.filter((s) => mealsIn(meals, s).length === 0);
  const slot = empty.find((s) => shown.includes(s)) ?? empty[0] ?? places[0];
  return slot ? { slot, places } : null;
}

export type TileProps = {
  swapping: boolean;
  /** The one open in the drawer over the grid, marked behind it. */
  selectedId?: string | null;
  onMeal: (meal: Meal, el: HTMLElement) => void;
};

/** Where focus goes when the «+» that put a meal is gone. */
export const tileId = (mealId: string) => `tessera-${mealId}`;

/**
 * The meals of a place in the week (docs/design.md, «La settimana»): cards all alike, the photo at
 * the left, the dish, then only the signs that ask for something. Portions, lists and notes are in
 * the card's name and in its panel. The whole card is pressed. `closed`: the photos alone.
 */
export function MealTiles({ meals, line, ...tile }: TileProps & { meals: Meal[]; closed?: boolean; drag?: WeekDrag; line?: { id: string; edge: "before" | "after" } }) {
  if (meals.length === 0) return null;
  // In «Mie», a house meal next to one of mine: «ci sei alla cena di casa?» (§3.1).
  const ownHere = meals.some((m) => !m.readOnly);
  return (
    <ul className={styles.tiles}>
      {meals.map((m) => (
        <li key={m.id} data-meal={m.id} data-line={line?.id === m.id ? line.edge : undefined}>
          <Tile meal={m} ownHere={ownHere} {...tile} />
        </li>
      ))}
    </ul>
  );
}

function Tile({ meal: m, ownHere, closed = false, swapping, selectedId, onMeal, drag }: TileProps & { meal: Meal; ownHere: boolean; closed?: boolean; drag?: WeekDrag }) {
  const { dragProps, isDragging } = useDrag({
    getItems: () => [{ "boh-meal": m.id }],
    getAllowedDropOperations: () => ["move"],
    // Only the mouse (and a long press on a tablet) drags: Enter and a screen reader's click open the
    // meal, whose «Sposta» is their way to move it. The «drag button» of react-aria is not there.
    hasDragButton: true,
    // The one being dragged stays so to the end, or its end would not be heard.
    isDisabled: !drag || (drag.meal?.id !== m.id && !drag.canDrag(m)),
    onDragStart: () => drag?.onDrag(m),
    onDragEnd: () => drag?.onDrag(null),
  });
  const title = m.kind === "undecided" ? "Da decidere" : m.title;
  return (
    <button
      {...dragProps}
      type="button"
      id={tileId(m.id)}
      className={styles.tile}
      data-closed={closed || undefined}
      data-undecided={m.kind === "undecided" || undefined}
      data-swapping={swapping || undefined}
      data-open={selectedId === m.id || undefined}
      data-dragging={isDragging || undefined}
      disabled={swapping && m.readOnly}
      aria-label={mealLabel(m, ownHere)}
      title={closed ? title : undefined}
      onClick={(e) => onMeal(m, e.currentTarget)}
    >
      <DishPhoto meal={m} className={styles.photo} />
      {closed ? null : <CardText meal={m} title={title} />}
    </button>
  );
}

function CardText({ meal: m, title }: { meal: Meal; title: string }) {
  return (
    <span className={styles.text}>
      <span className={styles.title}>{title}</span>
      {m.readOnly && m.houseName ? (
        <span className={styles.house} title={m.houseName}>
          <Icon as={House} size={14} />
          <span className={styles.houseName}>{m.houseName}</span>
        </span>
      ) : null}
      <Signs meal={m} />
    </span>
  );
}

/**
 * Every dish has its picture (owner's choice, 24/12/2026): the photo of the recipe, or, with none or
 * a link that fails, the drawing of its category in the same place, still. Decorative: the name of
 * the tile says the dish.
 */
export function DishPhoto({ meal: m, className, small = false }: { meal: Pick<Meal, "id" | "recipe">; className?: string; small?: boolean }) {
  const src = m.recipe?.available ? m.recipe.imageUrl : null;
  const [failed, setFailed] = useState<string | null>(null);
  if (src && failed !== src)
    return (
      <span className={className}>
        {/* The tile is dragged, not its photo. */}
        <img src={src} alt="" loading="lazy" referrerPolicy="no-referrer" draggable={false} onError={() => setFailed(src)} />
      </span>
    );
  return <RecipeArt categories={m.recipe?.categories ?? []} size="small" still seed={m.id} className={`${className ?? ""} ${small ? styles.artSmall : styles.art}`} />;
}

/** «si decide mer 20:00», where there is room for it; «si sta decidendo» is a sentence already. */
const deadlineSaid = (m: Meal, deadline: string) => (m.vote?.closing ? deadline : `si decide ${deadline}`);

/** «Cucinato», «Saltato», «Mangiati»: who did is in the panel. */
const cookedLabel = (m: Meal) => (m.cooked ? (m.kind === "leftovers" ? "Mangiati" : "Cucinato") : m.skipped ? "Saltato" : null);

/** Under the dish, only what asks for something or says it is done; everything is in `mealLabel`. */
function Signs({ meal: m }: { meal: Meal }) {
  const undecided = m.kind === "undecided";
  const options = optionsOf(m).length;
  const deadline = undecided ? deadlineShort(m) : null;
  const absent = absentLabel(m.table);
  const warning = warningSign(m);
  return (
    <>
      {undecided ? <span className="num">{options > 0 ? `${optionsLabel(options)}${isTied(m) ? ", pari" : ""}` : optionsPreview(m)}</span> : null}
      {deadline ? <span className="num">{deadlineSaid(m, deadline)}</span> : null}
      {undecided && m.vote?.awaitingMyVote ? <span className={styles.new}>Da votare</span> : null}
      {cookedLabel(m) ? <span>{cookedLabel(m)}</span> : null}
      {m.recipe && !m.recipe.available ? <span className={styles.warn}>{unavailableLabel(m)}</span> : null}
      {warning ? <span className={styles.warn}>{warning}</span> : null}
      {originSign(m) ? <span className={styles.warn}>{originSign(m)}</span> : null}
      {absent ? <span className={styles.warn}>{absent}</span> : null}
      {m.comments && m.comments.unread > 0 ? <span className={styles.new}>{newLabel(m.comments)}</span> : null}
    </>
  );
}

/** What a screen reader says for a meal: every fact of the meal, those only in its panel too. */
function mealLabel(m: Meal, ownHere = false): string {
  const parts = [m.kind === "undecided" ? "Da decidere" : m.title];
  if (m.readOnly && m.houseName) parts.push(`pasto di ${houseLabel(m.houseName)}`);
  if ((m.kind === "recipe" || m.kind === "leftovers") && m.servings !== null) parts.push(portionsLabel(m.servings));
  if (cookForText(m) && !m.cooked) parts.push(cookForText(m)!);
  if (m.kind === "free") parts.push("non nella spesa");
  if (cookedLabel(m)) parts.push(cookedLabel(m)!.toLowerCase());
  if (inListsLabel(m)) parts.push(inListsLabel(m)!.replace("In lista", "in lista"));
  if (m.kind === "undecided") parts.push(optionsOf(m).length > 0 ? `${optionsLabel(optionsOf(m).length)}: ${optionsPreview(m)}` : optionsPreview(m));
  if (m.kind === "undecided") {
    const deadline = deadlineShort(m);
    if (deadline) parts.push(deadlineSaid(m, deadline));
    if (isTied(m)) parts.push("pari");
    if (m.vote?.awaitingMyVote) parts.push("da votare");
  }
  if (m.recipe && !m.recipe.available) parts.push(unavailableLabel(m));
  const absent = absentLabel(m.table);
  // «Giulia non c'è» keeps the name as it is; «Non ci sei» goes in the middle of the sentence.
  if (absent) parts.push(absent.startsWith("Non ") ? absent.toLowerCase() : absent);
  const warning = warningSign(m);
  if (warning) parts.push(warning.toLowerCase());
  if (originSign(m)) parts.push(originSign(m)!.toLowerCase());
  if (m.readOnly && ownHere) parts.push("hai anche un pasto tuo");
  if (m.note) parts.push("ha una nota");
  if (m.comments && m.comments.count > 0) parts.push(commentsLabel(m.comments.count));
  if (m.comments && m.comments.unread > 0) parts.push(newLabel(m.comments));
  return parts.join(", ");
}
