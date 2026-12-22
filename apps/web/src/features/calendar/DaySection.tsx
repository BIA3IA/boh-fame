import type { CalendarDays, Meal, MealSlot } from "@boh/contracts";
import { CALENDAR_LIMITS } from "@boh/contracts";
import { Vote } from "lucide-react";
import type { ComponentProps } from "react";
import { Button } from "../../components/ui/Button.tsx";
import { Icon } from "../../components/ui/Icon.tsx";
import { RecipeArt } from "../../components/ui/RecipeArt.tsx";
import { mealsIn, SLOT_LABEL, visibleSlots } from "./data.ts";
import { MealPanel } from "./MealPanel.tsx";
import styles from "./calendar.module.css";
import own from "./options.module.css";

/** Where focus goes when a meal just put appears. */
export const mealCardId = (id: string) => `pasto-${id}`;

/** A day uses the same meal editor as the week, expanded in the document. Comments arrive in step D. */
export function DaySection({ data, pinned, allSlots, onMore, onAdd, panelProps, swapping, onSwapTarget }: {
  data: CalendarDays;
  pinned: MealSlot[];
  allSlots: boolean;
  onMore: () => void;
  onAdd: (date: string, slot: MealSlot, el: HTMLElement) => void;
  panelProps: (meal: Meal) => ComponentProps<typeof MealPanel>;
  swapping: boolean;
  onSwapTarget: (meal: Meal, el: HTMLElement) => void;
}) {
  const day = data.days[0];
  if (!day) return null;
  const slots = visibleSlots([day], pinned, allSlots);
  const writable = day.date >= data.writableFrom && day.date <= data.writableTo;
  return <div className={styles.daySections}>
    {slots.map((slot) => {
      const meals = mealsIn(day.meals, slot);
      return <section key={slot} aria-label={SLOT_LABEL[slot]} className={styles.daySlot}>
        <h3 className={styles.slotLabel}>{SLOT_LABEL[slot]}</h3>
        {meals.map((meal) => <article key={meal.id} id={mealCardId(meal.id)} tabIndex={-1} aria-label={meal.title} className={styles.dayMeal}>
          {meal.kind !== "free" ? <MealImage meal={meal} /> : null}
          <div className={styles.dayMealContent}>
            <h4 className={meal.kind === "undecided" ? `${styles.mealName} ${styles.mealTitleUndecided}` : styles.mealName}>{meal.title}</h4>
            {swapping ? <Button variant="secondary" disabled={meal.readOnly} onClick={(e) => onSwapTarget(meal, e.currentTarget)}>Scambia con {meal.title}</Button> : null}
            <MealPanel {...panelProps(meal)} inline />
          </div>
        </article>)}
        {writable && meals.filter((m) => !m.readOnly).length < CALENDAR_LIMITS.mealsPerSlot && !swapping ?
          <button type="button" className={styles.add} onClick={(e) => onAdd(day.date, slot, e.currentTarget)} aria-label={`Aggiungi ${SLOT_LABEL[slot].toLowerCase()}`}>Aggiungi</button> : null}
      </section>;
    })}
    {slots.length < 5 ? <button type="button" className={styles.linkButton} onClick={onMore}>Altri posti</button> : null}
  </div>;
}

/** A meal to be decided has no photo, even with recipes among its options: the neutral placeholder, with the vote's icon where one votes. */
export function MealImage({ meal }: { meal: Meal }) {
  if (meal.kind === "undecided" && meal.houseId) {
    return (
      <div className={`${styles.dayImage} ${own.dayVote}`} aria-hidden="true">
        <Icon as={Vote} size={56} />
      </div>
    );
  }
  const recipe = meal.recipe?.available ? meal.recipe : null;
  return recipe?.imageUrl ? <img className={styles.dayImage} src={recipe.imageUrl} alt={recipe.imageAlt ?? ""} loading="lazy" referrerPolicy="no-referrer" /> :
    <RecipeArt className={styles.dayImage} categories={recipe?.categories ?? []} seed={meal.id} />;
}
