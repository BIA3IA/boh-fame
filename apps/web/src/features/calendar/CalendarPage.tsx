import type { CalendarDays, CalendarSummary, Meal, MealSlot } from "@boh/contracts";
import { CALENDAR_LIMITS, OPTIONAL_SLOTS } from "@boh/contracts";
import { addDays, isIsoDate, mondayOf, zonedDate } from "@boh/domain";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, MessageSquareText, Plus } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { Button } from "../../components/ui/Button.tsx";
import { Icon } from "../../components/ui/Icon.tsx";
import { PageHeader } from "../../components/ui/Page.tsx";
import { Empty, ErrorState, Loading } from "../../components/ui/Status.tsx";
import { api, ApiError } from "../../lib/api.ts";
import { AccountOnly, GATES } from "../account/AccountGate.tsx";
import { calendarKeys, calendarsQuery, daysQuery, dayShort, dayTitle, mealsIn, peopleLabel, SLOT_LABEL, useWideScreen, visibleSlots, weekLabel } from "./data.ts";
import { AddPanel, MealPanel, noticeOf, type PanelNotice } from "./MealPanel.tsx";
import styles from "./calendar.module.css";

/**
 * «Boh, calendario» (docs/algoritmi/calendario.md §13), step 1: the personal calendar.
 * One week at a time. Phones get the days one under the other; wide screens a grid of
 * seven columns with a row per place. A meal opens a panel (a sheet on phones, a column
 * on the right on desktop) with its people, note and the moves.
 */

type Selection = { kind: "meal"; id: string } | { kind: "add"; date: string; slot: MealSlot } | null;
type Undo = { meal: Meal } | null;

const todayInRome = () => zonedDate(new Date());

function useWeek(): [string, (monday: string) => void] {
  const [params, setParams] = useSearchParams();
  const raw = params.get("settimana") ?? "";
  const monday = isIsoDate(raw) ? mondayOf(raw) : mondayOf(todayInRome());
  const set = useCallback(
    (next: string) =>
      setParams(
        (p) => {
          const out = new URLSearchParams(p);
          if (next === mondayOf(todayInRome())) out.delete("settimana");
          else out.set("settimana", next);
          return out;
        },
        { replace: false },
      ),
    [setParams],
  );
  return [monday, set];
}

function CalendarContent() {
  const calendars = useQuery(calendarsQuery);
  const calendar = calendars.data?.items.find((c) => c.owner.kind === "me") ?? null;
  return (
    <>
      <PageHeader title="Boh, calendario" lead="Cosa mangiate nei prossimi giorni: una ricetta o una voce libera in ogni pasto, fino a tre." />
      {calendars.isPending ? (
        <Loading />
      ) : calendars.isError ? (
        <ErrorState error={calendars.error} onRetry={() => void calendars.refetch()} />
      ) : calendar ? (
        <Week calendar={calendar} />
      ) : (
        <ErrorState error={new ApiError(404, "NOT_FOUND", "Non troviamo il tuo calendario. Ricarica la pagina.")} />
      )}
    </>
  );
}

