import type { CalendarDays, CalendarSummary, HouseSummary, Meal, MealSlot } from "@boh/contracts";
import { CALENDAR_LIMITS, OPTIONAL_SLOTS } from "@boh/contracts";
import { addDays, isIsoDate, mondayOf, zonedDate } from "@boh/domain";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, House, MessageCircle, MessageSquareText, Plus } from "lucide-react";
import { type MouseEvent, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { Button } from "../../components/ui/Button.tsx";
import { Icon } from "../../components/ui/Icon.tsx";
import { PageHeader } from "../../components/ui/Page.tsx";
import { Empty, ErrorState, Loading } from "../../components/ui/Status.tsx";
import { api, ApiError } from "../../lib/api.ts";
import { AccountOnly, GATES } from "../account/AccountGate.tsx";
import { houseKeys, housesQuery, useScope } from "../houses/data.ts";
import { ScopePicker } from "../houses/ScopePicker.tsx";
import {
  calendarKeys,
  calendarsQuery,
  commentsLabel,
  daysQuery,
  dayLong,
  dayShort,
  dayTitle,
  HOUSE_POLL_MS,
  mealsIn,
  newLabel,
  newsLabel,
  peopleLabel,
  PERSONAL_POLL_MS,
  SLOT_LABEL,
  unavailableLabel,
  useWideScreen,
  visibleSlots,
  weekLabel,
} from "./data.ts";
import { DEADLINE_LOST, deadlineLost, deadlineShort, isTied, leftUndecidedLine, optionsLabel, optionsOf, optionsPreview, undecidedNews } from "./choice.ts";
import { DaySection, mealCardId } from "./DaySection.tsx";
import { AddPanel, MealPanel, Notice } from "./MealPanel.tsx";
import { noticeOf, type PanelNotice } from "./notice.ts";
import { absentLabel, warningSign } from "./TableSection.tsx";
import styles from "./calendar.module.css";
import own from "./options.module.css";

/**
 * «Boh, calendario» (docs/algoritmi/calendario.md §13): the personal calendar and, with the
 * selector «Mie · Casa Milano» on top (§3.1), the house ones (step 2). One week at a time.
 * Phones get the days one under the other; wide screens a grid of seven columns with a row
 * per place. A meal opens a panel (a sheet on phones, a column on the right on desktop) with
 * its people, note and the moves. An open house calendar asks for changes every 15 s, the
 * personal one every 60 s when it shows house meals (§10). House meals carry their comments
 * (§7): a count and «2 nuovi» on the row, «3 commenti nuovi questa settimana» on top.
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

/**
 * Which calendar is on screen: `?casa=<id>` when the link says so («Apri in Casa Milano»),
 * otherwise the last choice of Dispensa and Liste, remembered per person (condivisione.md
 * §3.3). A house one is no longer in falls back to «Mie».
 */
function useCalendarScope() {
  const { scope, houses, setScope, ready } = useScope();
  const [params, setParams] = useSearchParams();
  const asked = params.get("casa");
  // A personal day URL is explicit, even when another page remembered a house.
  useEffect(() => {
    if (params.get("vista") === "giorno" && asked === null && scope.kind === "house") setScope(null);
  }, [params, asked, scope, setScope]);
  const houseId = asked ?? (params.get("vista") === "giorno" ? null : scope.kind === "house" ? scope.house.id : null);
  const house = houseId ? (houses.find((h) => h.id === houseId) ?? null) : null;
  // A house the cached list doesn't know may be one just created or joined: the page always
  // asks for the list as it is now, and waits for it before calling the house unknown.
  const list = useQuery({ ...housesQuery, refetchOnMount: "always" });
  const settling = asked !== null && house === null && (!list.isFetchedAfterMount || list.isFetching);
  const setHouseParam = useCallback(
    (next: string | null, replace: boolean) =>
      setParams(
        (p) => {
          const out = new URLSearchParams(p);
          if (next) out.set("casa", next);
          else out.delete("casa");
          return out;
        },
        { replace },
      ),
    [setParams],
  );
  /** A choice made with the selector: remembered, and a step in the history. */
  const choose = useCallback(
    (next: string | null) => {
      setScope(next);
      setHouseParam(next, false);
    },
    [setScope, setHouseParam],
  );
  /**
   * Back to «Mie» because the house isn't there: replaces the address, so «Indietro» doesn't
   * land on it again. `forget`: the house was the remembered choice and is gone for good.
   */
  const fallBack = useCallback(
    (forget: boolean) => {
      if (forget && scope.kind === "house" && scope.house.id === houseId) setScope(null);
      setHouseParam(null, true);
    },
    [scope, houseId, setScope, setHouseParam],
  );
  return { house, houses, choose, fallBack, ready: ready && !settling, unknownHouse: ready && !settling && asked !== null && house === null };
}

function CalendarContent() {
  const calendars = useQuery(calendarsQuery);
  const qc = useQueryClient();
  const { house, houses, choose, fallBack, ready, unknownHouse } = useCalendarScope();
  const [left, setLeft] = useState<string | null>(null);
  const calendar = calendars.data?.items.find((c) => (house ? c.owner.kind === "house" && c.owner.houseId === house.id : c.owner.kind === "me")) ?? null;

  // A link to a house one is not in (any more): its own calendar, with a word on why (§13.6).
  useEffect(() => {
    if (!unknownHouse) return;
    setLeft("Non sei in questa casa: ecco il tuo calendario.");
    // Only the link was wrong: the choice of Dispensa and Liste stays as it is.
    fallBack(false);
  }, [unknownHouse, fallBack]);

  /** The house answered 404 to the page open on it: one left or was removed meanwhile (§13.6). */
  const onGone = useCallback(
    (name: string) => {
      setLeft(`Non sei più in ${name}: ecco il tuo calendario.`);
      fallBack(true);
      void qc.invalidateQueries({ queryKey: houseKeys.all });
      void qc.invalidateQueries({ queryKey: calendarKeys.list });
    },
    [fallBack, qc],
  );

  // A house newer than the cached list of calendars (created or joined meanwhile): ask once more.
  const missing = house !== null && calendars.isSuccess && calendar === null ? house.id : null;
  const askedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!missing || askedFor.current === missing || calendars.isFetching) return;
    askedFor.current = missing;
    void calendars.refetch();
  }, [missing, calendars]);

  const pick = (next: string | null) => {
    setLeft(null);
    choose(next);
  };

  return (
    <>
      <PageHeader title="Boh, calendario" lead="Cosa mangiate nei prossimi giorni: una ricetta o una voce libera in ogni pasto, fino a tre." />
      {ready && !calendar ? <ScopePicker scope={house ? { kind: "house", house } : { kind: "me" }} houses={houses} onChange={pick} label="Di chi è il calendario" /> : null}
      {left ? (
        <p className={styles.notice} role="status">
          {left}
        </p>
      ) : null}
      {calendars.isPending || !ready ? (
        <Loading />
      ) : calendars.isError ? (
        <ErrorState error={calendars.error} onRetry={() => void calendars.refetch()} />
      ) : calendar ? (
        <>
          <p className={styles.scopeHint}>
            {house
              ? `Il calendario di ${house.name}: chi è in casa lo vede e lo cambia, e ogni pasto dice chi l'ha messo. Si aggiorna da solo mentre è aperto.`
              : houses.length > 0
                ? "I tuoi pasti, più quelli delle tue case: questi si cambiano nel calendario della casa."
                : "Lo vedi solo tu."}
          </p>
          <Week key={calendar.id} calendar={calendar} house={house} poll={house ? HOUSE_POLL_MS : houses.length > 0 ? PERSONAL_POLL_MS : false} onGone={onGone} scopePicker={<ScopePicker scope={house ? { kind: "house", house } : { kind: "me" }} houses={houses} onChange={pick} label="Di chi è il calendario" />} />
        </>
      ) : house ? (
        // The house is in the list but its calendar not yet: the list is older than the house.
        <Loading />
      ) : (
        <ErrorState error={new ApiError(404, "NOT_FOUND", "Non troviamo il tuo calendario. Ricarica la pagina.")} />
      )}
    </>
  );
}

