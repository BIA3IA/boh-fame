import type { MealSlot, RecipeSummary } from "@boh/contracts";
import { useQuery } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { useState } from "react";
import { Button } from "../../components/ui/Button.tsx";
import { Icon } from "../../components/ui/Icon.tsx";
import { formatMinutes } from "../recipes/format.ts";
import f from "../forms.module.css";
import { suggestionsQuery } from "./data.ts";
import styles from "./calendar.module.css";

/**
 * «Proposte per questo posto» (docs/algoritmi/calendario.md §4.1, §4.2): three recipes from the
 * engine for one day, place and table, with their reason, a button to pick one and «Altre tre».
 * The label never uses «Non lo so,» (design.md: a new place for the owner's phrases is decided
 * with her).
 */
export function SlotSuggestions({
  calendarId,
  date,
  slot,
  mealId,
  busy = false,
  pickLabel = "Scegli",
  onPick,
}: {
  calendarId: string;
  date: string;
  slot: MealSlot;
  /** Passed when replacing an existing meal («Cambia»), so its table (absences and guests) counts. */
  mealId?: string;
  busy?: boolean;
  pickLabel?: string;
  onPick: (recipe: RecipeSummary) => void;
}) {
  const contextKey = `${calendarId}:${date}:${slot}:${mealId ?? ""}`;
  const [drawState, setDrawState] = useState<{ key: string; draw: number }>({ key: contextKey, draw: 0 });
  const draw = drawState.key === contextKey ? drawState.draw : 0;
  const query = useQuery(suggestionsQuery(calendarId, date, slot, draw, mealId));
  const data = query.data;
  const switching = query.isPlaceholderData;

  if (query.isPending && !data) {
    return (
      <p className={f.hint} role="status">
        Cerco tre proposte…
      </p>
    );
  }
  if (query.isError && !data) {
    return (
      <div className={styles.suggestionsEmpty}>
        <p className={f.error} role="alert">
          Non riusciamo a cercare proposte adesso.
        </p>
        <Button variant="secondary" onClick={() => void query.refetch()}>
          Riprova
        </Button>
      </div>
    );
  }
  if (!data || data.items.length === 0) {
    return (
      <p className={f.hint}>
        {slot === "dessert"
          ? "Nessun dolce pronto adatto per questo posto."
          : "Nessuna ricetta pronta rispetta tutti i vincoli per questo posto."}
      </p>
    );
  }

  return (
    <div className={styles.suggestions} aria-busy={switching || undefined}>
      <ul className={styles.suggestionList} aria-label="Proposte per questo posto">
        {data.items.map((item) => (
          <li key={item.recipe.id} className={styles.suggestionItem}>
            <div className={styles.suggestionInfo}>
              <span className={styles.suggestionTitle}>{item.recipe.title}</span>
              <span className={styles.suggestionMeta}>
                {item.recipe.times.totalMinutes !== null ? <span className="num">{formatMinutes(item.recipe.times.totalMinutes)}</span> : null}
                {item.reason ? <span>{item.reason.text}</span> : null}
              </span>
            </div>
            <Button
              variant="secondary"
              className={styles.smallButton}
              disabled={busy || switching}
              aria-label={`${pickLabel} ${item.recipe.title}`}
              onClick={() => onPick(item.recipe)}
            >
              {pickLabel}
            </Button>
          </li>
        ))}
      </ul>
      {data.hasMore ? (
        <div className={styles.formActions}>
          <Button variant="secondary" disabled={switching || busy} onClick={() => setDrawState({ key: contextKey, draw: draw + 1 })}>
            <Icon as={RefreshCw} size={16} />
            {switching ? "Cerco…" : "Altre tre"}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
