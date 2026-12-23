import type { CalendarDays, HistoricalOption, Meal, MealOption, MealWheelDraw, MealWheelDrawResult, OptionInput, OptionResult, WheelScope } from "@boh/contracts";
import { CALENDAR_LIMITS } from "@boh/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router";
import { Button } from "../../components/ui/Button.tsx";
import { Chip } from "../../components/ui/Controls.tsx";
import { api, ApiError } from "../../lib/api.ts";
import f from "../forms.module.css";
import { authorLabel } from "../houses/data.ts";
import { calendarKeys, SLOT_LABEL, votesLabel, weekdayOf } from "./data.ts";
import { addingProblem, againstVote, canProposeAlternative, decidedLabel, leaderOf, optionsOf, optionUnavailable, roomForOptions, voterLabel, wheelFor, withdrawQuestion } from "./choice.ts";
import { DiscardedOptions } from "./DiscardedOptions.tsx";
import { useIdempotencyKey } from "./idempotency.ts";
import { MealWheel } from "./MealWheel.tsx";
import { noticeOf, type PanelNotice } from "./notice.ts";
import { OptionPicker, type PickedOption } from "./OptionPicker.tsx";
import { Panel } from "./Panel.tsx";
import { warningLines } from "./TableSection.tsx";
import { VoteDeadline } from "./VoteDeadline.tsx";
import type { useWheelShow } from "./wheel-show.ts";
import styles from "./calendar.module.css";
import own from "./options.module.css";

type Undo = { kind: "decision"; wheel: boolean; title: string; round: number; decidedVersion: number } | { kind: "withdrawn"; title: string; optionId: string; removed: boolean };

/** The decision to undo, out of the answer that made it. */
const decisionUndo = (decided: Meal, wheel: boolean): Undo | null => (decided.decided ? { kind: "decision", wheel, title: decided.title, round: decided.decided.round, decidedVersion: decided.decided.decidedVersion } : null);
/** The reader's own spin with its «Annulla»; null when it doesn't stand any more. */
const ownSpin = ({ draw, meal: now }: MealWheelDrawResult) => (draw.undone || now.decided?.round !== draw.round ? null : { drawId: draw.id, undo: decisionUndo(now, true) });

type SpinRequest = { expectedRound: number; expectedDraws: number; scope: WheelScope };
/** No answer, or none from the server that spins: it may have spun all the same. */
const unanswered = (err: unknown) => !(err instanceof ApiError) || err.status === 0 || err.status >= 500;

/**
 * The rows in the order they had when the panel opened, new ones at the end: a vote reorders them in
 * the week, but here it would move the next «Mi va» away from under the finger. The pills and the
 * numbers say who is ahead meanwhile.
 */
function useSteadyOrder(options: MealOption[], round: number): MealOption[] {
  const shown = useRef<{ round: number; ids: readonly string[] }>({ round, ids: [] });
  const before = shown.current.round === round ? shown.current.ids : [];
  const kept = before.flatMap((id) => options.filter((o) => o.id === id));
  const ordered = [...kept, ...options.filter((o) => !before.includes(o.id))];
  useEffect(() => {
    shown.current = { round, ids: ordered.map((o) => o.id) };
  });
  return ordered;
}

/**
 * The part of a meal's panel about choosing (docs/algoritmi/calendario-proposte.md §12.2, §12.3):
 * the options of a meal to be decided with «Mi va», «Scegli questa», «Ritira» and «Aggiungi
 * un'opzione»; on a decided one how it was decided; below both, «Opzioni scartate». The meal's head
 * has the title. `inline`: in the day view, where there may be several meals, so no main
 * button. One component for the two, so «Annulla» survives the choice. «Gira la ruota» opens the
 * wheel in its place, on a phone in a sheet of its own; a wheel someone else turned shows in place.
 */
