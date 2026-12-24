import type { CalendarDays, Meal, MealSlot } from "@boh/contracts";
import { MEAL_SLOTS } from "@boh/contracts";
import { Plus } from "lucide-react";
import { type MouseEvent, useRef, useState } from "react";
import { useDrop } from "react-aria-components";
import { Icon } from "../../components/ui/Icon.tsx";
import { dayTitle, mealsIn, weekdayOf } from "./data.ts";
import { placesFor, type TileProps } from "./MealTile.tsx";
import { canMoveTo, type Place } from "./move.ts";
import { DropZone, type WeekDrag, WeekPlace } from "./WeekPlace.tsx";
import styles from "./week.module.css";

export type DayLink = { href: string; onClick: (e: MouseEvent<HTMLAnchorElement>) => void };
/** Open and closed places (`useOpenSlots`): the same for the seven days, remembered by the device. */
export type SlotsOpen = { isOpen: (slot: MealSlot) => boolean; toggle: (slot: MealSlot, open: boolean) => void };
type AgendaProps = TileProps & {
  data: CalendarDays;
  /** The places the week uses: «Aggiungi» puts a meal in them first, and a dragged one goes there. */
  slots: MealSlot[];
  open: SlotsOpen;
  today: string;
  dayLink: (date: string) => DayLink;
  onAdd: (date: string, el: HTMLElement) => void;
  /** Missing on phones and while a move is being saved: then nothing can be dragged. */
  onMove?: (meal: Meal, to: Place) => void;
};

/** The days one adds a meal to from the week: a past one still in the window is added to from its day. */
export const addableFromWeek = (data: CalendarDays, today: string) => (date: string) => date >= today && date >= data.writableFrom && date <= data.writableTo;

/**
 * The week as an agenda (docs/design.md, «La settimana»; owner's choice, 24/12/2026): a row for each
 * day, with its number at the left and, beside it, only the places that have something, as cards all
 * alike. An empty day is one low row. On a phone the same row is a block, its cards one under the
 * other. The place a meal is added to is asked in its form.
 */
export function WeekAgenda({ data, slots, open, today, dayLink, onAdd, onMove, ...tiles }: AgendaProps) {
  const [dragged, setDragged] = useState<Meal | null>(null);
  const window = { from: data.writableFrom, to: data.writableTo };
  const mealsAt = (at: Place) => mealsIn(data.days.find((d) => d.date === at.date)?.meals ?? [], at.slot);
  const canDrop = (meal: Meal, to: Place) => !!onMove && canMoveTo(meal, to, mealsAt(to), window);
  const drag: WeekDrag = {
    meal: dragged,
    onDrag: setDragged,
    // A place with room somewhere, or others to change order with in its own.
    canDrag: (meal) => !tiles.swapping && (canDrop(meal, meal) || data.days.some((d) => slots.some((slot) => canDrop(meal, { date: d.date, slot })))),
    canDrop,
    onMove: (meal, to) => onMove?.(meal, to),
  };
  const addable = addableFromWeek(data, today);
  return (
    <div className={styles.week} role="group" aria-label="Pasti della settimana" data-empty={data.days.every((d) => d.meals.length === 0) || undefined}>
      {data.days.map((d) => (
        <DayRow
          key={d.date}
          date={d.date}
          meals={d.meals}
          slots={slots}
          open={open}
          today={today}
          link={dayLink(d.date)}
          onAdd={addable(d.date) && !tiles.swapping && placesFor(d.meals, slots) ? (el) => onAdd(d.date, el) : undefined}
          drag={drag}
          {...tiles}
        />
      ))}
    </div>
  );
}

function DayRow({
  date,
  meals,
  slots,
  open,
  today,
  link,
  onAdd,
  drag,
  ...tiles
}: TileProps & { date: string; meals: Meal[]; slots: MealSlot[]; open: SlotsOpen; today: string; link: DayLink; onAdd?: (el: HTMLElement) => void; drag: WeekDrag }) {
  const used = MEAL_SLOTS.filter((slot) => mealsIn(meals, slot).length > 0);
  const dragged = drag.meal;
  // Let go on the row but on no place in particular: the same place it had, after the others there.
  const same = dragged && dragged.date !== date ? { date, slot: dragged.slot, position: mealsIn(meals, dragged.slot).filter((m) => !m.readOnly).length } : null;
  const ref = useRef<HTMLElement>(null);
  const { dropProps, isDropTarget } = useDrop({
    ref,
    getDropOperation: () => (dragged && same && drag.canDrop(dragged, same) ? "move" : "cancel"),
    onDrop: () => {
      if (dragged && same && drag.canDrop(dragged, same)) drag.onMove(dragged, same);
    },
  });
  const aimed = isDropTarget && dragged ? dragged.slot : null;
  // Only the places the week uses, or they would cover the row: the others are in «Sposta».
  const zones = dragged ? slots.filter((slot) => !used.includes(slot) && drag.canDrop(dragged, { date, slot })) : [];
  const title = dayTitle(date);
  return (
    <section
      {...dropProps}
      ref={ref}
      className={styles.day}
      aria-label={title}
      data-empty={used.length === 0 || undefined}
      data-past={date < today || undefined}
      data-today={date === today || undefined}
    >
      <h3 className={styles.dayTitle}>
        <a {...link} className={styles.dayLink} aria-label={`Apri ${title.toLowerCase()}`} aria-current={date === today ? "date" : undefined}>
          <span className={`${styles.number} num`}>{Number(date.slice(8))}</span>
          <span className={styles.weekday}>
            {weekdayOf(date)}
            {date === today ? <span className={styles.todayMark}>oggi</span> : null}
          </span>
        </a>
      </h3>
      <div className={styles.places}>
        {used.map((slot) => (
          <WeekPlace key={slot} date={date} slot={slot} meals={mealsIn(meals, slot)} isOpen={open.isOpen(slot)} onToggle={open.toggle} aimed={aimed === slot} drag={drag} {...tiles} />
        ))}
      </div>
      {onAdd ? (
        // The words are on wide screens; on a phone, where the row has no room, the plus and its name.
        <button type="button" className={styles.plus} aria-label={`Aggiungi a ${title.toLowerCase()}`} title="Aggiungi un pasto" onClick={(e) => onAdd(e.currentTarget)}>
          <Icon as={Plus} size={18} />
          <span className={styles.plusText}>Aggiungi</span>
        </button>
      ) : null}
      {zones.length > 0 ? (
        <div className={styles.zones}>
          {zones.map((slot) => (
            <DropZone key={slot} date={date} slot={slot} aimed={aimed === slot} drag={drag} />
          ))}
        </div>
      ) : null}
    </section>
  );
}
