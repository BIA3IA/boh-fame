import type { CalendarDays, Meal, MealSlot } from "@boh/contracts";
import { type MouseEvent, useState } from "react";
import { dayShort, dayTitle, mealsIn, SLOT_LABEL } from "./data.ts";
import { AddButton, type OnAdd, type TileProps } from "./MealTile.tsx";
import { canMoveTo, type Place } from "./move.ts";
import { WeekCell } from "./WeekCell.tsx";
import styles from "./week.module.css";

export type DayLink = { href: string; onClick: (e: MouseEvent<HTMLAnchorElement>) => void };
export type WeekProps = TileProps & { data: CalendarDays; slots: MealSlot[]; today: string; dayLink: (date: string) => DayLink; onAdd: OnAdd };

/** The days one adds a meal to from the week: a past one still in the window is added to from its day. */
export const addableFromWeek = (data: CalendarDays, today: string) => (date: string) => date >= today && date >= data.writableFrom && date <= data.writableTo;

/**
 * Desktop: seven columns, a row per place (docs/algoritmi/calendario.md §13.3). Only an empty place
 * has its «+»: a second meal in the same one is added from the panel of the first, or dragged there.
 * `onMove`: missing while a move is being saved, and then nothing can be dragged.
 */
export function WeekGrid({ data, slots, today, dayLink, onAdd, onMove, ...tiles }: WeekProps & { onMove?: (meal: Meal, to: Place) => void }) {
  const [dragged, setDragged] = useState<Meal | null>(null);
  const window = { from: data.writableFrom, to: data.writableTo };
  const mealsAt = (at: Place) => mealsIn(data.days.find((d) => d.date === at.date)?.meals ?? [], at.slot);
  const canDrop = (meal: Meal, to: Place) => !!onMove && canMoveTo(meal, to, mealsAt(to), window);
  const drag = {
    meal: dragged,
    onDrag: setDragged,
    // A place with room somewhere, or others to change order with in its own.
    canDrag: (meal: Meal) => !tiles.swapping && (canDrop(meal, meal) || data.days.some((d) => slots.some((slot) => canDrop(meal, { date: d.date, slot })))),
    canDrop,
    onMove: (meal: Meal, to: Place) => onMove?.(meal, to),
  };
  const addable = addableFromWeek(data, today);
  return (
    <div className={styles.grid} role="table" aria-label="Pasti della settimana">
      <div className={styles.row} role="row">
        <span role="columnheader">
          <span className="visually-hidden">Posto</span>
        </span>
        {data.days.map((d) => (
          <span key={d.date} role="columnheader" className={styles.day} aria-label={dayTitle(d.date)}>
            <DayHeader date={d.date} today={today} link={dayLink(d.date)} />
          </span>
        ))}
      </div>
      {slots.map((slot) => (
        <div key={slot} className={styles.row} role="row">
          <span role="rowheader" className={styles.slot}>
            {SLOT_LABEL[slot]}
          </span>
          {data.days.map((d) => {
            const here = mealsIn(d.meals, slot);
            return (
              <WeekCell key={d.date} date={d.date} slot={slot} past={d.date < today} meals={here} drag={drag} {...tiles}>
                {here.length === 0 && addable(d.date) && !tiles.swapping ? <AddButton date={d.date} slot={slot} onAdd={onAdd} /> : null}
              </WeekCell>
            );
          })}
        </div>
      ))}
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
