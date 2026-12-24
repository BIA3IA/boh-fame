import type { Meal, MealSlot } from "@boh/contracts";
import { ChevronDown } from "lucide-react";
import { useRef, useState } from "react";
import { useDrop } from "react-aria-components";
import { Icon } from "../../components/ui/Icon.tsx";
import { SLOT_LABEL } from "./data.ts";
import { MealTiles, type TileProps } from "./MealTile.tsx";
import type { Place } from "./move.ts";
import styles from "./week.module.css";

/** The meals of the week that can be dragged, the one that is, and where it may be let go (docs/design.md, «La settimana»). */
export type WeekDrag = {
  meal: Meal | null;
  onDrag: (meal: Meal | null) => void;
  canDrag: (meal: Meal) => boolean;
  canDrop: (meal: Meal, to: Place) => boolean;
  onMove: (meal: Meal, to: Place) => void;
};

/**
 * Its place among the meals that can be ordered, from where the pointer is. The cards go left to
 * right and then to a new line: over the left half of one, it goes before it.
 */
function positionAt(place: HTMLElement, meals: readonly Meal[], x: number, y: number): number {
  const from = place.getBoundingClientRect();
  const boxes = new Map([...place.querySelectorAll<HTMLElement>("li[data-meal]")].map((c) => [c.dataset.meal, c.getBoundingClientRect()]));
  const tops = [...boxes.values()].map((b) => b.top);
  // The line the pointer is on: the last one that starts above it, or the first.
  const line = Math.max(Math.min(...tops), ...tops.filter((top) => top <= from.top + y));
  const at = meals.findIndex((m) => {
    const box = boxes.get(m.id);
    return box && (box.top > line || (box.top === line && from.left + x < box.left + box.width / 2));
  });
  return at < 0 ? meals.length : at;
}

type PlaceProps = { date: string; slot: MealSlot; drag: WeekDrag; /** The row is under the pointer, and a meal let go there comes here. */ aimed: boolean };

/**
 * A place of a day that has something: its name, which opens and closes it, and its cards. All of it
 * takes the meal that is let go on it: the new one is added, never swapped, and a line says before or
 * after which. Closed, it still takes it, and the cards are their photos alone.
 */
export function WeekPlace({ date, slot, meals, isOpen, onToggle, aimed, drag, ...tiles }: TileProps & PlaceProps & { meals: Meal[]; isOpen: boolean; onToggle: (slot: MealSlot, open: boolean) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<number | null>(null);
  const dragged = drag.meal;
  const own = meals.filter((m) => !m.readOnly);
  // Its index here, where it already is.
  const home = own.findIndex((m) => m.id === dragged?.id);
  const others = own.filter((m) => m.id !== dragged?.id);
  const where = (e: { x: number; y: number }) => (ref.current ? positionAt(ref.current, others, e.x, e.y) : others.length);
  const { dropProps, isDropTarget } = useDrop({
    ref,
    getDropOperation: () => (dragged && drag.canDrop(dragged, { date, slot }) ? "move" : "cancel"),
    onDropEnter: (e) => setAt(where(e)),
    onDropMove: (e) => setAt(where(e)),
    onDropExit: () => setAt(null),
    onDrop: (e) => {
      const position = where(e);
      if (!dragged || !drag.canDrop(dragged, { date, slot }) || position === home) return;
      drag.onMove(dragged, { date, slot, position });
    },
  });
  const over = isDropTarget && dragged !== null;
  const last = others.at(-1);
  // Let go where it already is, nothing changes: no line.
  const line = !over || at === null || !last || at === home ? undefined : others[at] ? { id: others[at].id, edge: "before" as const } : { id: last.id, edge: "after" as const };
  return (
    <div {...dropProps} ref={ref} role="group" aria-label={SLOT_LABEL[slot]} className={styles.place} data-closed={!isOpen || undefined} data-drop={(over && home < 0) || aimed || undefined}>
      <button type="button" className={styles.slotToggle} aria-expanded={isOpen} onClick={() => onToggle(slot, !isOpen)}>
        <span>{SLOT_LABEL[slot]}</span>
        <Icon as={ChevronDown} size={14} className={styles.chevron} />
      </button>
      <MealTiles meals={meals} closed={!isOpen} drag={drag} line={line} {...tiles} />
    </div>
  );
}

/** While a meal is dragged: a place of the day that has nothing yet, and can take it. */
export function DropZone({ date, slot, aimed, drag }: PlaceProps) {
  const ref = useRef<HTMLDivElement>(null);
  const dragged = drag.meal;
  const { dropProps, isDropTarget } = useDrop({
    ref,
    getDropOperation: () => (dragged && drag.canDrop(dragged, { date, slot }) ? "move" : "cancel"),
    onDrop: () => {
      if (dragged && drag.canDrop(dragged, { date, slot })) drag.onMove(dragged, { date, slot, position: 0 });
    },
  });
  return (
    <div {...dropProps} ref={ref} className={styles.zone} data-zone={slot} data-drop={isDropTarget || aimed || undefined}>
      {SLOT_LABEL[slot]}
    </div>
  );
}