function Week({ calendar }: { calendar: CalendarSummary }) {
  const [monday, setMonday] = useWeek();
  const sunday = addDays(monday, 6);
  const days = useQuery(daysQuery(calendar.id, monday, sunday));
  const wide = useWideScreen();
  const qc = useQueryClient();
  const [selection, setSelection] = useState<Selection>(null);
  const [swapFrom, setSwapFrom] = useState<Meal | null>(null);
  const [notice, setNotice] = useState<PanelNotice | null>(null);
  // «Altri posti» on desktop opens the rows for the week on screen only.
  const [allSlotsWeek, setAllSlotsWeek] = useState<string | null>(null);
  const allSlots = allSlotsWeek === monday;
  const [openDays, setOpenDays] = useState<ReadonlySet<string>>(new Set());
  const [undo, setUndo] = useState<Undo>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const undoButton = useRef<HTMLButtonElement>(null);
  const swapButton = useRef<HTMLButtonElement>(null);
  const weekTitle = useRef<HTMLHeadingElement>(null);
  const [focusTarget, setFocusTarget] = useState<"undo" | "swap" | "week" | null>(null);

  const refresh = useCallback(() => qc.invalidateQueries({ queryKey: calendarKeys.daysOf(calendar.id) }), [qc, calendar.id]);

  const data = days.data;
  const today = data?.today ?? todayInRome();
  const meals = data ? data.days.flatMap((d) => d.meals) : [];
  const selectedMeal = selection?.kind === "meal" ? (meals.find((m) => m.id === selection.id) ?? null) : null;
  // While the next week loads the previous one stays on screen, but nothing in it can be pressed.
  const stale = days.isPlaceholderData;

  // The open meal left the week on screen (moved to another week, deleted elsewhere): the panel
  // closes, its notice shows on the page and focus goes to the week, not to the void.
  const orphan = selection?.kind === "meal" && !!data && !stale && !selectedMeal;
  useEffect(() => {
    if (!orphan) return;
    setSelection(null);
    setFocusTarget("week");
  }, [orphan]);

  // Focus moves after the element it goes to is on screen.
  useEffect(() => {
    if (!focusTarget) return;
    const el = focusTarget === "undo" ? undoButton.current : focusTarget === "swap" ? swapButton.current : weekTitle.current;
    el?.focus();
    setFocusTarget(null);
  }, [focusTarget]);

  const close = useCallback(() => {
    setSelection(null);
    returnFocus.current?.focus();
  }, []);

  const open = (next: Selection, from: HTMLElement | null) => {
    returnFocus.current = from;
    setNotice(null);
    setSelection(next);
  };

  const swap = useMutation({
    mutationFn: ({ first, second }: { first: Meal; second: Meal }) =>
      api("/meals/swap", { method: "POST", body: { first: { id: first.id, expectedVersion: first.version }, second: { id: second.id, expectedVersion: second.version } } }),
    onSettled: () => void refresh(),
    onSuccess: () => setNotice({ tone: "success", text: "Fatto: i due pasti si sono scambiati di posto." }),
    onError: (err) => setNotice(noticeOf(err)),
  });

  const restore = useMutation({
    mutationFn: (meal: Meal) => api<Meal>(`/meals/${meal.id}/restore`, { method: "POST" }),
    onSettled: () => void refresh(),
    onSuccess: () => setUndo(null),
    onError: (err) => {
      setUndo(null);
      setNotice(noticeOf(err));
    },
  });

  // «Annulla» lasts 10 seconds on the page; the server keeps the meal 10 minutes for a slow network.
  useEffect(() => {
    if (!undo) return;
    const t = setTimeout(() => setUndo(null), CALENDAR_LIMITS.undoSeconds * 1000);
    return () => clearTimeout(t);
  }, [undo]);

  const onMealPress = (meal: Meal, el: HTMLElement) => {
    if (swapFrom) {
      if (meal.id !== swapFrom.id) swap.mutate({ first: swapFrom, second: meal });
      setSwapFrom(null);
      return;
    }
    open({ kind: "meal", id: meal.id }, el);
  };

  const goTo = (next: string) => {
    setSelection(null);
    setMonday(next);
  };
  const prevWeek = () => goTo(addDays(monday, -7));
  const nextWeek = () => goTo(addDays(monday, 7));
  const thisWeek = mondayOf(today);

  const slots = data ? visibleSlots(data.days, calendar.settings.pinnedSlots, allSlots) : [];
  const hiddenSlots = OPTIONAL_SLOTS.filter((s) => !slots.includes(s));
  const panelOpen = selectedMeal !== null || selection?.kind === "add";

  return (
    <div className={panelOpen && wide ? `${styles.layout} ${styles.layoutWithPanel}` : styles.layout}>
      <div className={styles.main}>
        <div className={styles.weekBar}>
          <Button variant="secondary" className={styles.weekButton} onClick={prevWeek} aria-label="Settimana prima">
            <Icon as={ChevronLeft} size={18} />
            <span className={styles.weekButtonText} aria-hidden="true">
              Settimana prima
            </span>
          </Button>
          <h2 ref={weekTitle} tabIndex={-1} className={styles.weekTitle} aria-live="polite">
            {weekLabel(monday)}
          </h2>
          <Button variant="secondary" className={styles.weekButton} onClick={nextWeek} aria-label="Settimana dopo">
            <span className={styles.weekButtonText} aria-hidden="true">
              Settimana dopo
            </span>
            <Icon as={ChevronRight} size={18} />
          </Button>
        </div>
        {monday !== thisWeek ? (
          <p className={styles.backToToday}>
            <button type="button" className={styles.linkButton} onClick={() => goTo(thisWeek)}>
              Torna a questa settimana
            </button>
          </p>
        ) : null}

        {!wide && data ? (
          <nav className={styles.strip} aria-label="Giorni della settimana">
            {data.days.map((d) => {
              const { weekday, day } = dayShort(d.date);
              return (
                <a key={d.date} href={`#giorno-${d.date}`} className={styles.stripDay} data-today={d.date === today || undefined} aria-current={d.date === today ? "date" : undefined}>
                  <span className={styles.stripWeekday}>{weekday}</span>
                  <span className={`${styles.stripNumber} num`}>{day}</span>
                </a>
              );
            })}
          </nav>
        ) : null}

        {swapFrom ? (
          <div className={styles.banner} role="status">
            <span>Scegli il pasto da scambiare con «{swapFrom.title}».</span>
            <Button ref={swapButton} variant="secondary" onClick={() => setSwapFrom(null)}>
              Lascia stare
            </Button>
          </div>
        ) : null}
        {undo ? (
          <div className={styles.banner} role="status">
            <span>Hai eliminato «{undo.meal.title}».</span>
            <Button ref={undoButton} variant="secondary" onClick={() => restore.mutate(undo.meal)} disabled={restore.isPending}>
              Annulla
            </Button>
          </div>
        ) : null}
        {notice && !panelOpen ? (
          <p className={notice.tone === "error" ? styles.noticeError : styles.notice} role={notice.tone === "error" ? "alert" : "status"}>
            {notice.text}
          </p>
        ) : null}

        {days.isPending ? (
          <Loading />
        ) : days.isError ? (
          <ErrorState error={days.error} onRetry={() => void days.refetch()} />
        ) : data ? (
          <div className={stale ? styles.stale : undefined} inert={stale} aria-busy={stale || undefined}>
            {meals.length === 0 ? (
              <Empty title="Nessun pasto in questa settimana" art="history">
                <p>Tocca «Aggiungi» in un giorno: una ricetta con le sue persone, o una voce libera come «pizza fuori».</p>
              </Empty>
            ) : null}
            {wide ? (
              <WeekGrid
                data={data}
                slots={slots}
                today={today}
                selectedId={selectedMeal?.id ?? null}
                swapping={swapFrom !== null}
                onMeal={onMealPress}
                onAdd={(date, slot, el) => open({ kind: "add", date, slot }, el)}
              />
            ) : (
              <WeekList
                data={data}
                slots={slots}
                openDays={openDays}
                today={today}
                swapping={swapFrom !== null}
                onOpenDay={(date) => setOpenDays((prev) => new Set(prev).add(date))}
                onMeal={onMealPress}
                onAdd={(date, slot, el) => open({ kind: "add", date, slot }, el)}
              />
            )}
            {wide && hiddenSlots.length > 0 ? (
              <p className={styles.moreSlots}>
                <button type="button" className={styles.linkButton} onClick={() => setAllSlotsWeek(monday)}>
                  <Icon as={Plus} size={16} /> Altri posti: {hiddenSlots.map((s) => SLOT_LABEL[s].toLowerCase()).join(", ")}
                </button>
              </p>
            ) : null}
          </div>
        ) : null}
      </div>

      {selection?.kind === "meal" && selectedMeal && data ? (
        <MealPanel
          key={selectedMeal.id}
          meal={selectedMeal}
          slotSize={meals.filter((m) => m.date === selectedMeal.date && m.slot === selectedMeal.slot).length}
          window={{ from: data.writableFrom, to: data.writableTo }}
          wide={wide}
          notice={notice}
          onNotice={setNotice}
          onClose={close}
          onChanged={() => void refresh()}
          onDeleted={(meal) => {
            setUndo({ meal });
            setSelection(null);
            setFocusTarget("undo");
            void refresh();
          }}
          onSwap={(meal) => {
            setSwapFrom(meal);
            setSelection(null);
            setFocusTarget("swap");
          }}
        />
      ) : null}
      {selection?.kind === "add" && data ? (
        <AddPanel
          key={`${selection.date}-${selection.slot}`}
          calendarId={calendar.id}
          date={selection.date}
          slot={selection.slot}
          wide={wide}
          onClose={close}
          onAdded={() => {
            void refresh();
            setSelection(null);
            returnFocus.current?.focus();
          }}
        />
      ) : null}
    </div>
  );
}

