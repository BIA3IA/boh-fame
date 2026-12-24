import type { MealSlot } from "@boh/contracts";
import { MEAL_SLOTS } from "@boh/contracts";
import { ChevronDown, Plus } from "lucide-react";
import { Button } from "../../components/ui/Button.tsx";
import { Icon } from "../../components/ui/Icon.tsx";
import { dayTitle, mealsIn, SLOT_LABEL } from "./data.ts";
import { MealTiles, placesFor, Thumbs } from "./MealTile.tsx";
import { addableFromWeek, DayHeader, dishesLabel, type WeekProps } from "./WeekGrid.tsx";
import styles from "./week.module.css";

/**
 * Phones: the days one under the other (docs/algoritmi/calendario.md §13.2). A place with a meal is a
 * full-width tile under its name; the empty ones don't show, and each day has one «Aggiungi», next to
 * its name, which asks for the place in its form. An empty day is one low row. A place opens and
 * closes by its name, as on desktop and for the whole week: closed, its dishes are small pictures in
 * a row. `slots`: those «Aggiungi» puts a meal in first.
 */
export function WeekList({ data, slots, open, today, onAdd, ...tiles }: Omit<WeekProps, "dayLink" | "onAdd"> & { slots: MealSlot[]; onAdd: (date: string, el: HTMLElement) => void }) {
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
          {MEAL_SLOTS.filter((slot) => mealsIn(d.meals, slot).length > 0).map((slot) => {
            const here = mealsIn(d.meals, slot);
            const isOpen = open.isOpen(slot);
            return (
              <div key={slot} className={styles.listSlot} data-closed={!isOpen || undefined}>
                <div className={styles.listSlotHead}>
                  <button type="button" className={styles.slotToggle} aria-expanded={isOpen} onClick={() => open.toggle(slot, !isOpen)}>
                    <Icon as={ChevronDown} size={16} className={styles.chevron} />
                    <span>{SLOT_LABEL[slot]}</span>
                    {!isOpen ? (
                      <span className={`${styles.slotCount} num`} aria-hidden="true">
                        {dishesLabel(here.length)}
                      </span>
                    ) : null}
                  </button>
                  {!isOpen ? <Thumbs meals={here} {...tiles} /> : null}
                </div>
                {isOpen ? <MealTiles meals={here} side {...tiles} /> : null}
              </div>
            );
          })}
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
