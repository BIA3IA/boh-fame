import type { Meal, MealSlot } from "@boh/contracts";
import { type ReactNode, useRef, useState } from "react";
import { useDrop } from "react-aria-components";
import { MealTiles, type TileProps, Thumbs } from "./MealTile.tsx";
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

/** Its place among the meals that can be ordered, from where the pointer is: over the upper half of one, before it. */
function positionAt(cell: HTMLElement, meals: readonly Meal[], y: number): number {
  const top = cell.getBoundingClientRect().top;
  const tiles = [...cell.querySelectorAll<HTMLElement>("li[data-meal]")];
  const at = meals.findIndex((m) => {
    const box = tiles.find((t) => t.dataset.meal === m.id)?.getBoundingClientRect();
    return box && y + top < box.top + box.height / 2;
  });
  return at < 0 ? meals.length : at;
}

/**
 * A place of a day in the grid: all of it takes the meal that is let go on it. With meals already
 * there the new one is added, never swapped, and a line says before or after which.
 */
export function WeekCell({ date, slot, past, meals, closed = false, drag, children, ...tiles }: TileProps & { date: string; slot: MealSlot; past: boolean; meals: Meal[]; closed?: boolean; drag: WeekDrag; children?: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<number | null>(null);
  const dragged = drag.meal;
  const own = meals.filter((m) => !m.readOnly);
  // Its index here, where it already is.
  const home = own.findIndex((m) => m.id === dragged?.id);
  const others = own.filter((m) => m.id !== dragged?.id);
  const where = (y: number) => (ref.current ? positionAt(ref.current, others, y) : others.length);
  const { dropProps, isDropTarget } = useDrop({
    ref,
    getDropOperation: () => (dragged && drag.canDrop(dragged, { date, slot }) ? "move" : "cancel"),
    onDropEnter: (e) => setAt(where(e.y)),
    onDropMove: (e) => setAt(where(e.y)),
    onDropExit: () => setAt(null),
    onDrop: (e) => {
      const position = where(e.y);
      if (!dragged || !drag.canDrop(dragged, { date, slot }) || position === home) return;
      drag.onMove(dragged, { date, slot, position });
    },
  });
  const over = isDropTarget && dragged !== null;
  const last = others.at(-1);
  // Let go where it already is, nothing changes: no line.
  const line = !over || at === null || !last || at === home ? undefined : others[at] ? { id: others[at].id, edge: "before" as const } : { id: last.id, edge: "after" as const };
  return (
    <div {...dropProps} ref={ref} role="cell" className={styles.cell} data-past={past || undefined} data-closed={closed || undefined} data-drop={(over && home < 0) || undefined}>
      {/* Closed: small pictures, no tiles to put it between, so it goes after the others. */}
      {closed ? <Thumbs meals={meals} {...tiles} /> : <MealTiles meals={meals} drag={drag} line={line} {...tiles} />}
      {children}
    </div>
  );
}
