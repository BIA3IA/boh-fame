import type { CalendarDays, MealSlot } from "@boh/contracts";
import { CALENDAR_LIMITS } from "@boh/contracts";
import type { MouseEvent } from "react";
import { dayShort, dayTitle, mealsIn, SLOT_LABEL } from "./data.ts";
import { AddButton, MealTiles, type OnAdd, ownCount, type TileProps } from "./MealTile.tsx";
import styles from "./week.module.css";

export type DayLink = { href: string; onClick: (e: MouseEvent<HTMLAnchorElement>) => void };
export type WeekProps = TileProps & { data: CalendarDays; slots: MealSlot[]; today: string; dayLink: (date: string) => DayLink; onAdd: OnAdd };

/** The days one adds a meal to from the week: a past one still in the window is added to from its day. */
export const addableFromWeek = (data: CalendarDays, today: string) => (date: string) => date >= today && date >= data.writableFrom && date <= data.writableTo;

/** Desktop: seven columns, a row per place (docs/algoritmi/calendario.md §13.3). */
export function WeekGrid({ data, slots, today, dayLink, onAdd, ...tiles }: WeekProps) {
  const addable = addableFromWeek(data, today);
  return (
    <div className={styles.week}>
      <div className={styles.grid} role="table" aria-label="Pasti della settimana">
        <div className={styles.row} role="row">
          <span className={styles.corner} role="columnheader">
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
                <div key={d.date} role="cell" className={styles.cell} data-past={d.date < today || undefined}>
                  <MealTiles meals={here} {...tiles} />
                  {addable(d.date) && ownCount(d.meals, slot) < CALENDAR_LIMITS.mealsPerSlot && !tiles.swapping ? (
                    <AddButton date={d.date} slot={slot} onAdd={onAdd} quiet={here.length > 0} />
                  ) : null}
                </div>
              );
            })}
          </div>
        ))}
      </div>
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
