import type { CalendarDays, Meal, MealSlot } from "@boh/contracts";
import { CALENDAR_LIMITS } from "@boh/contracts";
import { Plus, Vote } from "lucide-react";
import { type ComponentProps, useState } from "react";
import { Button } from "../../components/ui/Button.tsx";
import { Icon } from "../../components/ui/Icon.tsx";
import f from "../forms.module.css";
import { mealsIn, SLOT_LABEL, visibleSlots } from "./data.ts";
import { HiddenSlotsToggle } from "./HiddenSlots.tsx";
import { MealPanel } from "./MealPanel.tsx";
import styles from "./calendar.module.css";
import own from "./options.module.css";

/** Where focus goes when a meal just put appears. */
export const mealCardId = (id: string) => `pasto-${id}`;

/**
 * A day as wide as the page, its places one under the other in the order of the day
 * (calendario-giornaliero.md §4.5): the same meal as the week's panel, in a card with its photo.
 */
export function DaySection({
  data,
  pinned,
  allSlots,
  onAllSlots,
  onAdd,
  panelProps,
  swapping,
  onSwapTarget,
}: {
  data: CalendarDays;
  pinned: MealSlot[];
  allSlots: boolean;
  onAllSlots: (all: boolean) => void;
  onAdd: (date: string, slot: MealSlot, el: HTMLElement) => void;
  panelProps: (meal: Meal) => ComponentProps<typeof MealPanel>;
  swapping: boolean;
  onSwapTarget: (meal: Meal, el: HTMLElement) => void;
}) {
  const day = data.days[0];
  if (!day) return null;
  const writable = day.date >= data.writableFrom && day.date <= data.writableTo;
  return (
    <div className={styles.dayGrid}>
      {visibleSlots([day], pinned, allSlots).map((slot) => {
        const meals = mealsIn(day.meals, slot);
        const canAdd = writable && meals.filter((m) => !m.readOnly).length < CALENDAR_LIMITS.mealsPerSlot && !swapping;
        return (
          <section key={slot} aria-label={SLOT_LABEL[slot]} className={styles.daySlot}>
            <h3 className={styles.daySlotName}>{SLOT_LABEL[slot]}</h3>
            {meals.map((meal) => (
              <article key={meal.id} id={mealCardId(meal.id)} tabIndex={-1} aria-label={meal.title} className={styles.dayMeal}>
                <MealPanel
                  {...panelProps(meal)}
                  inline
                  photo={(shown) => <MealImage meal={shown} />}
                  headAction={
                    swapping ? (
                      <Button variant="secondary" disabled={meal.readOnly} onClick={(e) => onSwapTarget(meal, e.currentTarget)}>
                        Scambia con {meal.title}
                      </Button>
                    ) : null
                  }
                />
              </article>
            ))}
            {canAdd ? (
              meals.length > 0 ? (
                <Button variant="secondary" className={`${styles.addAnother} fill-narrow`} onClick={(e) => onAdd(day.date, slot, e.currentTarget)} aria-label={`Aggiungi ${SLOT_LABEL[slot].toLowerCase()}`}>
                  <Icon as={Plus} size={18} />
                  Aggiungi
                </Button>
              ) : (
                <button type="button" className={styles.emptySlot} onClick={(e) => onAdd(day.date, slot, e.currentTarget)} aria-label={`Aggiungi ${SLOT_LABEL[slot].toLowerCase()}`}>
                  <Icon as={Plus} size={18} />
                  Aggiungi
                </button>
              )
            ) : meals.length === 0 ? (
              <p className={f.hint}>Nessun pasto.</p>
            ) : null}
          </section>
        );
      })}
      {writable ? <HiddenSlotsToggle slots={visibleSlots([day], pinned, false)} open={allSlots} onToggle={onAllSlots} /> : null}
    </div>
  );
}

/**
 * Only a real photo: without one, or when its site no longer has it, the meal is its text. In a card
 * of the day a meal the house votes on has the vote's icon there; the week's panel (`panel`) shows the dishes instead.
 */
export function MealImage({ meal, panel = false }: { meal: Meal; panel?: boolean }) {
  const [failed, setFailed] = useState<string | null>(null);
  if (!panel && meal.kind === "undecided" && meal.houseId) {
    return (
      <div className={`${styles.dayPhoto} ${own.dayVote}`} aria-hidden="true">
        <Icon as={Vote} size={40} />
      </div>
    );
  }
  const recipe = meal.recipe?.available ? meal.recipe : null;
  const url = recipe?.imageUrl;
  if (!url || failed === url) return null;
  return (
    <div className={panel ? styles.panelPhoto : styles.dayPhoto}>
      <img src={url} alt={recipe.imageAlt ?? ""} loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(url)} />
    </div>
  );
}
