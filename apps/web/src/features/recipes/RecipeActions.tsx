import type { RecipeDetail } from "@boh/contracts";
import { ChevronDown, CookingPot } from "lucide-react";
import { useId, useRef, useState } from "react";
import { Button, ButtonLink } from "../../components/ui/Button.tsx";
import { Icon } from "../../components/ui/Icon.tsx";
import { SignInPanel } from "../account/AccountGate.tsx";
import { useAccess } from "../account/account.ts";
import { PutInCalendarDone, PutInCalendarPanel, type PutInCalendarResult } from "../calendar/PutInCalendar.tsx";
import f from "../forms.module.css";
import { PutInListPanel } from "../lists/PutInList.tsx";
import type { IngredientChoices } from "./IngredientList.tsx";
import styles from "./detail.module.css";

interface Props {
  recipe: RecipeDetail;
  target: string;
  choices: IngredientChoices;
  cookHref: string;
  /** An old version can't go in the calendar, which always cooks the current one. */
  isOld: boolean;
}

/**
 * What to do with a recipe: cook it, then «In lista» and «In calendario», two equal buttons that
 * open here below, one at a time. Lists and favourites need an account: guests get one sign-in
 * prompt for both, in the same place. Give it the recipe's id as `key`.
 */
export function RecipeActions({ cookHref, ...props }: Props) {
  const access = useAccess();
  const { recipe } = props;
  return (
    <section aria-label="Azioni" className={styles.mainActions}>
      <ButtonLink to={cookHref} variant="accent" size="large">
        <Icon as={CookingPot} size={22} />
        {recipe.steps !== null && recipe.steps.length > 0 ? "Cucina passo passo" : "Cucina"}
      </ButtonLink>
      {access === "visitor" ? (
        <SignInPanel title="Lista della spesa e preferiti" compact>
          Con un account fai la lista della spesa di questa ricetta, con quello che manca in dispensa, e la salvi tra i preferiti.
        </SignInPanel>
      ) : access === "account" ? (
        <AccountActions {...props} />
      ) : null}
    </section>
  );
}

function AccountActions({ recipe, target, choices, isOld }: Omit<Props, "cookHref">) {
  const [open, setOpen] = useState<"list" | "calendar" | null>(null);
  const [done, setDone] = useState<PutInCalendarResult | null>(null);
  const listId = useId();
  const calendarId = useId();
  const calendarButton = useRef<HTMLButtonElement>(null);
  const canList = recipe.capabilities.canEstimateCost;
  const toggle = (what: "list" | "calendar") => {
    setDone(null);
    setOpen((now) => (now === what ? null : what));
  };
  // The panel goes away with the button that was pressed in it: the focus goes back to its opener.
  const closeCalendar = (result: PutInCalendarResult | null) => {
    setOpen(null);
    setDone(result);
    calendarButton.current?.focus();
  };

  return (
    <>
      <div className={styles.openers}>
        <Button variant="secondary" aria-expanded={open === "list"} aria-controls={listId} disabled={!canList} onClick={() => toggle("list")}>
          In lista
          <Icon as={ChevronDown} size={18} className="disclosure-chevron" />
        </Button>
        {isOld ? null : (
          <Button ref={calendarButton} variant="secondary" aria-expanded={open === "calendar"} aria-controls={calendarId} onClick={() => toggle("calendar")}>
            In calendario
            <Icon as={ChevronDown} size={18} className="disclosure-chevron" />
          </Button>
        )}
      </div>
      {canList ? (
        <PutInListPanel id={listId} open={open === "list"} recipe={recipe} target={target} choices={choices} />
      ) : (
        <p className={f.hint}>Servono ingredienti strutturati per fare una lista.</p>
      )}
      {!isOld && open === "calendar" ? <PutInCalendarPanel id={calendarId} recipe={recipe} target={target} onDone={closeCalendar} onClose={() => closeCalendar(null)} /> : null}
      {!isOld && done ? <PutInCalendarDone result={done} /> : null}
    </>
  );
}