export function MealChoice({ meal, wheel, wide, writable, today, inline = false, level, onNotice, onChanged, alternative }: {
  /** While its wheel turns, the meal as it was before (`useWheelShow`). */
  meal: Meal;
  wheel: Pick<ReturnType<typeof useWheelShow>, "show" | "settle" | "dismiss">;
  wide: boolean;
  writable: boolean;
  today: string;
  inline?: boolean;
  /** The heading it is, under the title of its meal: like the rows below it. */
  level: 4 | 5;
  onNotice: (n: PanelNotice | null) => void;
  onChanged: () => void;
  /** «Proponi un altro piatto» is asked under the dish (`MealPanel`): its form is drawn in `slot`. */
  alternative: { open: boolean; slot: HTMLElement | null; onClose: () => void; onProposed: () => void };
}) {
  const qc = useQueryClient();
  const headingId = useId();
  const Heading = `h${level}` as const;
  const undecided = meal.kind === "undecided";
  const options = useSteadyOrder(optionsOf(meal), meal.vote?.round ?? 0);
  const house = meal.houseId && meal.houseName ? { id: meal.houseId, name: meal.houseName } : null;
  const canAdd = writable && undecided && meal.vote?.open === true;
  const canChange = writable && !undecided && canProposeAlternative(meal, today);
  // A meal just put to be decided opens straight on what to propose (§12.4).
  const [adding, setPicking] = useState<"start" | "asked" | null>(canAdd && options.length === 0 ? "start" : null);
  const picking = undecided ? adding : alternative.open ? "asked" : null;
  const [pickMessage, setPickMessage] = useState<PanelNotice | null>(null);
  const [undo, setUndo] = useState<Undo | null>(null);
  const undoButton = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const openButton = useRef<HTMLButtonElement>(null);
  const [focusTarget, setFocusTarget] = useState<"undo" | "heading" | "open" | "spin" | null>(null);
  // «Mi va» being sent, by option: what was pressed shows at once, and each chip waits for its own answer.
  const [sending, setSending] = useState<ReadonlyMap<string, boolean>>(new Map());
  const idem = useIdempotencyKey();
  const restoreIdem = useIdempotencyKey();
  const { show, settle, dismiss } = wheel;
  // Opened by the reader. A draw that comes by itself shows without it.
  const [wheelOpen, setWheelOpen] = useState(false);
  const [wheelMessage, setWheelMessage] = useState<string | null>(null);
  const wasOpen = useRef(false);
  const wheelButton = useRef<HTMLButtonElement>(null);
  const wheelHeading = useRef<HTMLHeadingElement>(null);
  const wheelTitle = useRef<HTMLParagraphElement>(null);
  // The reader's own spin, whose «Annulla» starts when the wheel stops.
  const spun = useRef<{ drawId: string; undo: Undo | null } | null>(null);
  const spinIdem = useIdempotencyKey();
  // The reader's spin that got no answer: the wheel that turns next may be the one it asked for.
  const [lost, setLost] = useState<SpinRequest | null>(null);
  // The answer is the meal as it is now: on screen without waiting for the week to be read again.
  const putMeal = (saved: Meal) =>
    qc.setQueriesData<CalendarDays>({ queryKey: ["calendars", "days"] }, (d) => d && { ...d, days: d.days.map((day) => ({ ...day, meals: day.meals.map((m) => (m.id === saved.id ? { ...saved, readOnly: m.readOnly } : m)) })) });

  // Focus moves after what it goes to is on screen; what was pressed is gone by then.
  useEffect(() => {
    if (!focusTarget) return;
    const el = focusTarget === "undo" ? undoButton.current : focusTarget === "open" ? openButton.current : focusTarget === "spin" ? wheelButton.current : null;
    // With the result of the wheel on screen the focus stays with it: its sheet is over the rest.
    (el ?? wheelTitle.current ?? heading.current)?.focus();
    setFocusTarget(null);
  }, [focusTarget]);

  // «Annulla» stays 10 seconds; the server takes it for 10 minutes, for a slow network.
  useEffect(() => {
    if (!undo) return;
    const t = setTimeout(() => {
      if (document.activeElement === undoButton.current) setFocusTarget("heading");
      setUndo(null);
    }, CALENDAR_LIMITS.undoSeconds * 1000);
    return () => clearTimeout(t);
  }, [undo]);

  // The sheet belongs to one state of the meal: decided or reopened by someone else, it closes.
  // What had the focus may go with it, as a «Mi va» pressed after the deadline: it moves to the heading.
  const wasUndecided = useRef(undecided);
  const focusInside = useRef(false);
  useEffect(() => {
    if (wasUndecided.current === undecided) return;
    wasUndecided.current = undecided;
    setPicking(null);
    setPickMessage(null);
    // The wheel that decided stays with its result; otherwise what it was for is over.
    if (show) return;
    setWheelOpen(false);
    setWheelMessage(null);
    if (focusInside.current && document.activeElement === document.body) setFocusTarget((t) => t ?? "heading");
  }, [undecided, show]);
  // Undone and decided otherwise between two readings: nothing is left of the wheel that was open.
  useEffect(() => {
    if (!wheelOpen || show || undecided) return;
    setWheelOpen(false);
    if (focusInside.current && document.activeElement === document.body) setFocusTarget((t) => t ?? "heading");
  }, [wheelOpen, show, undecided]);

  const propose = useMutation({
    mutationFn: async ({ option, share }: { option: OptionInput; title: string; share: boolean }): Promise<{ created: boolean }> => {
      // Sharing twice changes nothing, so a retry after a network error is safe.
      if (share && house && option.kind === "recipe") {
        await api(`/houses/${encodeURIComponent(house.id)}/recipe-shares/${encodeURIComponent(option.recipeId)}`, { method: "PUT" });
        void qc.invalidateQueries({ queryKey: calendarKeys.shares(house.id) });
      }
      if (undecided) return api<OptionResult>(`/meals/${meal.id}/options`, { method: "POST", body: { option }, idempotencyKey: idem.keyFor({ option }) });
      const body = { expectedVersion: meal.version, option };
      await api<Meal>(`/meals/${meal.id}/alternatives`, { method: "POST", body, idempotencyKey: idem.keyFor(body) });
      return { created: true };
    },
    onSuccess: ({ created }, { title }) => {
      idem.done();
      setUndo(null);
      if (!undecided) {
        setPickMessage(null);
        onNotice({ tone: "success", text: house ? `Hai proposto ${title}: ora il pasto è da decidere.` : `Aggiunta: ${title}. Ora il pasto è da decidere.` });
        alternative.onProposed();
        return;
      }
      const said: PanelNotice = { tone: "success", text: created ? `Aggiunta: ${title}.` : `C'era già: ${title}.${house ? " L'hai votata." : ""}` };
      if (picking) setPickMessage(said);
      else onNotice(said);
    },
    onError: (err) => (picking ? setPickMessage(noticeOf(err)) : onNotice(noticeOf(err))),
    onSettled: onChanged,
  });

  // One after the other: each may find the choice closed or no more room, and what went in stays.
  const proposeAll = useMutation({
    mutationFn: async (recipes: Array<{ id: string; title: string }>) => {
      const added: string[] = [];
      for (const r of recipes) {
        try {
          const option: OptionInput = { kind: "recipe", recipeId: r.id };
          await api<OptionResult>(`/meals/${meal.id}/options`, { method: "POST", body: { option } });
          added.push(r.title);
        } catch (error) {
          return { added, error };
        }
      }
      return { added, error: null };
    },
    onSuccess: ({ added, error }) => {
      setUndo(null);
      const said = added.length === 0 ? "" : added.length === 1 ? `Aggiunta: ${added[0]}.` : `Aggiunte: ${added.join(", ")}.`;
      setPickMessage(error ? { tone: "error", text: `${said} ${noticeOf(error).text}`.trim() } : { tone: "success", text: said });
    },
    onSettled: onChanged,
  });

  const vote = useMutation({
    mutationFn: ({ option, approve }: { option: MealOption; approve: boolean }) => api<Meal>(`/meals/${meal.id}/options/${option.id}/vote`, { method: "PUT", body: { approve } }),
    onMutate: ({ option, approve }) => setSending((s) => new Map(s).set(option.id, approve)),
    onSuccess: (saved) => {
      onNotice(null);
      putMeal(saved);
    },
    onError: (err) => onNotice(noticeOf(err)),
    onSettled: (_, __, { option }) => {
      setSending((s) => new Map([...s].filter(([id]) => id !== option.id)));
      onChanged();
    },
  });

  const choose = useMutation({
    mutationFn: (option: MealOption) => api<Meal>(`/meals/${meal.id}/decision`, { method: "POST", body: { optionId: option.id, expectedRound: meal.vote!.round } }),
    onSuccess: (decided) => {
      onNotice(null);
      if (!decided.decided) return;
      setUndo(decisionUndo(decided, false));
      setFocusTarget("undo");
    },
    onError: (err) => onNotice(noticeOf(err)),
    onSettled: onChanged,
  });

  const sendSpin = (body: SpinRequest) => api<MealWheelDrawResult>(`/meals/${meal.id}/wheel/draws`, { method: "POST", body, idempotencyKey: spinIdem.keyFor(body) });
  const spin = useMutation({
    mutationFn: sendSpin,
    onMutate: () => {
      setLost(null);
      setWheelMessage(null);
      setUndo(null);
    },
    onSuccess: (result) => {
      spinIdem.done();
      onNotice(null);
      spun.current = ownSpin(result);
      // Sent again after an answer that got lost, and taken back by someone meanwhile.
      if (result.draw.undone) {
        if (result.meal.kind === "undecided") setWheelMessage("La ruota è già stata girata e annullata: riguarda le opzioni e girala di nuovo.");
        else {
          // Someone decided the meal otherwise after taking the spin back: the wheel has nothing left to say.
          setWheelOpen(false);
          // What was pressed (the wheel's own button) goes with the sheet: the heading takes the focus.
          setFocusTarget("heading");
          onNotice({ tone: "error", text: "La ruota è già stata girata e annullata, e il pasto è stato deciso in un altro modo: ecco com'è adesso." });
        }
      }
      putMeal(result.meal);
    },
    onError: (err, body) => {
      if (unanswered(err)) setLost(body);
      const { draw, meal: now } = (err instanceof ApiError ? err.details : {}) as { draw?: MealWheelDraw; meal?: Meal };
      // The server says it better than the usual «appena cambiato».
      const text = err instanceof ApiError && err.code === "VERSION_CONFLICT" ? err.message : noticeOf(err).text;
      if (now) putMeal(now);
      // Someone else spun a moment before: that wheel turns here too, and is the answer.
      if (draw && !draw.undone && now?.kind !== "undecided") return;
      if (!now || now.kind === "undecided") return setWheelMessage(text);
      setWheelOpen(false);
      onNotice({ tone: "error", text });
    },
    onSettled: onChanged,
  });
  // Whose draw it is, only the server knows. Asked with the same key it never spins again: it gives
  // the reader's own draw, or refuses with someone else's.
  const claim = useMutation({
    mutationFn: sendSpin,
    retry: (failures, err) => failures < 3 && unanswered(err),
    onSuccess: (result) => {
      spinIdem.done();
      const mine = ownSpin(result);
      spun.current = mine;
      // Still turning, its «Annulla» starts when it stops; otherwise now.
      if (mine?.undo && !(show && !show.settled && show.draw.id === mine.drawId)) setUndo(mine.undo);
    },
  });
  const { mutate: claimSpin } = claim;
  useEffect(() => {
    if (!show || !lost) return;
    setLost(null);
    claimSpin(lost);
  }, [show, lost, claimSpin]);
  // The wheel that turns is the answer: «Non salvato» was not true, and must not come back after it.
  useEffect(() => {
    if (show && wheelMessage) setWheelMessage(null);
  }, [show, wheelMessage]);

  const withdraw = useMutation({
    mutationFn: (option: MealOption) => api(`/meals/${meal.id}/options/${option.id}`, { method: "DELETE" }),
    onSuccess: (_, option) => {
      onNotice(null);
      setUndo({ kind: "withdrawn", title: option.title, optionId: option.id, removed: !option.mine });
      setFocusTarget("undo");
    },
    onError: (err) => onNotice(noticeOf(err)),
    onSettled: onChanged,
  });

  const takeBack = useMutation({
    mutationFn: (u: Undo) =>
      u.kind === "decision"
        ? api(`/meals/${meal.id}/decision?round=${u.round}&decidedVersion=${u.decidedVersion}`, { method: "DELETE" })
        : api(`/meals/${meal.id}/options/${u.optionId}/restore`, { method: "POST", idempotencyKey: restoreIdem.keyFor(u) }),
    onSuccess: (_, u) => {
      restoreIdem.done();
      onNotice({ tone: "success", text: u.kind === "decision" ? (house ? "Scelta annullata: si torna a votare." : "Scelta annullata: il pasto è di nuovo da decidere.") : `Di nuovo tra le opzioni: ${u.title}.` });
    },
    // The server says it better than the usual «appena cambiato»: too late, or changed after the choice.
    onError: (err) => onNotice(err instanceof ApiError && err.code === "VERSION_CONFLICT" ? { tone: "error", text: err.message } : noticeOf(err)),
    onSettled: () => {
      setUndo(null);
      setWheelOpen(false);
      dismiss();
      setFocusTarget("heading");
      onChanged();
    },
  });

  const busy = propose.isPending || proposeAll.isPending || choose.isPending || withdraw.isPending || takeBack.isPending || spin.isPending;
  const blocked = undecided ? addingProblem(meal) : null;
  // «Scegli Risotto alla zucca»: the one ahead, or the only one there is (§12.2). On a tie nothing is suggested.
  const main = leaderOf(meal) ?? (options.length === 1 && options[0]!.selectable ? options[0]! : null);
  const canVote = canAdd && house !== null && options.some((o) => o.votes);
  const spins = writable ? wheelFor(meal) : "none";
  const inWheel = show !== null || (wheelOpen && undecided);
  // The wheel is its own sheet only for who asked for it, on a phone: nobody else's page is covered.
  const sheet = inWheel && wheelOpen && !wide;
  const onSettled = () => {
    if (show && spun.current?.drawId === show.draw.id) setUndo(spun.current.undo);
    settle();
  };
  const closeWheel = useCallback(() => {
    // Closed while it turns, the result is told at once, with its «Annulla».
    const mine = show && !show.settled && spun.current?.drawId === show.draw.id ? spun.current.undo : null;
    if (mine) setUndo(mine);
    setWheelOpen(false);
    setWheelMessage(null);
    dismiss();
    setFocusTarget(mine || (show && undo) ? "undo" : show ? "heading" : "spin");
  }, [show, undo, dismiss]);
  // In its place, the heading takes the focus of the button that opened it; the sheet does it by itself.
  useEffect(() => {
    const opened = wheelOpen && !wasOpen.current;
    wasOpen.current = wheelOpen;
    if (opened && wide) wheelHeading.current?.focus();
  }, [wheelOpen, wide]);
  const repropose = (o: HistoricalOption) => propose.mutate({ option: { kind: "again", optionId: o.id }, title: o.title, share: false });
  const openPicker = () => {
    setPickMessage(null);
    setPicking("asked");
  };
  const closePicker = () => {
    setPickMessage(null);
    if (!undecided) return alternative.onClose();
    setPicking(null);
    setFocusTarget("open");
  };
  const onPick = ({ option, title, share }: PickedOption, done: () => void) => {
    setPickMessage(null);
    propose.mutate({ option, title, share }, { onSuccess: done });
  };

  const picker =
    (canAdd || canChange) && picking ? (
      <OptionPicker
        mode={undecided ? "option" : "alternative"}
        place={{ calendarId: meal.calendarId, date: meal.date, slot: meal.slot, mealId: meal.id }}
        house={house}
        title={undecided ? "Aggiungi un'opzione" : house ? "Proponi un altro piatto" : "Aggiungi un'alternativa"}
        level={level}
        open={options}
        room={roomForOptions(meal)}
        message={pickMessage}
        busy={busy}
        blocked={blocked}
        focusTitle={picking === "asked"}
        onPick={onPick}
        onPickAll={(recipes, done) => {
          setPickMessage(null);
          proposeAll.mutate(recipes, { onSuccess: done });
        }}
        onClose={closePicker}
      />
    ) : null;
  const asked = !undecided && picker && alternative.slot ? createPortal(picker, alternative.slot) : null;
  if (!undecided && !undo && !meal.decided && !meal.discardedCount && !meal.wheel && !inWheel) return asked;

  const wheelName = `La ruota per ${weekdayOf(meal.date)} ${SLOT_LABEL[meal.slot].toLowerCase()}`;
  const wheelView = inWheel ? (
    <MealWheel
      meal={meal}
      show={show}
      asked={wheelOpen}
      full={sheet}
      spinning={spin.isPending}
      message={show ? null : wheelMessage}
      undoing={takeBack.isPending}
      onSpin={(scope) => spin.mutate({ expectedRound: meal.vote!.round, expectedDraws: meal.wheel?.draws ?? 0, scope })}
      onSettled={onSettled}
      onUndo={undo?.kind === "decision" && undo.wheel ? () => takeBack.mutate(undo) : null}
      onClose={closeWheel}
      undoRef={undoButton}
      titleRef={wheelTitle}
    />
  ) : null;
  if (inWheel && !sheet) {
    return (
      <section className={own.choice} aria-labelledby={headingId} onFocus={() => (focusInside.current = true)} onBlur={() => (focusInside.current = false)}>
        <Heading id={headingId} ref={wheelHeading} tabIndex={-1} className={own.wheelHeading}>
          {wheelName}
        </Heading>
        {wheelView}
      </section>
    );
  }

  return (
    <section className={own.choice} aria-labelledby={headingId} onFocus={() => (focusInside.current = true)} onBlur={() => (focusInside.current = false)}>
      <Heading id={headingId} ref={heading} tabIndex={-1} className="visually-hidden">
        {undecided ? "Opzioni" : meal.decided ? "Come è stato deciso" : "Alternative"}
      </Heading>
      {undo && !sheet ? (
        <div className={own.undo}>
          <p role="status">
            {undo.kind === "decision" ? (undo.wheel ? "Ha deciso la ruota" : "Hai scelto") : undo.removed ? "Hai tolto" : "Hai ritirato"}: {undo.title}.
          </p>
          <Button ref={undoButton} variant="secondary" onClick={() => takeBack.mutate(undo)} disabled={takeBack.isPending}>
            Annulla
          </Button>
        </div>
      ) : null}
      {undecided ? <VoteDeadline meal={meal} canChange={canAdd} onNotice={onNotice} onChanged={onChanged} /> : null}
      {!undecided && meal.decided ? <p className={f.hint}>{decidedLabel(meal.decided)}</p> : null}

      {canVote && options.length > 1 ? <p className={f.hint}>Tocca «Mi va» su tutte quelle che ti vanno bene.</p> : null}
      {undecided ? (
        options.length > 0 ? (
          <ul className={own.list} aria-label={`Opzioni (${options.length})`}>
            {options.map((o) => (
              <OptionRow
                key={o.id}
                meal={meal}
                option={o}
                busy={busy}
                sending={sending.get(o.id)}
                onVote={canVote && o.votes ? (approve) => vote.mutate({ option: o, approve }) : null}
                // The only one there is has the full button below. The one ahead keeps its own too:
                // a vote that changes who is ahead must not add or take away lines above the finger.
                onChoose={writable && (o.id !== main?.id || (house !== null && options.length > 1)) ? () => choose.mutate(o) : null}
                onWithdraw={writable && (o.canWithdraw || o.canRemove) ? () => withdraw.mutate(o) : null}
              />
            ))}
          </ul>
        ) : (
          <p className={f.hint}>{canAdd ? "Nessuna opzione: proponi qualcosa." : "Nessuna opzione."}</p>
        )
      ) : null}
      {writable && undecided && meal.vote?.open === false && !meal.vote.closing ? (
        <p className={f.hint}>
          Il giorno è passato: {house ? "non si vota più" : "non si propone più"}.{options.length > 0 ? (house ? " Scegliete cosa avete mangiato." : " Scegli cosa hai mangiato.") : ""}
        </p>
      ) : null}

      {undecided ? picker : asked}
      <div className={`${styles.actionRow} fill-rows`}>
        {writable && undecided && main ? (
          <Button variant={inline ? "secondary" : "primary"} onClick={() => choose.mutate(main)} disabled={busy}>
            Scegli {main.title}
          </Button>
        ) : null}
        {spins === "ready" ? (
          <Button ref={wheelButton} variant={main || inline ? "secondary" : "primary"} onClick={() => setWheelOpen(true)} disabled={busy}>
            Gira la ruota
          </Button>
        ) : null}
        {canAdd && !picking ? (
          <Button ref={openButton} variant={options.length === 0 && !inline ? "primary" : "secondary"} onClick={openPicker} disabled={blocked !== null}>
            Aggiungi un'opzione
          </Button>
        ) : null}
      </div>
      {spins === "limit" ? <p className={f.hint}>Basta ruota per questo pasto: {house ? "sceglietene" : "scegline"} una.</p> : null}
      {canAdd && !picking && blocked ? <p className={f.hint}>{blocked}</p> : null}
      {!meal.readOnly ? <DiscardedOptions meal={meal} today={today} canRepropose={(canAdd && !blocked) || canChange} busy={busy} onRepropose={repropose} /> : null}
      {sheet
        ? createPortal(
            <Panel full wide={false} title={wheelName} onClose={closeWheel}>
              {wheelView}
            </Panel>,
            document.body,
          )
        : null}
    </section>
  );
}

