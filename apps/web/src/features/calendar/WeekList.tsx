import { Plus } from "lucide-react";
import { Button } from "../../components/ui/Button.tsx";
import { Icon } from "../../components/ui/Icon.tsx";
import { dayTitle, mealsIn, SLOT_LABEL } from "./data.ts";
import { MealTiles, placesFor } from "./MealTile.tsx";
import { addableFromWeek, DayHeader, type WeekProps } from "./WeekGrid.tsx";
import styles from "./week.module.css";

/**
 * Phones: the days one under the other (docs/algoritmi/calendario.md §13.2). A place with a meal is a
 * full-width tile under its name; the empty ones don't show, and each day has one «Aggiungi», next to
 * its name, which asks for the place in its form. An empty day is one low row.
 */
export function WeekList({ data, slots, today, onAdd, ...tiles }: Omit<WeekProps, "dayLink" | "onAdd"> & { onAdd: (date: string, el: HTMLElement) => void }) {
  const addable = addableFromWeek(data, today);
  return (
    <div className={styles.list}>
      {data.days.map((d) => (
        <section key={d.date} className={styles.listDay} data-past={d.date < today || undefined} aria-labelledby={`titolo-${d.date}`}>
          <div className={styles.listHead}>
            <h3 id={`titolo-${d.date}`} className={styles.listTitle} data-today={d.date === today || undefined}>
              {dayTitle(d.date)}
              {d.date === today ? <span className={styles.todayMark}>oggi</span> : null}
            </h3>
            {addable(d.date) && !tiles.swapping && placesFor(d.meals, slots) ? (
              <Button variant="quiet" className={styles.addToDay} aria-label={`Aggiungi a ${dayTitle(d.date).toLowerCase()}`} onClick={(e) => onAdd(d.date, e.currentTarget)}>
                <Icon as={Plus} size={18} />
                Aggiungi
              </Button>
            ) : null}
          </div>
          {slots
            .filter((slot) => mealsIn(d.meals, slot).length > 0)
            .map((slot) => (
              <div key={slot} className={styles.listSlot}>
                <span className={styles.slot}>{SLOT_LABEL[slot]}</span>
                <MealTiles meals={mealsIn(d.meals, slot)} side {...tiles} />
              </div>
            ))}
        </section>
      ))}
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