type WeekProps = {
  data: CalendarDays;
  slots: MealSlot[];
  today: string;
  swapping: boolean;
  onMeal: (meal: Meal, el: HTMLElement) => void;
  onAdd: (date: string, slot: MealSlot, el: HTMLElement) => void;
};

/** Phones: each day a title with the rows of its places (§13.2). */
function WeekList({ data, slots, openDays, today, swapping, onOpenDay, onMeal, onAdd }: WeekProps & { openDays: ReadonlySet<string>; onOpenDay: (date: string) => void }) {
  return (
    <div className={styles.days}>
      {data.days.map((d) => {
        const daySlots = openDays.has(d.date) ? visibleSlots([d], [], true) : slots;
        const hidden = OPTIONAL_SLOTS.filter((s) => !daySlots.includes(s));
        const writable = d.date >= data.writableFrom && d.date <= data.writableTo;
        return (
          <section key={d.date} id={`giorno-${d.date}`} className={styles.day} aria-labelledby={`titolo-${d.date}`}>
            <h3 id={`titolo-${d.date}`} className={styles.dayTitle} data-today={d.date === today || undefined}>
              {dayTitle(d.date)}
              {d.date === today ? <span className={styles.todayMark}>oggi</span> : null}
            </h3>
            <ul className={styles.slotRows}>
              {daySlots.map((slot) => (
                <li key={slot} className={styles.slotRow}>
                  <span className={styles.slotLabel}>{SLOT_LABEL[slot]}</span>
                  <SlotMeals meals={mealsIn(d.meals, slot)} swapping={swapping} onMeal={onMeal} />
                  {writable && mealsIn(d.meals, slot).length < CALENDAR_LIMITS.mealsPerSlot && !swapping ? (
                    <AddButton date={d.date} slot={slot} onAdd={onAdd} />
                  ) : null}
                </li>
              ))}
            </ul>
            {hidden.length > 0 && writable ? (
              <button type="button" className={styles.linkButton} onClick={() => onOpenDay(d.date)}>
                <Icon as={Plus} size={16} /> Altri posti
              </button>
            ) : null}
          </section>
        );
      })}
    </div>
  );
}

