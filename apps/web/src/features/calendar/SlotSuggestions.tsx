import type { CalendarSuggestionsResponse, MealSlot, RecipeSummary } from "@boh/contracts";
import { useQuery } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Button } from "../../components/ui/Button.tsx";
import { Icon } from "../../components/ui/Icon.tsx";
import { formatMinutes } from "../recipes/format.ts";
import f from "../forms.module.css";
import { ChangeRule } from "./CalendarRules.tsx";
import { suggestionsQuery } from "./data.ts";
import { nothingFor } from "./shopping.ts";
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
  action,
  footer,
}: {
  calendarId: string;
  date: string;
  slot: MealSlot;
  /** Passed when replacing an existing meal («Cambia»), so its table (absences and guests) counts. */
  mealId?: string;
  busy?: boolean;
  pickLabel?: string;
  onPick?: (recipe: RecipeSummary) => void;
  /**
   * What stands in place of the button, where several can be picked without closing («Aggiungi come
   * opzione», then «Aggiunta»). The three on screen then stay until «Altre tre»: the server leaves
   * out the ones just added, and the list would change under the reader's finger.
   */
  action?: (recipe: RecipeSummary) => ReactNode;
  /** Next to «Altre tre», about the recipes on screen. */
  footer?: (recipes: RecipeSummary[], switching: boolean) => ReactNode;
}) {
  const contextKey = `${calendarId}:${date}:${slot}:${mealId ?? ""}`;
  const [drawState, setDrawState] = useState<{ key: string; draw: number; seen: string[] }>({ key: contextKey, draw: 0, seen: [] });
  const draw = drawState.key === contextKey ? drawState.draw : 0;
  const seen = drawState.key === contextKey ? drawState.seen : [];
  const query = useQuery(suggestionsQuery(calendarId, date, slot, draw, mealId, seen));
  const [kept, setKept] = useState<{ key: string; data: CalendarSuggestionsResponse } | null>(null);
  const page = `${contextKey}:${draw}`;
  if (action && query.data?.items.length && !query.isPlaceholderData && !query.isFetching && kept?.key !== page) setKept({ key: page, data: query.data });
  const pinned = action && kept?.key === page ? kept.data : null;
  const data = pinned ?? query.data;
  const switching = query.isPlaceholderData && !pinned;
  // The rule was changed from here: the place is asked again, and the focus waits on the status line
  // for what comes, the proposals or «Cambia la regola» once more.
  const [ruled, setRuled] = useState<{ key: string; updatedAt: number; errors: number } | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const line = useRef<HTMLParagraphElement>(null);
  const changeRule = useRef<HTMLButtonElement>(null);
  const here = ruled?.key === contextKey ? ruled : null;
  const answered = here !== null && (query.dataUpdatedAt !== here.updatedAt || query.errorUpdateCount !== here.errors);
  useEffect(() => {
    if (!answered) return;
    const at = document.activeElement;
    // Not from under whoever went elsewhere meanwhile.
    if (at === document.body || at === line.current) (list.current ?? changeRule.current ?? line.current)?.focus();
  }, [answered, ruled]);

  if (query.isPending && !data) {
    return (
      <p className={f.hint} role="status">
        Cerco tre proposte…
      </p>
    );
  }
  if (query.isError && !data?.items.length) {
    return (
      <div className={styles.suggestionsEmpty}>
        <p ref={line} tabIndex={-1} className={f.error} role="alert">
          Non riusciamo a cercare proposte adesso.
        </p>
        <Button variant="secondary" onClick={() => void query.refetch()}>
          Riprova
        </Button>
      </div>
    );
  }
  if (!data || data.items.length === 0) {
    const why = data?.ruleExcludes
      ? `${nothingFor({ date, slot }, { still: answered })} con queste regole.`
      : slot === "dessert"
        ? "Nessun dolce pronto adatto per questo posto."
        : "Nessuna ricetta pronta rispetta tutti i vincoli per questo posto.";
    return (
      <div className={styles.suggestionsEmpty}>
        <p ref={line} tabIndex={-1} className={f.hint} role="status">
          {here && !answered ? "Cerco tre proposte…" : why}
        </p>
        {data?.ruleExcludes ? (
          <ChangeRule
            calendarId={calendarId}
            date={date}
            slot={slot}
            buttonRef={changeRule}
            onSaved={() => {
              setRuled({ key: contextKey, updatedAt: query.dataUpdatedAt, errors: query.errorUpdateCount });
              line.current?.focus();
            }}
          />
        ) : null}
      </div>
    );
  }

  const more = () => {
    // Only where several are picked without closing (`action`): elsewhere nothing leaves the pool,
    // and the server draws the earlier pages again. A page with one already seen began a new round.
    const page = data.items.map((i) => i.recipe.id);
    const next = !action ? [] : page.some((id) => seen.includes(id)) ? page : [...seen, ...page];
    setDrawState({ key: contextKey, draw: draw + 1, seen: next });
  };

  return (
    <div className={styles.suggestions} aria-busy={switching || undefined}>
      <ul ref={list} tabIndex={-1} className={styles.suggestionList} aria-label="Proposte per questo posto">
        {data.items.map((item) => (
          <li key={item.recipe.id} className={styles.suggestionItem}>
            <div className={styles.suggestionInfo}>
              <span className={styles.suggestionTitle}>{item.recipe.title}</span>
              <span className={styles.suggestionMeta}>
                {item.recipe.times.totalMinutes !== null ? <span className="num">{formatMinutes(item.recipe.times.totalMinutes)}</span> : null}
                {item.reason ? <span>{item.reason.text}</span> : null}
              </span>
            </div>
            {action ? (
              action(item.recipe)
            ) : (
              <Button
                variant="secondary"
                className={styles.smallButton}
                disabled={busy || switching}
                aria-label={`${pickLabel} ${item.recipe.title}`}
                onClick={() => onPick?.(item.recipe)}
              >
                {pickLabel}
              </Button>
            )}
          </li>
        ))}
      </ul>
      {data.hasMore || footer ? (
        <div className={`${styles.formActions} fill-rows`}>
          {data.hasMore ? (
            <Button variant="secondary" disabled={switching || busy} onClick={more}>
              <Icon as={RefreshCw} size={16} />
              {switching ? "Cerco…" : "Altre tre"}
            </Button>
          ) : null}
          {footer?.(data.items.map((i) => i.recipe), switching)}
        </div>
      ) : null}
    </div>
  );
}
