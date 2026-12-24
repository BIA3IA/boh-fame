import type { CalendarDays, CalendarSummary, HouseSummary, Meal, MealSlot } from "@boh/contracts";
import { CALENDAR_LIMITS } from "@boh/contracts";
import { addDays, isIsoDate, mondayOf, zonedDate } from "@boh/domain";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { Button } from "../../components/ui/Button.tsx";
import { Icon } from "../../components/ui/Icon.tsx";
import { PageHeader } from "../../components/ui/Page.tsx";
import { Segmented } from "../../components/ui/Segmented.tsx";
import { Empty, ErrorState, Loading } from "../../components/ui/Status.tsx";
import { api, ApiError } from "../../lib/api.ts";
import { useWideScreen } from "../../lib/hooks.ts";
import { cap } from "../../lib/text.ts";
import { AccountOnly, GATES } from "../account/AccountGate.tsx";
import { houseKeys, houseLabel, housesQuery, useScope } from "../houses/data.ts";
import { ScopePicker } from "../houses/ScopePicker.tsx";
import { calendarKeys, calendarsQuery, dayLong, daysQuery, HOUSE_POLL_MS, newsLabel, PERSONAL_POLL_MS, visibleSlots, weekLabel } from "./data.ts";
import { confirmLine, DEADLINE_LOST, deadlineLost, leftUndecidedLine, undecidedNews } from "./choice.ts";
import { PantryNotice } from "./CalendarPantry.tsx";
import { CalendarSettings } from "./CalendarSettings.tsx";
import { DaySection, MealImage, mealCardId } from "./DaySection.tsx";
import { DraftsContext, DraftStore } from "./kept-drafts.ts";
import { FillDays } from "./FillDialog.tsx";
import { HiddenSlotsToggle } from "./HiddenSlots.tsx";
import { AddPanel, MealPanel, Notice } from "./MealPanel.tsx";
import { hasRoom, placesFor, tileId } from "./MealTile.tsx";
import { leftoversLost } from "./leftovers-text.ts";
import { movedNotice, moveMeal, type MoveScreen, type Place, placeMeal } from "./move.ts";
import { noticeOf, type PanelNotice } from "./notice.ts";
import { ShopForDays } from "./ShoppingDialog.tsx";
import { addableFromWeek, type DayLink, WeekGrid } from "./WeekGrid.tsx";
import { DayStrip, WeekList } from "./WeekList.tsx";
import styles from "./calendar.module.css";

/**
 * «Boh, calendario» (docs/algoritmi/calendario.md §13): the personal calendar and, with the
 * selector «Mie · Casa Milano» on top (§3.1), the house ones (step 2). One week at a time.
 * Phones get the days one under the other; wide screens a grid of seven columns with a row
 * per place. A meal opens a panel (a sheet on phones, a drawer over the page on desktop) with
 * its people, note and the moves. An open house calendar asks for changes every 15 s, the
 * personal one every 60 s when it shows house meals (§10). House meals carry their comments
 * (§7): a count and «2 nuovi» on the row, «3 commenti nuovi questa settimana» on top.
 */

const VIEWS = [
  { value: "week", label: "Settimana" },
  { value: "day", label: "Giorno" },
] as const;

/**
 * `comments`: «Vedi» asked for its comments; a new number each time. `cook`: «Sì» to «L'hai cucinato?». `places`: «Aggiungi» of a whole
 * day, where the place is chosen in the form; without, the place was the one pressed.
 */
type Selection = { kind: "meal"; id: string; comments?: number; cook?: number } | { kind: "add"; date: string; slot: MealSlot; places?: MealSlot[] } | null;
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
  const wide = useWideScreen();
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
      <PageHeader
        title="Boh, calendario"
        lead={
          house ? (
            wide ? `Il calendario di ${houseLabel(house.name)}: chi è in casa lo vede e lo cambia.` : "Lo cambiate tutti."
          ) : wide ? (
            `Cosa mangi nei prossimi giorni: lo vedi solo tu${houses.length > 0 ? ", e i pasti di casa si cambiano nel calendario della casa" : ""}.`
          ) : (
            // One line: on a phone the first meal comes before the explanations.
            "I tuoi pasti: li vedi solo tu."
          )
        }
      />
      {ready ? <ScopePicker scope={house ? { kind: "house", house } : { kind: "me" }} houses={houses} onChange={pick} label="Di chi è il calendario" mine="Il mio" /> : null}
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
        <Week key={calendar.id} calendar={calendar} house={house} poll={house ? HOUSE_POLL_MS : houses.length > 0 ? PERSONAL_POLL_MS : false} onGone={onGone} />
      ) : house ? (
        // The house is in the list but its calendar not yet: the list is older than the house.
        <Loading />
      ) : (
        <ErrorState error={new ApiError(404, "NOT_FOUND", "Non troviamo il tuo calendario. Ricarica la pagina.")} />
      )}
    </>
  );
}

