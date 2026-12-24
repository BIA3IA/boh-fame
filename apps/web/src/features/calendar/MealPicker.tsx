import type { Meal } from "@boh/contracts";
import { Pieces } from "../../components/ui/Pieces.tsx";
import { dayTitle, portionsLabel, SLOT_LABEL } from "./data.ts";
import { DishPhoto } from "./MealTile.tsx";
import { listNames, type Offered } from "./shopping.ts";
import styles from "./shopping.module.css";
import week from "./week.module.css";

/**
 * «Scegli i pasti» (docs/algoritmi/calendario.md §13.5): the meals of the chosen days, each day named
 * once with a box that takes it whole. What a meal has in common with the others (the list they are
 * in) is said above, once; `nameLists` only when they are in different ones.
 */
export function MealPicker({
  days,
  meals,
  picked,
  nameLists,
  onPick,
}: {
  days: ReadonlyArray<{ date: string; meals: Offered[] }>;
  /** The calendar's own, by id, for the photo and the portions: missing while they load. */
  meals: ReadonlyMap<string, Meal>;
  picked: ReadonlySet<string>;
  nameLists: boolean;
  onPick: (ids: string[], on: boolean) => void;
}) {
  return (
    <div className={styles.picker}>
      {days.map(({ date, meals: offered }) => {
        const ids = offered.map((o) => o.meal.id);
        const on = ids.filter((id) => picked.has(id)).length;
        return (
          <section key={date} aria-label={dayTitle(date)}>
            <h3 className={styles.pickerDay}>
              <label className={styles.pickerRow}>
                <input
                  type="checkbox"
                  aria-label={`Tutti i pasti di ${dayTitle(date).toLowerCase()}`}
                  checked={on === ids.length}
                  ref={(el) => {
                    if (el) el.indeterminate = on > 0 && on < ids.length;
                  }}
                  onChange={() => onPick(ids, on < ids.length)}
                />
                {dayTitle(date)}
              </label>
            </h3>
            <ul>
              {offered.map(({ meal: m, lists, unsure }) => {
                const full = meals.get(m.id);
                const people = full?.cookFor ?? full?.servings;
                const mark = `${unsure ? "forse già" : "già"} in ${nameLists ? listNames(lists) : "lista"}`;
                return (
                  <li key={m.id}>
                    <label className={styles.pickerRow}>
                      <input type="checkbox" checked={picked.has(m.id)} onChange={(e) => onPick([m.id], e.target.checked)} />
                      <DishPhoto meal={full ?? { id: m.id, recipe: null }} className={week.thumbPhoto!} small />
                      <span className={styles.pickerText}>
                        <span>{m.title}</span>{" "}
                        <Pieces className={styles.meta!} parts={[SLOT_LABEL[m.slot], ...(people ? [portionsLabel(people)] : []), ...(lists.length > 0 ? [mark] : [])]} />
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