/** Desktop: seven columns, a row per place (§13.3). */
function WeekGrid({ data, slots, today, selectedId, swapping, onMeal, onAdd }: WeekProps & { selectedId: string | null }) {
  return (
    <div className={styles.grid} role="table" aria-label="Pasti della settimana">
      <div className={styles.gridRow} role="row">
        <span className={styles.gridCorner} role="columnheader">
          <span className="visually-hidden">Posto</span>
        </span>
        {data.days.map((d) => {
          const { weekday, day } = dayShort(d.date);
          return (
            <span key={d.date} role="columnheader" className={styles.gridDay} data-today={d.date === today || undefined} aria-label={dayTitle(d.date)}>
              <span className={styles.stripWeekday}>{weekday}</span> <span className="num">{day}</span>
            </span>
          );
        })}
      </div>
      {slots.map((slot) => (
        <div key={slot} className={styles.gridRow} role="row">
          <span role="rowheader" className={styles.gridSlot}>
            {SLOT_LABEL[slot]}
          </span>
          {data.days.map((d) => {
            const here = mealsIn(d.meals, slot);
            const writable = d.date >= data.writableFrom && d.date <= data.writableTo;
            return (
              <div key={d.date} role="cell" className={styles.gridCell} data-today={d.date === today || undefined}>
                <SlotMeals meals={here} swapping={swapping} selectedId={selectedId} onMeal={onMeal} compact />
                {writable && here.length < CALENDAR_LIMITS.mealsPerSlot && !swapping ? <AddButton date={d.date} slot={slot} onAdd={onAdd} compact /> : null}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

function SlotMeals({ meals, swapping, selectedId = null, onMeal, compact = false }: { meals: Meal[]; swapping: boolean; selectedId?: string | null; onMeal: (meal: Meal, el: HTMLElement) => void; compact?: boolean }) {
  if (meals.length === 0) return null;
  return (
    <ul className={styles.meals}>
      {meals.map((m) => (
        <li key={m.id}>
          <button
            type="button"
            className={compact ? `${styles.meal} ${styles.mealCompact}` : styles.meal}
            aria-pressed={compact ? selectedId === m.id : undefined}
            data-swapping={swapping || undefined}
            aria-label={mealLabel(m)}
            onClick={(e) => onMeal(m, e.currentTarget)}
          >
            <span className={styles.mealTitle}>{m.title}</span>
            <span className={styles.mealMeta}>
              {m.kind === "recipe" && m.servings !== null ? <span className="num">{peopleLabel(m.servings)}</span> : null}
              {m.kind === "free" ? <span>Non nella spesa</span> : null}
              {m.recipe && !m.recipe.available ? <span className={styles.warn}>ricetta non più disponibile</span> : null}
              {m.note ? (
                <span className={styles.noteMark} title={m.note}>
                  <Icon as={MessageSquareText} size={14} />
                </span>
              ) : null}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/** What a screen reader says for a meal row: the same facts as the row, with commas. */
function mealLabel(m: Meal): string {
  const parts = [m.title];
  if (m.kind === "recipe" && m.servings !== null) parts.push(peopleLabel(m.servings));
  if (m.kind === "free") parts.push("non nella spesa");
  if (m.recipe && !m.recipe.available) parts.push("ricetta non più disponibile");
  if (m.note) parts.push("ha una nota");
  return parts.join(", ");
}

function AddButton({ date, slot, onAdd, compact = false }: { date: string; slot: MealSlot; onAdd: (date: string, slot: MealSlot, el: HTMLElement) => void; compact?: boolean }) {
  return (
    <button
      type="button"
      className={compact ? `${styles.add} ${styles.addCompact}` : styles.add}
      aria-label={`Aggiungi ${SLOT_LABEL[slot].toLowerCase()}, ${dayTitle(date).toLowerCase()}`}
      onClick={(e) => onAdd(date, slot, e.currentTarget)}
    >
      <Icon as={Plus} size={16} />
      Aggiungi
    </button>
  );
}

/** Needs an account (docs/decisions.md, «Cosa serve l'account»); guests see the sign-in panel. */
export function CalendarPage() {
  return (
    <AccountOnly title="Boh, calendario" gate={GATES.calendar}>
      <CalendarContent />
    </AccountOnly>
  );
}