function Week({ calendar, house, poll, onGone, scopePicker }: { calendar: CalendarSummary; house: HouseSummary | null; poll: number | false; onGone: (houseName: string) => void; scopePicker: ReactNode }) {
  const [monday, setMonday] = useWeek();
  const [params, setParams] = useSearchParams();
  const rawDate = params.get("data") ?? "";
  const validDate = (date: string) => isIsoDate(date) && date >= "0100-01-04" && date <= "9999-12-26";
  const daily = params.get("vista") === "giorno" && validDate(rawDate);
  const date = daily ? rawDate : monday;
  const shownMonday = daily ? mondayOf(date) : monday;
  const navigateView = (day: string, dayView: boolean) => {
    setSelection(null);
    setParams((p) => {
      const out = new URLSearchParams(p);
      out.set("settimana", mondayOf(day));
      if (house) out.set("casa", house.id);
      if (dayView) { out.set("vista", "giorno"); out.set("data", day); }
      else { out.delete("vista"); out.delete("data"); }
      return out;
    }, { replace: false, preventScrollReset: true });
  };
  useEffect(() => {
    if (params.get("vista") !== "giorno" || daily) return;
    setParams((p) => { const out = new URLSearchParams(p); out.delete("vista"); out.delete("data"); return out; }, { replace: true, preventScrollReset: true });
  }, [params, daily, setParams]);
  // A real link, so that a new tab works too; a plain tap stays in the page.
  const dayLink = (day: string): DayLink => ({
    href: `?${new URLSearchParams({ ...(house ? { casa: house.id } : {}), vista: "giorno", data: day })}`,
    onClick: (e) => {
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      navigateView(day, true);
    },
  });
  const sunday = addDays(monday, 6);
  const days = useQuery(daysQuery(calendar.id, daily ? date : monday, daily ? date : sunday, poll));
  // Only a 404 means the house is gone; an expired session (401) is not «Non sei più in casa».
  const goneHouse = house !== null && days.isError && days.error instanceof ApiError && days.error.status === 404;
  useEffect(() => {
    if (goneHouse) onGone(house.name);
  }, [goneHouse, house, onGone]);
  const wide = useWideScreen();
  const qc = useQueryClient();
  const [selection, setSelection] = useState<Selection>(null);
  const [swapFrom, setSwapFrom] = useState<Meal | null>(null);
  const [notice, setNotice] = useState<PanelNotice | null>(null);
  // «Altri posti» on desktop opens the rows for the week on screen only.
  const [allSlotsWeek, setAllSlotsWeek] = useState<string | null>(null);
  const allSlots = allSlotsWeek === (daily ? date : monday);
  const [openDays, setOpenDays] = useState<ReadonlySet<string>>(new Set());
  const [undo, setUndo] = useState<Undo>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const undoButton = useRef<HTMLButtonElement>(null);
  const swapButton = useRef<HTMLButtonElement>(null);
  const weekTitle = useRef<HTMLHeadingElement>(null);
  const [focusTarget, setFocusTarget] = useState<"undo" | "swap" | "week" | null>(null);

  // House meals also appear in «Mie»: a table change can add or remove them there.
  const refresh = useCallback(() => Promise.all([
    qc.invalidateQueries({ queryKey: calendarKeys.all }),
    qc.invalidateQueries({ queryKey: houseKeys.all, exact: true }),
  ]), [qc]);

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

  // `?pasto=<id>` («Vedi» for another week, the link of the page Casa): its panel opens once the week
  // is here, and the address goes back to the plain week, so closing the panel is not undone by a reload.
  const askedMeal = params.get("pasto");
  const askedReady = askedMeal !== null && !!data && !stale && (!days.isFetching || meals.some((m) => m.id === askedMeal));
  useEffect(() => {
    if (!askedReady || !askedMeal) return;
    setSelection({ kind: "meal", id: askedMeal });
    setParams((p) => { const out = new URLSearchParams(p); out.delete("pasto"); return out; }, { replace: true, preventScrollReset: true });
  }, [askedReady, askedMeal, setParams]);

  // Focus moves after the element it goes to is on screen.
  useEffect(() => {
    if (!focusTarget) return;
    const el = focusTarget === "undo" ? undoButton.current : focusTarget === "swap" ? swapButton.current : weekTitle.current;
    el?.focus();
    setFocusTarget(null);
  }, [focusTarget]);

  // In the day view a meal just put to be decided is a card, not a panel that takes focus by itself.
  const [focusMeal, setFocusMeal] = useState<string | null>(null);
  useEffect(() => {
    if (!focusMeal) return;
    if (selection?.kind === "meal" && selection.id === focusMeal) document.getElementById(mealCardId(focusMeal))?.focus();
    setFocusMeal(null);
  }, [focusMeal, selection]);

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
      api<{ first: Meal; second: Meal }>("/meals/swap", { method: "POST", body: { first: { id: first.id, expectedVersion: first.version }, second: { id: second.id, expectedVersion: second.version } } }),
    onSettled: () => void refresh(),
    onSuccess: (now, before) =>
      setNotice({ tone: "success", text: `Fatto: i due pasti si sono scambiati di posto.${deadlineLost(before.first, now.first) || deadlineLost(before.second, now.second) ? ` ${DEADLINE_LOST}` : ""}` }),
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
      // A house meal in «Mie» changes in the house calendar only.
      if (meal.readOnly) return;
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

  // «3 commenti nuovi questa settimana» (§7.6): «Vedi» opens the first meal with new ones, in this
  // week or, when there are none here, in the week that has it.
  const newHere = meals.filter((m) => !m.readOnly && (m.comments?.unread ?? 0) > 0);
  const newHereCount = newHere.reduce((n, m) => n + (m.comments?.unread ?? 0), 0);
  const newHereWritten = newHere.reduce((n, m) => n + (m.comments?.unreadWritten ?? 0), 0);
  const newElsewhere = data?.unreadComments && data.unreadComments.total > newHereCount ? data.unreadComments : null;
  const hasNews = newHereCount > 0 || newElsewhere !== null;
  // Once the line showed for a week it keeps its place until the week changes: reading the comments
  // must not pull the days up under the reader's finger.
  const [newsWeek, setNewsWeek] = useState<string | null>(null);
  useEffect(() => {
    if (hasNews && !stale) setNewsWeek(monday);
  }, [hasNews, stale, monday]);
  const seeNew = (el: HTMLElement) => {
    const here = newHere[0];
    if (here) { if (daily) navigateView(here.date, false); return open({ kind: "meal", id: here.id }, el); }
    const first = newElsewhere?.first;
    if (first) openIn(first);
  };
  /**
   * A meal that may be in another week: week and meal go in the address together, and the panel opens
   * when that week arrives. Selected at once, it would not be found in the week still on screen and
   * the panel would close: the router changes the address a moment later than the page its state.
   */
  const openIn = (first: { mealId: string; date: string }) => {
    returnFocus.current = null;
    setNotice(null);
    setSelection(null);
    setParams((p) => {
      const out = new URLSearchParams(p);
      out.delete("vista");
      out.delete("data");
      if (house) out.set("casa", house.id);
      out.set("settimana", mondayOf(first.date));
      out.set("pasto", first.mealId);
      return out;
    }, { replace: false, preventScrollReset: true });
  };
  // «2 pasti da decidere questa settimana, 1 aspetta il tuo voto» (calendario-proposte.md §9.5): only in the
  // house's calendar, for the meals of any week from today on.
  const toDecide = house && data && !stale ? undecidedNews(meals, today, data.toDecide, daily) : null;
  // «Giovedì cena è rimasta da decidere», for 7 days (§5.6). Missing from an API of before.
  const left = stale ? [] : (data?.leftUndecided ?? []);
  const prevWeek = () => goTo(addDays(monday, -7));
  const nextWeek = () => goTo(addDays(monday, 7));
  const thisWeek = mondayOf(today);

  const slots = data ? visibleSlots(data.days, calendar.settings.pinnedSlots, allSlots) : [];
  const hiddenSlots = OPTIONAL_SLOTS.filter((s) => !slots.includes(s));
  const panelOpen = (!daily && selectedMeal !== null) || selection?.kind === "add";

  return (
    <div className={panelOpen && wide ? `${styles.layout} ${styles.layoutWithPanel}` : styles.layout}>
      <div className={styles.main}>
        <div className={styles.calendarSelectors}>
        {scopePicker}
        <div className={styles.viewPicker} role="group" aria-label="Vista del calendario">
          <Button variant="secondary" aria-pressed={!daily} onClick={() => navigateView(date, false)}>Settimana</Button>
          <Button variant="secondary" aria-pressed={daily} onClick={() => navigateView(daily ? date : today >= shownMonday && today <= addDays(shownMonday, 6) ? today : shownMonday, true)}>Giorno</Button>
        </div>
        </div>
        <div className={styles.weekBar}>
          <Button variant="secondary" className={styles.weekButton} onClick={daily ? () => navigateView(addDays(date, -1), true) : prevWeek} disabled={daily && !validDate(addDays(date, -1))} aria-label={daily ? "Giorno prima" : "Settimana prima"}>
            <Icon as={ChevronLeft} size={18} />
            <span className={styles.weekButtonText} aria-hidden="true">
              {daily ? "Giorno prima" : "Settimana prima"}
            </span>
          </Button>
          <h2 ref={weekTitle} tabIndex={-1} className={styles.weekTitle} aria-live="polite">
            {daily ? dayLong(date).replace(/^./, (c) => c.toUpperCase()) : weekLabel(monday)}
          </h2>
          <Button variant="secondary" className={styles.weekButton} onClick={daily ? () => navigateView(addDays(date, 1), true) : nextWeek} disabled={daily && !validDate(addDays(date, 1))} aria-label={daily ? "Giorno dopo" : "Settimana dopo"}>
            <span className={styles.weekButtonText} aria-hidden="true">
              {daily ? "Giorno dopo" : "Settimana dopo"}
            </span>
            <Icon as={ChevronRight} size={18} />
          </Button>
        </div>
        {!daily && monday !== thisWeek ? (
          <p className={styles.backToToday}>
            <button type="button" className={styles.linkButton} onClick={() => goTo(thisWeek)}>
              Torna a questa settimana
            </button>
          </p>
        ) : null}

        {/* On desktop the headers of the grid open the day: one row of days is enough. */}
        {!daily && !wide && data ? (
          <nav className={styles.strip} aria-label="Giorni della settimana">
            {data.days.map((d) => {
              const { weekday, day } = dayShort(d.date);
              return (
                <a key={d.date} {...dayLink(d.date)} className={styles.stripDay} data-today={d.date === today || undefined} aria-current={d.date === today ? "date" : undefined}>
                  <span className={styles.stripWeekday}>{weekday}</span>
                  <span className={`${styles.stripNumber} num`}>{day}</span>
                </a>
              );
            })}
          </nav>
        ) : null}

        {!stale && (hasNews || newsWeek === monday) ? (
          <p className={styles.commentsNews} role="status">
            <span>
              {newHereCount > 0
                ? `${newsLabel(newHereCount, newHereWritten)} ${daily ? "in questo giorno" : "questa settimana"}`
                : newElsewhere
                  ? `${newsLabel(newElsewhere.total, newElsewhere.written)} in un'altra settimana`
                  : "Hai letto tutte le novità."}
            </span>
            {hasNews ? (
              <button type="button" className={styles.linkButton} onClick={(e) => seeNew(e.currentTarget)}>
                Vedi
              </button>
            ) : null}
          </p>
        ) : null}
        {toDecide ? (
          <p className={styles.commentsNews}>
            <span>{toDecide.text}</span>
            <button type="button" className={styles.linkButton} aria-label="Vedi il pasto da decidere" onClick={(e) => (meals.some((m) => m.id === toDecide.first.mealId) ? open({ kind: "meal", id: toDecide.first.mealId }, e.currentTarget) : openIn(toDecide.first))}>
              Vedi
            </button>
          </p>
        ) : null}
        {left[0] ? (
          <p className={styles.commentsNews}>
            <span>{leftUndecidedLine(left[0], left.length - 1)}</span>
            <button type="button" className={styles.linkButton} aria-label={`Decidi: ${leftUndecidedLine(left[0], 0)}`} onClick={() => openIn(left[0]!)}>
              Decidi
            </button>
          </p>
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
        {!panelOpen && (!daily || !selectedMeal) ? <Notice notice={notice} /> : null}

        {days.isPending ? (
          <Loading />
        ) : days.isError ? (
          <ErrorState error={days.error} onRetry={() => void days.refetch()} />
        ) : data ? (
          <div className={stale ? styles.stale : undefined} inert={stale} aria-busy={stale || undefined}>
            {meals.length === 0 ? (
              <Empty title={daily ? "Nessun pasto in questo giorno" : "Nessun pasto in questa settimana"} art="history">
                <p>
                  Tocca «Aggiungi» in un giorno: una ricetta con le sue persone, o una voce libera come «pizza fuori».
                  {house ? ` Chi è in ${house.name} lo vede subito.` : ""}
                </p>
              </Empty>
            ) : null}
            {daily ? <DaySection data={data} pinned={calendar.settings.pinnedSlots} allSlots={allSlots} onMore={() => setAllSlotsWeek(date)}
              onAdd={(day, slot, el) => open({ kind: "add", date: day, slot }, el)} swapping={swapFrom !== null} onSwapTarget={onMealPress}
              panelProps={(meal) => ({ meal, slotSize: meals.filter((m) => m.slot === meal.slot && !m.readOnly).length,
                window: { from: data.writableFrom, to: data.writableTo }, today: data.today, wide,
                notice: selectedMeal?.id === meal.id ? notice : null, onNotice: (n) => { setSelection({ kind: "meal", id: meal.id }); setNotice(n); },
                onClose: close, onChanged: () => void refresh(),
                onDeleted: (deleted) => { setUndo({ meal: deleted }); setSelection(null); setFocusTarget("undo"); void refresh(); },
                onSwap: (from) => { setSwapFrom(from); setSelection(null); setFocusTarget("swap"); },
                ownInSlot: meal.readOnly && meals.some((m) => m.slot === meal.slot && !m.readOnly),
              })} /> : wide ? (
              <WeekGrid
                data={data}
                slots={slots}
                today={today}
                selectedId={selectedMeal?.id ?? null}
                swapping={swapFrom !== null}
                dayLink={dayLink}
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
            {!daily && wide && hiddenSlots.length > 0 ? (
              <p className={styles.moreSlots}>
                <button type="button" className={styles.linkButton} onClick={() => setAllSlotsWeek(monday)}>
                  <Icon as={Plus} size={16} /> Altri posti: {hiddenSlots.map((s) => SLOT_LABEL[s].toLowerCase()).join(", ")}
                </button>
              </p>
            ) : null}
          </div>
        ) : null}
      </div>

      {!daily && selection?.kind === "meal" && selectedMeal && data ? (
        <MealPanel
          key={selectedMeal.id}
          meal={selectedMeal}
          slotSize={meals.filter((m) => m.date === selectedMeal.date && m.slot === selectedMeal.slot && !m.readOnly).length}
          window={{ from: data.writableFrom, to: data.writableTo }}
          today={data.today}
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
          ownInSlot={selectedMeal.readOnly && meals.some((m) => m.date === selectedMeal.date && m.slot === selectedMeal.slot && !m.readOnly)}
        />
      ) : null}
      {selection?.kind === "add" && data ? (
        <AddPanel
          key={`${selection.date}-${selection.slot}`}
          calendarId={calendar.id}
          house={house}
          tableSize={data.days.find((d) => d.date === selection.date)?.tableSize ?? null}
          date={selection.date}
          slot={selection.slot}
          canDecideLater={selection.date >= today}
          wide={wide}
          onClose={close}
          onAdded={(meal) => {
            // A meal to be decided opens on its options, once the week has it: before, the panel would close.
            if (meal.kind === "undecided") {
              return void refresh().then(() => {
                setSelection((s) => (s === selection ? { kind: "meal", id: meal.id } : s));
                if (daily) setFocusMeal(meal.id);
              });
            }
            void refresh();
            setSelection(null);
            returnFocus.current?.focus();
          }}
        />
      ) : null}
    </div>
  );
}

type DayLink = { href: string; onClick: (e: MouseEvent<HTMLAnchorElement>) => void };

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
                  {writable && ownCount(d.meals, slot) < CALENDAR_LIMITS.mealsPerSlot && !swapping ? (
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
function WeekGrid({ data, slots, today, selectedId, swapping, dayLink, onMeal, onAdd }: WeekProps & { selectedId: string | null; dayLink: (date: string) => DayLink }) {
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
              <a {...dayLink(d.date)} className={styles.gridDayLink} aria-label={`Apri ${dayTitle(d.date)}`} aria-current={d.date === today ? "date" : undefined}>
                <span className={styles.stripWeekday}>{weekday}</span> <span className="num">{day}</span>
              </a>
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
                {writable && ownCount(d.meals, slot) < CALENDAR_LIMITS.mealsPerSlot && !swapping ? <AddButton date={d.date} slot={slot} onAdd={onAdd} compact /> : null}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

/** The meals of a place that count for its three: in «Mie» the house meals don't (§3.1). */
const ownCount = (meals: readonly Meal[], slot: MealSlot) => mealsIn(meals, slot).filter((m) => !m.readOnly).length;

function SlotMeals({ meals, swapping, selectedId = null, onMeal, compact = false }: { meals: Meal[]; swapping: boolean; selectedId?: string | null; onMeal: (meal: Meal, el: HTMLElement) => void; compact?: boolean }) {
  if (meals.length === 0) return null;
  // In «Mie», a house meal next to one of mine: «ci sei alla cena di casa?» (§3.1).
  const ownHere = meals.some((m) => !m.readOnly);
  return (
    <ul className={styles.meals}>
      {meals.map((m) => (
        <li key={m.id}>
          <button
            type="button"
            className={[styles.meal, compact ? styles.mealCompact : "", m.readOnly ? styles.mealHouse : ""].filter(Boolean).join(" ")}
            aria-pressed={compact ? selectedId === m.id : undefined}
            data-swapping={swapping || undefined}
            disabled={swapping && m.readOnly}
            aria-label={mealLabel(m, ownHere)}
            onClick={(e) => onMeal(m, e.currentTarget)}
          >
            {m.readOnly && m.houseName ? (
              <span className={styles.houseTag}>
                <Icon as={House} size={14} />
                {m.houseName}
              </span>
            ) : null}
            <span className={m.kind === "undecided" ? `${styles.mealTitle} ${styles.mealTitleUndecided}` : styles.mealTitle}>{m.kind === "undecided" ? "Da decidere" : m.title}</span>
            {m.kind === "undecided" && !(compact && optionsOf(m).length > 0) ? <span className={compact ? undefined : own.preview}>{optionsPreview(m)}</span> : null}
            <span className={styles.mealMeta}>
              {m.kind === "recipe" && m.servings !== null ? <span className="num">{peopleLabel(m.servings)}</span> : null}
              {m.kind === "free" ? <span>Non nella spesa</span> : null}
              {m.kind === "undecided" && optionsOf(m).length > 0 ? <span className="num">{optionsLabel(optionsOf(m).length)}</span> : null}
              {m.kind === "undecided" && deadlineShort(m) ? <span className="num">{compact || m.vote?.closing ? deadlineShort(m) : `si decide ${deadlineShort(m)}`}</span> : null}
              {m.kind === "undecided" && isTied(m) ? <span>Pari</span> : null}
              {m.vote?.awaitingMyVote ? <span className={styles.newPill}>Da votare</span> : null}
              {m.recipe && !m.recipe.available ? <span className={styles.warn}>{unavailableLabel(m)}</span> : null}
              {absentLabel(m.table) ? <span>{absentLabel(m.table)}</span> : null}
              {warningSign(m) ? <span className={styles.warn}>{warningSign(m)}</span> : null}
              {m.readOnly && ownHere ? <span>Hai anche un pasto tuo</span> : null}
              {m.note ? (
                <span className={styles.noteMark} title={m.note}>
                  <Icon as={MessageSquareText} size={14} />
                </span>
              ) : null}
              {m.comments && m.comments.count > 0 ? (
                <span className={styles.commentMark}>
                  <Icon as={MessageCircle} size={14} />
                  <span className="num">{m.comments.count}</span>
                </span>
              ) : null}
              {m.comments && m.comments.unread > 0 ? <span className={styles.newPill}>{newLabel(m.comments)}</span> : null}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/** What a screen reader says for a meal row: the same facts as the row, with commas. */
function mealLabel(m: Meal, ownHere = false): string {
  const parts = [m.kind === "undecided" ? "Da decidere" : m.title];
  if (m.readOnly && m.houseName) parts.push(`pasto di ${m.houseName}`);
  if (m.kind === "recipe" && m.servings !== null) parts.push(peopleLabel(m.servings));
  if (m.kind === "free") parts.push("non nella spesa");
  if (m.kind === "undecided") parts.push(optionsOf(m).length > 0 ? `${optionsLabel(optionsOf(m).length)}: ${optionsPreview(m)}` : optionsPreview(m));
  if (m.kind === "undecided") {
    const deadline = deadlineShort(m);
    if (deadline) parts.push(m.vote?.closing ? deadline : `si decide ${deadline}`);
    if (isTied(m)) parts.push("pari");
    if (m.vote?.awaitingMyVote) parts.push("da votare");
  }
  if (m.recipe && !m.recipe.available) parts.push(unavailableLabel(m));
  const absent = absentLabel(m.table);
  // «Giulia non c'è» keeps the name as it is; «Non ci sei» goes in the middle of the sentence.
  if (absent) parts.push(absent.startsWith("Non ") ? absent.toLowerCase() : absent);
  const warning = warningSign(m);
  if (warning) parts.push(warning.toLowerCase());
  if (m.readOnly && ownHere) parts.push("hai anche un pasto tuo");
  if (m.note) parts.push("ha una nota");
  if (m.comments && m.comments.count > 0) parts.push(commentsLabel(m.comments.count));
  if (m.comments && m.comments.unread > 0) parts.push(newLabel(m.comments));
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
