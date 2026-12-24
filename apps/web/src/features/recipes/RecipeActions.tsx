import type { RecipeDetail } from "@boh/contracts";
import { CookingPot } from "lucide-react";
import { useState, type MouseEvent } from "react";
import { Button, ButtonLink } from "../../components/ui/Button.tsx";
import { Icon } from "../../components/ui/Icon.tsx";
import { SignInPanel } from "../account/AccountGate.tsx";
import { useAccess } from "../account/account.ts";
import { PutInCalendar } from "../calendar/PutInCalendar.tsx";
import f from "../forms.module.css";
import { PutInList } from "../lists/PutInList.tsx";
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
 * open a window over the page. Lists and favourites need an account: guests get one sign-in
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
  const canList = recipe.capabilities.canEstimateCost;
  const close = () => setOpen(null);
  const openFrom = (what: "list" | "calendar") => (e: MouseEvent<HTMLButtonElement>) => {
    // Safari doesn't focus a pressed button, and the window gives the focus back to what had it.
    e.currentTarget.focus();
    setOpen(what);
  };

  return (
    <>
      <div className={styles.openers}>
        <Button variant="secondary" aria-haspopup="dialog" disabled={!canList} onClick={openFrom("list")}>
          In lista
        </Button>
        {isOld ? null : (
          <Button variant="secondary" aria-haspopup="dialog" onClick={openFrom("calendar")}>
            In calendario
          </Button>
        )}
      </div>
      {canList ? (
        <PutInList open={open === "list"} onClose={close} recipe={recipe} target={target} choices={choices} />
      ) : (
        <p className={f.hint}>Servono ingredienti strutturati per fare una lista.</p>
      )}
      {!isOld && open === "calendar" ? <PutInCalendar recipe={recipe} target={target} onClose={close} /> : null}
    </>
  );
}