function Week({ calendar, house, poll, onGone }: { calendar: CalendarSummary; house: HouseSummary | null; poll: number | false; onGone: (houseName: string) => void }) {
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
  const hover = useWideScreen("(hover: hover)");
  const qc = useQueryClient();
  const [selection, setSelection] = useState<Selection>(null);
  const [swapFrom, setSwapFrom] = useState<Meal | null>(null);
  // With the meal it is about: its answer may come when another one is open.
  const [said, setSaid] = useState<{ of: string | null; notice: PanelNotice; dragged?: boolean } | null>(null);
  const setNotice = (notice: PanelNotice | null) => setSaid(notice && { of: null, notice });
  // After a drag, said under the week and not above it: the days don't move under the mouse.
  const sayDragged = (notice: PanelNotice | null) => setSaid(notice && { of: null, notice, dragged: true });
  const noticeFor = (mealId: string) => (said?.of === mealId ? said.notice : null);
  const setNoticeFor = (mealId: string, notice: PanelNotice | null) => setSaid((s) => (notice ? { of: mealId, notice } : s?.of === mealId ? null : s));
  // «Mostra colazione e merenda» is for the week or the day on screen only.
  const [allSlotsWeek, setAllSlotsWeek] = useState<string | null>(null);
  const allSlots = allSlotsWeek === (daily ? date : monday);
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
  // As the days have it, asked again more often; the one of the list until they are here.
  const current = data?.calendar ?? calendar;
  const today = data?.today ?? todayInRome();
  const meals = data ? data.days.flatMap((d) => d.meals) : [];
  // While the wheel of the open meal turns, its tile behind the panel says what the panel says.
  const [held, setHeld] = useState<Meal | null>(null);
  const wheeled = data && held ? { ...data, days: data.days.map((d) => ({ ...d, meals: d.meals.map((m) => (m.id === held.id ? held : m)) })) } : data;
  // A meal just dragged, or taken back with «Annulla», is where it goes while the server is asked; refused, it is back.
  const [moving, setMoving] = useState<{ meal: Meal; to: Place } | null>(null);
  const shown = wheeled && moving ? placeMeal(wheeled, moving.meal, moving.to) : wheeled;
  const selectedMeal = selection?.kind === "meal" ? (meals.find((m) => m.id === selection.id) ?? null) : null;
  const panelOpen = (!daily && selectedMeal !== null) || selection?.kind === "add";
  // For the answers that come late, to a panel closed or changed meanwhile.
  const now = useRef({ selection, panelOpen });
  useEffect(() => {
    now.current = { selection, panelOpen };
  });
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

  // Other days or the other view, also with the browser's «back»: what was open was about the ones
  // before. Ahead of `?pasto=`, whose meal is opened in the days that just came.
  const place = daily ? `day:${date}` : `week:${monday}`;
  const shownPlace = useRef(place);
  useEffect(() => {
    if (shownPlace.current === place) return;
    shownPlace.current = place;
    setSelection(null);
    if (now.current.panelOpen) setFocusTarget("week");
  }, [place]);

  // In the day view a meal opened by something that is not its card (just put to be decided, «Vedi»)
  // is a card, not a panel that takes focus by itself.
  const [focusMeal, setFocusMeal] = useState<string | null>(null);

  // `?pasto=<id>` («Vedi» for another day or week, the link of the page Casa): the meal opens once its
  // days are here, on its comments with `&commenti=1` or on «Ho cucinato» with `&cucinato=1`, and the address goes back to the plain one, so
  // closing it is not undone by a reload.
  const asks = useRef(0);
  const askedMeal = params.get("pasto");
  const askedComments = params.get("commenti") === "1";
  const askedCook = params.get("cucinato") === "1";
  const askedReady = askedMeal !== null && !!data && !stale && (!days.isFetching || meals.some((m) => m.id === askedMeal));
  useEffect(() => {
    if (!askedReady || !askedMeal) return;
    setSelection({ kind: "meal", id: askedMeal, ...(askedComments ? { comments: (asks.current += 1) } : {}), ...(askedCook ? { cook: (asks.current += 1) } : {}) });
    if (daily && !askedComments && !askedCook) setFocusMeal(askedMeal);
    setParams((p) => { const out = new URLSearchParams(p); out.delete("pasto"); out.delete("commenti"); out.delete("cucinato"); return out; }, { replace: true, preventScrollReset: true });
  }, [askedReady, askedMeal, askedComments, askedCook, daily, setParams]);

  // Focus moves after the element it goes to is on screen.
  useEffect(() => {
    if (!focusTarget) return;
    const el = focusTarget === "undo" ? undoButton.current : focusTarget === "swap" ? swapButton.current : weekTitle.current;
    el?.focus();
    setFocusTarget(null);
  }, [focusTarget]);

  useEffect(() => {
    if (!focusMeal) return;
    if (selection?.kind === "meal" && selection.id === focusMeal) document.getElementById(mealCardId(focusMeal))?.focus();
    setFocusMeal(null);
  }, [focusMeal, selection]);

  // A meal just put: when its «+» went with it, the focus goes to its tile, or to its card in the day.
  const [added, setAdded] = useState<string | null>(null);
  useEffect(() => {
    if (!added) return;
    if (!now.current.panelOpen && document.activeElement === document.body) document.getElementById(daily ? mealCardId(added) : tileId(added))?.focus();
    setAdded(null);
  }, [added, daily]);

  const close = useCallback(() => {
    const closing = now.current.selection;
    setSelection(null);
    // Opened by «Vedi» from another week, nothing here opened it: its tile, or the week.
    const from = returnFocus.current?.isConnected ? returnFocus.current : null;
    const tile = closing?.kind === "meal" ? document.getElementById(tileId(closing.id)) : null;
    (from ?? tile ?? weekTitle.current)?.focus();
  }, []);

  const onDeleted = (meal: Meal) => {
    setUndo({ meal });
    // Of two «Annulla», one would be for something done before.
    setNotice(null);
    void refresh();
    const { selection: open, panelOpen: over } = now.current;
    const mine = open?.kind === "meal" && open.id === meal.id;
    // Another panel opened meanwhile stays, with its focus.
    if (over && !mine) return;
    setSelection(null);
    const at = document.activeElement;
    const inside = [tileId(meal.id), mealCardId(meal.id)].some((id) => document.getElementById(id)?.contains(at));
    if (mine || inside || at === document.body) setFocusTarget("undo");
  };

  const open = (next: Selection, from: HTMLElement | null) => {
    returnFocus.current = from;
    setNotice(null);
    setSelection(next);
  };

  const swap = useMutation({
    mutationFn: ({ first, second }: { first: Meal; second: Meal }) =>
      api<{ first: Meal; second: Meal }>("/meals/swap", { method: "POST", body: { first: { id: first.id, expectedVersion: first.version }, second: { id: second.id, expectedVersion: second.version } } }),
    onSettled: () => void refresh(),
    onSuccess: (swapped, before) => {
      const lost = deadlineLost(before.first, swapped.first) || deadlineLost(before.second, swapped.second);
      const left = leftoversLost(before.first, swapped.first) || leftoversLost(before.second, swapped.second);
      setNotice({ tone: "success", text: `Fatto: i due pasti si sono scambiati di posto.${lost ? ` ${DEADLINE_LOST}` : ""}${left ? " Degli avanzi ora vengono prima del loro pasto, o troppo dopo: la spesa non li conta più." : ""}` });
    },
    onError: (err) => setNotice(noticeOf(err)),
  });

  const moveScreen: MoveScreen = {
    going: (meal, to) => setMoving({ meal, to }),
    settled: (now) => {
      // In the days already read too: they may take a while to be read again.
      if (now) qc.setQueriesData<CalendarDays>({ queryKey: calendarKeys.daysOf(calendar.id) }, (d) => d && placeMeal(d, now, now));
      setMoving(null);
    },
  };
  // A tile that changes place is another element, and «Annulla» goes away once pressed: the focus stays with the meal.
  const lastMoved = useRef<string | null>(null);
  useEffect(() => {
    if (moving) lastMoved.current = moving.meal.id;
    const id = lastMoved.current;
    if (!moving) lastMoved.current = null;
    if (!id || now.current.panelOpen || document.activeElement !== document.body) return;
    (document.getElementById(tileId(id)) ?? weekTitle.current)?.focus();
  }, [moving]);
  const drop = useMutation({
    mutationFn: ({ meal, to }: { meal: Meal; to: Place }) => moveMeal(meal, to),
    onMutate: ({ meal, to }) => {
      setNotice(null);
      moveScreen.going(meal, to);
    },
    onSuccess: (saved, { meal }) => {
      moveScreen.settled(saved);
      sayDragged(movedNotice(meal, saved, { onNotice: sayDragged, onChanged: refresh, screen: moveScreen }));
    },
    onError: (err) => {
      moveScreen.settled(null);
      sayDragged(noticeOf(err));
    },
    onSettled: () => void refresh(),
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

  // «3 commenti nuovi questa settimana» (§7.6): «Vedi» opens the comments of the first meal with new
  // ones, here or, when there are none here, in the day or the week that has it.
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
    if (here) return open({ kind: "meal", id: here.id, comments: (asks.current += 1) }, el);
    const first = newElsewhere?.first;
    if (first) openIn(first, "commenti");
  };
  /**
   * A meal that may be in another day or week: where it is and the meal go in the address together,
   * and it opens when those days arrive, in the view one is in. Selected at once, it would not be
   * found in the days still on screen and would close: the router changes the address a moment later
   * than the page its state.
   */
  const openIn = (first: { mealId: string; date: string }, on?: "commenti" | "cucinato") => {
    returnFocus.current = null;
    setNotice(null);
    setSelection(null);
    setParams((p) => {
      const out = new URLSearchParams(p);
      if (house) out.set("casa", house.id);
      out.set("settimana", mondayOf(first.date));
      if (daily) out.set("data", first.date);
      out.set("pasto", first.mealId);
      if (on) out.set(on, "1");
      return out;
    }, { replace: false, preventScrollReset: true });
  };
  // «2 pasti da decidere questa settimana, 1 aspetta il tuo voto» (calendario-proposte.md §9.5): only in the
  // house's calendar, for the meals of any week from today on.
  const toDecide = house && data && !stale ? undecidedNews(meals, today, data.toDecide, daily) : null;
  const seeToDecide = (first: { mealId: string; date: string }, el: HTMLElement) => {
    if (!meals.some((m) => m.id === first.mealId)) return openIn(first);
    open({ kind: "meal", id: first.mealId }, el);
    if (daily) setFocusMeal(first.mealId);
  };
  // «Giovedì cena è rimasta da decidere», for 7 days (§5.6). Missing from an API of before.
  const leftOver = stale ? [] : (data?.leftUndecided ?? []);
  // «Lunedì: carbonara. L'hai cucinato?» (calendario.md §9.3), one at a time, the latest first.
  const toConfirm = stale ? undefined : data?.toConfirm?.[0];
  const cookedYes = (m: { mealId: string; date: string }, el: HTMLElement) => {
    if (!meals.some((x) => x.id === m.mealId)) return openIn(m, "cucinato");
    open({ kind: "meal", id: m.mealId, cook: (asks.current += 1) }, el);
  };
  const skip = useMutation({
    mutationFn: (mealId: string) => api(`/meals/${mealId}/skip`, { method: "POST" }),
    onSuccess: () => {
      answered.current = true;
      return refresh();
    },
    onError: (err) => {
      setNotice(noticeOf(err));
      void refresh();
    },
  });
  // Another question takes the place of the one answered, or none: then the week takes the focus.
  const answered = useRef(false);
  const asking = toConfirm?.mealId;
  useEffect(() => {
    if (!answered.current) return;
    answered.current = false;
    if (!asking && document.activeElement === document.body) setFocusTarget("week");
  }, [asking]);
  const prevWeek = () => goTo(addDays(monday, -7));
  const nextWeek = () => goTo(addDays(monday, 7));
  const thisWeek = mondayOf(today);
  // Where «Giorno» goes: today when it is in the week on screen, else its Monday.
  const dayToOpen = daily ? date : today >= shownMonday && today <= addDays(shownMonday, 6) ? today : shownMonday;
  const elsewhere = daily ? date !== today : monday !== thisWeek;

  const slots = data ? visibleSlots(data.days, calendar.settings.pinnedSlots, allSlots) : [];
  const canAddHere = !!data && data.days.some((d) => (daily ? d.date >= data.writableFrom && d.date <= data.writableTo : addableFromWeek(data, today)(d.date)));
  // «Crea la lista della spesa»: on the line of the views on wide screens, still above the bottom bar on phones (§13.2, §13.3).
  // Before it «Riempi i giorni vuoti»: an icon like the gear on wide screens with a mouse, words where there is no hover
  // to show its name (phones, tablets).
  const shop = (
    <ShopForDays calendar={calendar} monday={shownMonday} today={today} quiet={panelOpen}>
      <FillDays
        compact={wide && hover}
        calendar={calendar}
        house={house}
        monday={shownMonday}
        today={today}
        onChanged={refresh}
        onDone={(said, filled) => {
          // What was put may be all in other days than those on screen: there it is seen.
          const first = filled[0];
          if (first && daily && !filled.includes(date)) navigateView(first, true);
          else if (first && !daily && !filled.some((d) => mondayOf(d) === shownMonday)) goTo(mondayOf(first));
          setNotice(said);
          setFocusTarget("week");
        }}
      />
    </ShopForDays>
  );

  return (
    <>
      <div className={styles.bar}>
        <div className={styles.when}>
          <div className={styles.dates}>
            <button type="button" className={styles.iconButton} onClick={daily ? () => navigateView(addDays(date, -1), true) : prevWeek} disabled={daily && !validDate(addDays(date, -1))} aria-label={daily ? "Giorno prima" : "Settimana prima"}>
              <Icon as={ChevronLeft} size={22} />
            </button>
            <h2 ref={weekTitle} tabIndex={-1} className={styles.weekTitle} aria-live="polite">
              {daily ? cap(dayLong(date)) : weekLabel(monday)}
            </h2>
            <button type="button" className={styles.iconButton} onClick={daily ? () => navigateView(addDays(date, 1), true) : nextWeek} disabled={daily && !validDate(addDays(date, 1))} aria-label={daily ? "Giorno dopo" : "Settimana dopo"}>
              <Icon as={ChevronRight} size={22} />
            </button>
          </div>
          {elsewhere ? (
            <Button
              variant="quiet"
              className={styles.today}
              onClick={() => {
                if (daily) navigateView(today, true);
                else goTo(thisWeek);
                // This button goes: the date it brought takes the focus.
                setFocusTarget("week");
              }}
            >
              {daily || !wide ? "Oggi" : "Questa settimana"}
            </Button>
          ) : null}
        </div>
        <div className={styles.tools}>
          <div className={styles.view}>
            <Segmented fill label="Vista del calendario" options={VIEWS} value={daily ? "day" : "week"} onChange={(v) => navigateView(v === "day" ? dayToOpen : date, v === "day")} />
          </div>
          <CalendarSettings calendar={current} house={house} />
          {wide ? shop : null}
        </div>
      </div>
      <div className={styles.main}>
        {/* On desktop the headers of the grid open the day: one row of days is enough. */}
        {!daily && !wide && data ? <DayStrip data={data} today={today} dayLink={dayLink} /> : null}

        {!stale && (hasNews || newsWeek === monday) ? (
          <p className={styles.commentsNews} role="status">
            <span>
              {newHereCount > 0
                ? `${newsLabel(newHereCount, newHereWritten)} ${daily ? "in questo giorno" : "questa settimana"}`
                : newElsewhere
                  ? `${newsLabel(newElsewhere.total, newElsewhere.written)} in un${daily ? " altro giorno" : "'altra settimana"}`
                  : "Hai letto tutte le novità."}
            </span>
            {hasNews ? (
              <Button variant="secondary" className={styles.rowButton} onClick={(e) => seeNew(e.currentTarget)}>
                Vedi
              </Button>
            ) : null}
          </p>
        ) : null}
        {toDecide ? (
          <p className={styles.commentsNews}>
            <span>{toDecide.text}</span>
            <Button variant="secondary" className={styles.rowButton} aria-label="Vedi il pasto da decidere" onClick={(e) => seeToDecide(toDecide.first, e.currentTarget)}>
              Vedi
            </Button>
          </p>
        ) : null}
        {leftOver[0] ? (
          <p className={styles.commentsNews}>
            <span>{leftUndecidedLine(leftOver[0], leftOver.length - 1)}</span>
            <Button variant="secondary" className={styles.rowButton} aria-label={`Decidi: ${leftUndecidedLine(leftOver[0], 0)}`} onClick={() => openIn(leftOver[0]!)}>
              Decidi
            </Button>
          </p>
        ) : null}
        <PantryNotice calendar={current} onNotice={setNotice} />
        {toConfirm ? (
          <div className={styles.commentsNews} role="group" aria-label="L'hai cucinato?">
            <span>{confirmLine(toConfirm)}</span>
            <span className={styles.yesNo}>
              <Button variant="secondary" className={styles.rowButton} aria-label={`Sì, ho cucinato ${toConfirm.title}`} onClick={(e) => cookedYes(toConfirm, e.currentTarget)}>
                Sì
              </Button>
              <Button variant="secondary" className={styles.rowButton} aria-label={`No, ${toConfirm.title}: saltato`} onClick={() => skip.mutate(toConfirm.mealId)} aria-disabled={skip.isPending || undefined}>
                No
              </Button>
            </span>
          </div>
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
        {/* In the day a card says it itself, unless one is adding elsewhere: that choice stays. */}
        {(daily ? !selectedMeal || said?.of !== selectedMeal.id : !panelOpen) && !said?.dragged ? <Notice notice={said?.notice ?? null} /> : null}

        {days.isPending ? (
          <Loading />
        ) : days.isError ? (
          <ErrorState error={days.error} onRetry={() => void days.refetch()} />
        ) : data ? (
          <div className={stale ? styles.stale : undefined} inert={stale} aria-busy={stale || undefined}>
            {meals.length === 0 ? (
              <Empty title={daily ? "Nessun pasto in questo giorno" : "Nessun pasto in questa settimana"} art="history">
                {canAddHere ? (
                  <p>
                    Premi {daily ? "«Aggiungi»" : wide ? "il «+» di un giorno" : "«Aggiungi» accanto a un giorno"}: una ricetta con le sue persone, o una voce libera come «pizza fuori». Oppure «Riempi i giorni vuoti», e proponiamo noi.
                    {house ? ` Chi è in ${houseLabel(house.name)} lo vede subito.` : ""}
                  </p>
                ) : sunday >= data.writableFrom && sunday < today && !daily ? (
                  <p>È una settimana passata: per aggiungere un pasto che avete fatto, apri il suo giorno.</p>
                ) : null}
              </Empty>
            ) : null}
            {daily ? <DaySection data={data} pinned={calendar.settings.pinnedSlots} allSlots={allSlots} onAllSlots={(all) => setAllSlotsWeek(all ? date : null)}
              onAdd={(day, slot, el) => open({ kind: "add", date: day, slot }, el)} swapping={swapFrom !== null} onSwapTarget={onMealPress}
              panelProps={(meal) => ({ meal, calendar: data.calendar, slotSize: meals.filter((m) => m.slot === meal.slot && !m.readOnly).length,
                window: { from: data.writableFrom, to: data.writableTo }, today: data.today, wide,
                notice: selectedMeal?.id === meal.id ? noticeFor(meal.id) : null,
                onNotice: (n) => {
                  // Not when its day is gone from the screen: the page says it.
                  if (n && document.getElementById(mealCardId(meal.id))) setSelection((s) => (s?.kind === "add" || (s?.kind === "meal" && s.id === meal.id) ? s : { kind: "meal", id: meal.id }));
                  setNoticeFor(meal.id, n);
                },
                showComments: selection?.kind === "meal" && selection.id === meal.id ? selection.comments : undefined,
                showCook: selection?.kind === "meal" && selection.id === meal.id ? selection.cook : undefined,
                onClose: close, onChanged: refresh,
                onDeleted,
                onSwap: (from) => { setSwapFrom(from); setSelection(null); setFocusTarget("swap"); },
                ownInSlot: meal.readOnly && meals.some((m) => m.slot === meal.slot && !m.readOnly),
              })} /> : wide ? (
              <WeekGrid
                data={shown!}
                slots={slots}
                today={today}
                selectedId={selectedMeal?.id ?? null}
                swapping={swapFrom !== null}
                dayLink={dayLink}
                onMeal={onMealPress}
                onAdd={(date, slot, el) => open({ kind: "add", date, slot }, el)}
                onMove={moving || stale ? undefined : (meal, to) => drop.mutate({ meal, to })}
              />
            ) : (
              <WeekList
                data={shown!}
                slots={slots}
                today={today}
                swapping={swapFrom !== null}
                onMeal={onMealPress}
                onAdd={(date, el) => {
                  const places = placesFor(data.days.find((d) => d.date === date)?.meals ?? [], slots);
                  if (places) open({ kind: "add", date, ...places }, el);
                }}
              />
            )}
            {said?.dragged ? (
              <div className={styles.saidBelow}>
                <Notice notice={said.notice} />
              </div>
            ) : null}
            {/* On phones the form of «Aggiungi» has all the places already. */}
            {!daily && wide && canAddHere ? (
              <HiddenSlotsToggle slots={visibleSlots(data.days, calendar.settings.pinnedSlots, false)} open={allSlots} onToggle={(all) => setAllSlotsWeek(all ? monday : null)} />
            ) : null}
            {/* No «Aggiungi» on the days gone by; an empty week all in the past says it above. */}
            {!daily && !swapFrom && !(meals.length === 0 && sunday < today) && data.days.some((d) => d.date < today && d.date >= data.writableFrom) ? (
              <p className={styles.pastHint}>Per aggiungere un pasto a un giorno passato, apri quel giorno.</p>
            ) : null}
          </div>
        ) : null}
        {!wide ? shop : null}
      </div>

      {!daily && selection?.kind === "meal" && selectedMeal && data ? (
        <MealPanel
          key={selectedMeal.id}
          meal={selectedMeal}
          calendar={data.calendar}
          slotSize={meals.filter((m) => m.date === selectedMeal.date && m.slot === selectedMeal.slot && !m.readOnly).length}
          window={{ from: data.writableFrom, to: data.writableTo }}
          today={data.today}
          wide={wide}
          notice={noticeFor(selectedMeal.id)}
          onNotice={(n) => setNoticeFor(selectedMeal.id, n)}
          onClose={close}
          onChanged={refresh}
          // The focus still goes back to the tile, which is what opened this panel.
          onAddAnother={
            addableFromWeek(data, today)(selectedMeal.date) && hasRoom(data.days.find((d) => d.date === selectedMeal.date)?.meals ?? [], selectedMeal.slot)
              ? () => {
                  setNotice(null);
                  setSelection({ kind: "add", date: selectedMeal.date, slot: selectedMeal.slot });
                }
              : undefined
          }
          photo={(shown) => <MealImage meal={shown} panel />}
          showComments={selection.comments}
          showCook={selection.cook}
          onHold={setHeld}
          onDeleted={onDeleted}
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
          places={selection.places}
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
            void refresh().then(() => setAdded(meal.id));
            // Closed by hand meanwhile, and maybe another one opened: that one stays.
            if (now.current.selection === selection) close();
          }}
          onLateError={setNotice}
        />
      ) : null}
    </>
  );
}

/** Inside the gate, so that what one wrote goes with one's account. */
function CalendarWithDrafts() {
  const [drafts] = useState(() => new DraftStore());
  return (
    <DraftsContext value={drafts}>
      <CalendarContent />
    </DraftsContext>
  );
}

/** Needs an account (docs/decisions.md, «Cosa serve l'account»); guests see the sign-in panel. */
export function CalendarPage() {
  return (
    <AccountOnly title="Boh, calendario" gate={GATES.calendar}>
      <CalendarWithDrafts />
    </AccountOnly>
  );
}