/**
 * One option (§12.2): its title, what to know about it, who proposed it, «Mi va» with who said it,
 * and the actions as links. Choosing against the vote and withdrawing what others voted for ask
 * first, in the row.
 */
function OptionRow({ meal, option: o, busy, sending, onVote, onChoose, onWithdraw }: {
  meal: Meal;
  option: MealOption;
  busy: boolean;
  /** The «Mi va» just pressed and not answered yet. */
  sending: boolean | undefined;
  onVote: ((approve: boolean) => void) | null;
  onChoose: (() => void) | null;
  onWithdraw: (() => void) | null;
}) {
  const [asking, setAsking] = useState<"choose" | "withdraw" | null>(null);
  const warnings = warningLines({ ...meal, warning: o.warning });
  const withdraw = o.mine ? "Ritira" : "Togli";
  const against = onChoose && o.selectable ? againstVote(meal, o) : null;
  const supported = onWithdraw ? withdrawQuestion(o) : null;
  // The votes may change while it asks: with nothing left to ask, the question goes.
  const question = asking === "choose" ? against : asking === "withdraw" ? supported : null;
  const toggle = (what: "choose" | "withdraw") => setAsking((a) => (a === what ? null : what));
  const chooseButton = useRef<HTMLButtonElement>(null);
  const withdrawButton = useRef<HTMLButtonElement>(null);
  // Answered, the question goes with the focus in it: back to the button that asked.
  const answered = () => {
    (asking === "choose" ? chooseButton : withdrawButton).current?.focus();
    setAsking(null);
  };
  const count = o.votes?.count ?? 0;
  const voters = o.votes?.voters ?? [];
  return (
    <li className={own.option}>
      <div className={own.optionHead}>
        <div className={own.optionText}>
          {o.recipe?.available && o.recipe.id ? (
            <Link to={`/ricette/${o.recipe.id}${o.recipe.slug ? `/${o.recipe.slug}` : ""}`} className={`${styles.textLink} ${own.optionTitle} ${own.optionLink}`}>
              {o.title}
            </Link>
          ) : (
            <span className={own.optionTitle}>{o.title}</span>
          )}
          <p className={own.optionMeta}>
            {o.standing === "leading" ? <span className={own.pill}>In testa</span> : o.standing === "tied" ? <span className={own.pill}>Pari</span> : null}
            {o.wasMeal ? <span>C'era già</span> : null}
            {o.kind === "free" ? <span>Non nella spesa</span> : null}
            {o.proposedBy ? <span>{o.mine ? "Proposta da te" : `Proposta da ${authorLabel(o.proposedBy)}`}</span> : null}
          </p>
        </div>
        {onVote ? (
          <Chip pressed={sending ?? o.votes?.mine ?? false} pending={sending !== undefined} label={`Mi va: ${o.title}, ${count === 0 ? "nessun voto" : votesLabel(count)}`} onClick={() => onVote(!o.votes?.mine)}>
            Mi va{count > 0 ? <span className="num">{count}</span> : null}
          </Chip>
        ) : null}
      </div>
      {/* Always there in a house, so the first «Mi va» doesn't push the rows below down. */}
      {o.votes ? (
        <p className={own.optionMeta}>
          {voters.length === 0 ? <span>Nessun voto</span> : onVote ? null : <span className="num">{count === 0 ? "Nessun voto" : votesLabel(count)}</span>}
          {voters.length > 0 ? <span>Mi va: {voters.map(voterLabel).join(", ")}</span> : null}
        </p>
      ) : null}
      {o.selectable ? null : (
        <p className={styles.warn}>{optionUnavailable(o)}: non si può scegliere.</p>
      )}
      {warnings.map((w) => (
        <p key={w} className={styles.warn}>
          {w}
        </p>
      ))}
      {(onChoose && o.selectable) || onWithdraw ? (
        <div className={own.optionActions}>
          {onChoose && o.selectable ? (
            <Button ref={chooseButton} variant="secondary" className={styles.rowButton} aria-label={`Scegli questa: ${o.title}`} aria-expanded={against ? asking === "choose" : undefined} onClick={against ? () => toggle("choose") : onChoose} disabled={busy}>
              Scegli questa
            </Button>
          ) : null}
          {onWithdraw ? (
            <Button ref={withdrawButton} variant="quiet" className={`${styles.rowButton} ${own.optionAction}`} aria-label={`${withdraw}: ${o.title}`} aria-expanded={supported ? asking === "withdraw" : undefined} onClick={supported ? () => toggle("withdraw") : onWithdraw} disabled={busy}>
              {withdraw}
            </Button>
          ) : null}
        </div>
      ) : null}
      {question ? (
        <div className={styles.commentConfirm} role="group" aria-label={asking === "choose" ? "Scegliere contro il voto" : `${withdraw} un'opzione votata`}>
          <p className={styles.readOnlyLine} role="status">
            {question}
          </p>
          <div className={`${styles.actionRow} fill-rows`}>
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => {
                answered();
                (asking === "choose" ? onChoose : onWithdraw)?.();
              }}
            >
              {asking === "choose" ? "Scegli lo stesso" : `${withdraw} lo stesso`}
            </Button>
            <Button variant="secondary" onClick={answered}>
              Lascia stare
            </Button>
          </div>
        </div>
      ) : null}
    </li>
  );
}
