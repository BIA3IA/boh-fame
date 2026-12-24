import type { CalendarDays, Meal, MealSlot } from "@boh/contracts";
import { MEAL_SLOTS } from "@boh/contracts";
import { ChevronDown } from "lucide-react";
import { type MouseEvent, useState } from "react";
import { Icon } from "../../components/ui/Icon.tsx";
import { dayShort, dayTitle, mealsIn, SLOT_LABEL } from "./data.ts";
import { AddButton, hasRoom, type OnAdd, type TileProps } from "./MealTile.tsx";
import { canMoveTo, type Place } from "./move.ts";
import { WeekCell } from "./WeekCell.tsx";
import styles from "./week.module.css";

export type DayLink = { href: string; onClick: (e: MouseEvent<HTMLAnchorElement>) => void };
/** Open and closed places (`useOpenSlots`): shared by the grid and the list, remembered by the device. */
export type SlotsOpen = { isOpen: (slot: MealSlot) => boolean; toggle: (slot: MealSlot, open: boolean) => void };
export type WeekProps = TileProps & { data: CalendarDays; open: SlotsOpen; today: string; dayLink: (date: string) => DayLink; onAdd: OnAdd };

/** The days one adds a meal to from the week: a past one still in the window is added to from its day. */
export const addableFromWeek = (data: CalendarDays, today: string) => (date: string) => date >= today && date >= data.writableFrom && date <= data.writableTo;

/** «3 piatti»: what a closed place holds this week, next to its name. */
export const dishesLabel = (n: number) => (n === 0 ? "vuoto" : n === 1 ? "1 piatto" : `${n} piatti`);

/**
 * Desktop: seven columns, a row per place (docs/algoritmi/calendario.md §13.3), each row a card of
 * its own whose name opens and closes it (owner's choice, 24/12/2026). Open, every dish is a tile
 * with its picture and a faint «+» under the last while there is room; closed, a small picture for
 * each dish, so the week stays short with the dishes still in sight. A closed place still takes a
 * dragged meal, at the end of its own.
 * `onMove`: missing while a move is being saved, and then nothing can be dragged.
 */
export function WeekGrid({ data, open, today, dayLink, onAdd, onMove, ...tiles }: WeekProps & { onMove?: (meal: Meal, to: Place) => void }) {
  const [dragged, setDragged] = useState<Meal | null>(null);
  const window = { from: data.writableFrom, to: data.writableTo };
  const mealsAt = (at: Place) => mealsIn(data.days.find((d) => d.date === at.date)?.meals ?? [], at.slot);
  const canDrop = (meal: Meal, to: Place) => !!onMove && canMoveTo(meal, to, mealsAt(to), window);
  const drag = {
    meal: dragged,
    onDrag: setDragged,
    // A place with room somewhere, or others to change order with in its own.
    canDrag: (meal: Meal) => !tiles.swapping && (canDrop(meal, meal) || data.days.some((d) => MEAL_SLOTS.some((slot) => canDrop(meal, { date: d.date, slot })))),
    canDrop,
    onMove: (meal: Meal, to: Place) => onMove?.(meal, to),
  };
  const addable = addableFromWeek(data, today);
  return (
    <div className={styles.grid} role="table" aria-label="Pasti della settimana">
      <div className={styles.headRow} role="row">
        <span role="columnheader">
          <span className="visually-hidden">Posto</span>
        </span>
        {data.days.map((d) => (
          <span key={d.date} role="columnheader" className={styles.day} aria-label={dayTitle(d.date)}>
            <DayHeader date={d.date} today={today} link={dayLink(d.date)} />
          </span>
        ))}
      </div>
      {MEAL_SLOTS.map((slot) => {
        const isOpen = open.isOpen(slot);
        return (
          <div key={slot} className={styles.row} role="row" data-closed={!isOpen || undefined}>
            <span role="rowheader" className={styles.slot}>
              <button type="button" className={styles.slotToggle} aria-expanded={isOpen} onClick={() => open.toggle(slot, !isOpen)}>
                <Icon as={ChevronDown} size={16} className={styles.chevron} />
                <span>{SLOT_LABEL[slot]}</span>
              </button>
            </span>
            {data.days.map((d) => {
              const here = mealsIn(d.meals, slot);
              const plus = isOpen && addable(d.date) && !tiles.swapping && hasRoom(d.meals, slot);
              return (
                <WeekCell key={d.date} date={d.date} slot={slot} past={d.date < today} meals={here} closed={!isOpen} drag={drag} {...tiles}>
                  {plus ? <AddButton date={d.date} slot={slot} onAdd={onAdd} under={here.length > 0} /> : null}
                </WeekCell>
              );
            })}
          </div>
        );
      })}
    </div>
  );
}

/** A day on top of its column, and in the strip of the phone: small weekday, big number, all of it the link. */
export function DayHeader({ date, today, link }: { date: string; today: string; link: DayLink }) {
  const { weekday, day } = dayShort(date);
  return (
    <a {...link} className={styles.dayLink} data-past={date < today || undefined} aria-label={`Apri ${dayTitle(date)}`} aria-current={date === today ? "date" : undefined}>
      <span className={styles.weekday}>{weekday}</span>
      <span className={`${styles.number} num`}>{day}</span>
    </a>
  );
}
