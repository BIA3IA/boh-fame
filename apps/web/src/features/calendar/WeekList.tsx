import { CALENDAR_LIMITS } from "@boh/contracts";
import { dayTitle, mealsIn, SLOT_LABEL } from "./data.ts";
import { AddButton, MealTiles, ownCount } from "./MealTile.tsx";
import { addableFromWeek, DayHeader, type WeekProps } from "./WeekGrid.tsx";
import styles from "./week.module.css";

/**
 * Phones: the days one under the other (docs/algoritmi/calendario.md §13.2). A place with a meal is a
 * full-width tile under its name; the empty ones of a day share one row, so that an empty week is
 * seven short rows.
 */
export function WeekList({ data, slots, today, onAdd, ...tiles }: Omit<WeekProps, "dayLink">) {
  const addable = addableFromWeek(data, today);
  return (
    <div className={styles.list}>
      {data.days.map((d) => {
        const canAdd = (slot: (typeof slots)[number]) => addable(d.date) && !tiles.swapping && ownCount(d.meals, slot) < CALENDAR_LIMITS.mealsPerSlot;
        const filled = slots.filter((slot) => mealsIn(d.meals, slot).length > 0);
        const empty = slots.filter((slot) => !filled.includes(slot) && canAdd(slot));
        return (
          <section key={d.date} className={styles.listDay} data-past={d.date < today || undefined} aria-labelledby={`titolo-${d.date}`}>
            <h3 id={`titolo-${d.date}`} className={styles.listTitle} data-today={d.date === today || undefined}>
              {dayTitle(d.date)}
              {d.date === today ? <span className={styles.todayMark}>oggi</span> : null}
            </h3>
            {filled.map((slot) => (
              <div key={slot}>
                <div className={styles.listSlotHead}>
                  <span className={styles.slot}>{SLOT_LABEL[slot]}</span>
                  {canAdd(slot) ? <AddButton date={d.date} slot={slot} onAdd={onAdd} quiet /> : null}
                </div>
                <MealTiles meals={mealsIn(d.meals, slot)} side {...tiles} />
              </div>
            ))}
            {empty.length > 0 ? (
              <div className={styles.emptySlots}>
                {empty.map((slot) => (
                  <AddButton key={slot} date={d.date} slot={slot} onAdd={onAdd} word />
                ))}
              </div>
            ) : null}
          </section>
        );
      })}
    </div>
  );
}

/** Phones: the seven days on one row, each a link to its day. */
export function DayStrip({ data, today, dayLink }: Pick<WeekProps, "data" | "today" | "dayLink">) {
  return (
    <nav className={styles.strip} aria-label="Giorni della settimana">
      {data.days.map((d) => (
        <DayHeader key={d.date} date={d.date} today={today} link={dayLink(d.date)} />
      ))}
    </nav>
  );
}
