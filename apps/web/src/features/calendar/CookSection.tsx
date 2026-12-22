import type { CalendarSummary, CookingRecordResult, Meal } from "@boh/contracts";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useNavigate } from "react-router";
import { Button } from "../../components/ui/Button.tsx";
import { Select } from "../../components/ui/Select.tsx";
import { ErrorState, Loading } from "../../components/ui/Status.tsx";
import { api } from "../../lib/api.ts";
import { recipeQuery } from "../../lib/queries.ts";
import { CookedForm } from "../cook/CookedPanel.tsx";
import { inputFor } from "../cook/input.ts";
import f from "../forms.module.css";
import { useCalendarPantries } from "./CalendarPantry.tsx";
import { noticeOf, type PanelNotice } from "./notice.ts";
import styles from "./calendar.module.css";

/** Not the id of a pantry: ids are UUIDs. */
const NOWHERE = "";

/** What the page says after «Ho cucinato»: whose confirmation counted, and what left the pantry. */
export function cookedText(res: CookingRecordResult): string {
  const already = res.alreadyCooked;
  if (already?.byMe) return "L'avevi già segnato: la dispensa è già aggiornata.";
  if (already) return `${already.name ?? "Qualcun altro"} l'ha già segnato: la dispensa è già aggiornata. L'abbiamo aggiunto al tuo storico.`;
  const c = res.record.consumption;
  if (!c || c.adjustments.length === 0) return "Cucinato. È nel tuo storico; la dispensa non è cambiata.";
  const n = c.adjustments.length;
  const less = c.notSubtracted.length > 0 ? " Di qualcuno ce n'era meno: abbiamo tolto quello che c'era." : "";
  return `Cucinato. Dalla dispensa «${c.pantryName ?? ""}» abbiamo tolto ${n === 1 ? "1 ingrediente" : `${n} ingredienti`}.${less}`;
}

/**
 * «Ho cucinato» on a meal (docs/algoritmi/calendario.md §9): the form of the end of cook mode with the
 * calendar's pantry; once cooked, «Segna come non cucinato», and one's own history for who did not
 * press first.
 */
export function CookSection({
  meal,
  calendar,
  onNotice,
  onChanged,
  onDone,
}: {
  meal: Meal;
  calendar: CalendarSummary;
  onNotice: (n: PanelNotice | null) => void;
  onChanged: () => Promise<unknown>;
  /** Said and saved: the row closes. */
  onDone: () => void;
}) {
  const navigate = useNavigate();
  const change = useMutation({
    mutationFn: (what: "uncook" | "unskip") =>
      what === "uncook" ? api(`/meals/${meal.id}/cooked?expectedVersion=${meal.version}`, { method: "DELETE" }) : api(`/meals/${meal.id}/skip`, { method: "DELETE" }),
    onSuccess: async (_res, what) => {
      await onChanged();
      onNotice(
        what === "unskip"
          ? { tone: "success", text: "Tolto: il pasto è di nuovo da cucinare." }
          : {
              tone: "success",
              text: "Il pasto non è più segnato come cucinato. Se la dispensa non torna, sistemala a mano.",
              action: { label: "Vai alla Dispensa", run: () => void navigate("/dispense") },
            },
      );
      if (what === "uncook") onDone();
    },
    onError: (err) => {
      onNotice(noticeOf(err));
      void onChanged();
    },
  });
  const saved = async (res: CookingRecordResult) => {
    await onChanged();
    const pantryId = res.record.consumption?.pantryId;
    onNotice({ tone: "success", text: cookedText(res), ...(pantryId ? { action: { label: "Vedi la dispensa", run: () => void navigate(`/dispense/${pantryId}`) } } : {}) });
    onDone();
  };
  const { cooked } = meal;
  const recipeId = meal.recipe?.available ? meal.recipe.id : null;
  return (
    <div className={styles.cookSection}>
      {meal.skipped ? (
        <div className={styles.cookState}>
          <p>L'hai segnato come saltato.</p>
          <Button variant="secondary" className="fill-narrow" onClick={() => change.mutate("unskip")} disabled={change.isPending}>
            Non era saltato
          </Button>
        </div>
      ) : null}
      {recipeId && !cooked?.inMyHistory ? (
        <>
          {cooked ? <p>Vuoi tenerlo anche nel tuo storico? La dispensa non cambia di nuovo.</p> : null}
          <CookForm meal={meal} recipeId={recipeId} calendar={calendar} onSaved={saved} />
        </>
      ) : null}
      {cooked ? (
        <div className={styles.cookState}>
          <p className={f.hint}>Se è stato uno sbaglio, toglilo: la dispensa non torna com'era da sola, e lo storico resta.</p>
          <Button variant="secondary" className="fill-narrow" onClick={() => change.mutate("uncook")} disabled={change.isPending}>
            Segna come non cucinato
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function CookForm({ meal, recipeId, calendar, onSaved }: { meal: Meal; recipeId: string; calendar: CalendarSummary; onSaved: (res: CookingRecordResult) => unknown }) {
  const recipe = useQuery(recipeQuery(recipeId));
  const pantries = useCalendarPantries(calendar);
  // Until one chooses, it is the calendar's, also when that changes under the open form.
  const [picked, setPicked] = useState<string | null>(null);
  if (recipe.isPending || !pantries.ready) return <Loading />;
  if (recipe.isError) return <ErrorState error={recipe.error} onRetry={() => void recipe.refetch()} />;
  const r = recipe.data;
  const servings = r.yield.kind === "servings" ? meal.servings : null;
  const has = (id: string | null | undefined) => (id && pantries.options.some((o) => o.value === id) ? id : NOWHERE);
  const pantryId = picked === null ? has(calendar.pantry?.id) : has(picked);
  return (
    <CookedForm
      recipeVersionId={r.shownVersion.id}
      input={inputFor(r, servings === null ? (r.yield.value ?? "1") : String(servings))}
      servings={servings}
      scope={`cook:meal:${meal.id}`}
      mealId={meal.id}
      pantryId={meal.cooked || pantryId === NOWHERE ? null : pantryId}
      pantryField={
        meal.cooked ? null : pantries.options.length > 0 ? (
          <Select
            label={pantries.label}
            value={pantryId}
            onChange={setPicked}
            options={[...pantries.options, { value: NOWHERE, label: "Non scalare niente" }]}
            className={styles.pantrySelect}
          />
        ) : (
          <p className={f.hint}>Nessuna dispensa da cui scalare: lo storico si salva lo stesso.</p>
        )
      }
      saveLabel={meal.cooked ? "Aggiungi al tuo storico" : "Segna come cucinato"}
      inRow
      onSaved={onSaved}
    />
  );
}
