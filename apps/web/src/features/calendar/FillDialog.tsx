import type { CalendarFillPreview, CalendarFillPreviewRequest, CalendarFillResult, CalendarRule, CalendarSummary, HouseSummary, MealSlot } from "@boh/contracts";
import { MEAL_SLOTS } from "@boh/contracts";
import { daysFrom, shoppingRangeProblem } from "@boh/domain";
import { useMutation } from "@tanstack/react-query";
import { CalendarPlus, RefreshCw, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button as AriaButton, Dialog, Heading, Modal, ModalOverlay, Tooltip, TooltipTrigger } from "react-aria-components";
import { Button } from "../../components/ui/Button.tsx";
import { DateField } from "../../components/ui/DateField.tsx";
import { Icon } from "../../components/ui/Icon.tsx";
import { BrandText } from "../../components/ui/Logo.tsx";
import { api, newIdempotencyKey } from "../../lib/api.ts";
import f from "../forms.module.css";
import { houseLabel } from "../houses/data.ts";
import { formatMinutes } from "../recipes/format.ts";
import { ChangeRule } from "./CalendarRules.tsx";
import gear from "./CalendarSettings.module.css";
import { dayTitle, SLOT_LABEL } from "./data.ts";
import { chosenRows, emptiedBy, fillDone, type FillRow, fillRow, mealsCount, regenerated } from "./fill.ts";
import own from "./fill.module.css";
import { noticeOf, type PanelNotice } from "./notice.ts";
import { defaultDays, mealWhen, needsNumbers, nothingFor } from "./shopping.ts";
import styles from "./shopping.module.css";

const RANGE_ERROR = {
  past: "Si riempie da oggi in avanti.",
  order: "L'ultimo giorno viene prima del primo.",
  too_long: "Si scelgono al massimo 14 giorni.",
} as const;

interface Props {
  calendar: CalendarSummary;
  house: HouseSummary | null;
  monday: string;
  today: string;
  /** The calendar changed: also when only someone else's meals were found there. */
  onChanged: () => void;
  /** What to say, and the days that got a meal, in order. */
  onDone: (notice: PanelNotice, days: string[]) => void;
}

const FILL = "Riempi i giorni vuoti";

/**
 * «Riempi i giorni vuoti» (docs/algoritmi/calendario.md §4.3): days and meals, then a proposal for
 * each empty place, to change or take out one by one. Nothing is saved before the last button.
 */
export function FillDays({ compact = false, ...props }: Props & { compact?: boolean }) {
  const [open, setOpen] = useState(false);
  // With proposals on screen a tap outside would throw them away: Escape and the cross remain.
  const [proposing, setProposing] = useState(false);
  // While it saves nothing closes it: how it went would be lost.
  const saving = useRef(false);
  const change = (next: boolean) => {
    setOpen(next);
    if (!next) setProposing(false);
  };
  return (
    <>
      {compact ? (
        // Wide screens: an icon beside the gear, as big as it, with its name on hover and focus.
        <TooltipTrigger delay={300} closeDelay={0}>
          <AriaButton className={gear.gear} aria-label={FILL} aria-haspopup="dialog" onPress={() => change(true)}>
            <Icon as={CalendarPlus} size={22} />
          </AriaButton>
          <Tooltip className={own.tip} placement="bottom" offset={6}>
            {FILL}
          </Tooltip>
        </TooltipTrigger>
      ) : (
        // Phones have no hover: the words stay.
        <Button variant="secondary" className={styles.onMeals} aria-haspopup="dialog" onClick={() => change(true)}>
          {FILL}
        </Button>
      )}
      <ModalOverlay className={styles.overlay} isOpen={open} onOpenChange={(next) => (next || !saving.current) && change(next)} isDismissable={!proposing}>
        <Modal className={`${styles.modal} ${own.modal}`}>
          <Dialog className={styles.dialog}>
            <Fill {...props} onProposing={setProposing} onSaving={(on) => (saving.current = on)} onClose={() => change(false)} />
          </Dialog>
        </Modal>
      </ModalOverlay>
    </>
  );
}

const placeKey = (p: { date: string; slot: MealSlot }) => `${p.date} ${p.slot}`;

function Fill({ calendar, house, monday, today, onChanged, onDone, onProposing, onSaving, onClose }: Props & { onProposing: (on: boolean) => void; onSaving: (on: boolean) => void; onClose: () => void }) {
  const initial = defaultDays(monday, today);
  const [from, setFrom] = useState(initial.from);
  const [to, setTo] = useState(initial.to);
  const [slots, setSlots] = useState<ReadonlySet<MealSlot>>(new Set(["lunch", "dinner"]));
  const [rows, setRows] = useState<FillRow[] | null>(null);
  const sent = useRef({ request: "", key: "" });
  const count = useRef<HTMLParagraphElement>(null);
  const form = useRef<HTMLFormElement>(null);

  const problem = from && to ? shoppingRangeProblem(from, to, today) : null;
  const valid = from !== "" && to !== "" && problem === null && slots.size > 0;
  const asked = { from, to, slots: MEAL_SLOTS.filter((s) => slots.has(s)) };
  const ask = (body: CalendarFillPreviewRequest) => api<CalendarFillPreview>(`/calendars/${calendar.id}/fill/preview`, { method: "POST", body });

  const propose = useMutation({ mutationFn: () => ask(asked) });
  // The callback goes with the call: after `reset` (other days or meals chosen meanwhile) or once
  // closed, a late answer is dropped.
  const start = () =>
    propose.mutate(undefined, {
      onSuccess: ({ places }) => {
        if (places.length === 0) return;
        setRows(places.map(fillRow));
        onProposing(true);
      },
    });
  // The button that was pressed is gone: the focus goes to what came in its place.
  const proposing = rows !== null;
  const before = useRef(proposing);
  useEffect(() => {
    if (before.current === proposing) return;
    before.current = proposing;
    if (proposing) count.current?.focus();
    else form.current?.querySelector<HTMLElement>("button[type=submit]")?.focus();
  }, [proposing]);

  const patch = (key: string, next: (row: FillRow) => FillRow) => setRows((all) => all && all.map((r) => (placeKey(r) === key ? next(r) : r)));

  const askAgain = (row: FillRow, anyTime: boolean, all: readonly FillRow[]) =>
    ask({
      ...asked,
      regenerate: {
        date: row.date,
        slot: row.slot,
        step: Math.min(row.step + 1, 500),
        seen: row.seen,
        // Those taken out too: they can come back, and the week must still not repeat itself.
        kept: all.flatMap((r) => (placeKey(r) !== placeKey(row) && r.suggestion && !r.taken ? [{ date: r.date, slot: r.slot, recipeId: r.suggestion.recipe.id }] : [])),
        anyTime,
      },
    });
  const again = useMutation({
    mutationFn: ({ row, anyTime }: { row: FillRow; anyTime: boolean }) => askAgain(row, anyTime, rows!),
    onSuccess: ({ places }, { row, anyTime }) => {
      patch(placeKey(row), (r) => regenerated(r, places[0], anyTime));
      if (places.length === 0) onChanged();
    },
    onError: (err, { row }) => patch(placeKey(row), (r) => ({ ...r, note: err.message })),
  });
  const searching = again.isPending ? placeKey(again.variables.row) : null;
  const regenerate = (row: FillRow, anyTime: boolean) => {
    if (!busy) again.mutate({ row, anyTime });
  };
  // A rule changed from an empty place may fill the others it had emptied too: asked one at a time,
  // because each has to know what the ones before got. The first error stops it (the limit of
  // previews, the network): that row and the ones after it get «Riprova».
  const refill = useMutation({
    mutationFn: async (emptied: FillRow[]) => {
      let all = rows!;
      let failed = false;
      for (const row of emptied) {
        const next: FillRow = failed
          ? { ...row, retry: true, note: null }
          : await askAgain(row, row.anyTime, all).then(
              ({ places }) => regenerated(row, places[0], row.anyTime),
              (err: Error) => {
                failed = true;
                return { ...row, retry: true, note: err.message };
              },
            );
        all = all.map((r) => (r === row ? next : r));
        patch(placeKey(row), () => next);
        if (next.taken) onChanged();
      }
    },
  });

  const items = chosenRows(rows ?? []);
  const numbered = valid && needsNumbers(daysFrom(from, to));
  const save = useMutation({
    mutationFn: () => {
      const body = { items };
      // One key per request: sent again as it is, after an answer lost on the way, it saves once. It goes
      // with the dialog, so the same days proposed again later are a new request.
      const request = JSON.stringify(body);
      if (sent.current.request !== request) sent.current = { request, key: newIdempotencyKey() };
      return api<CalendarFillResult>(`/calendars/${calendar.id}/fill`, { method: "POST", body, idempotencyKey: sent.current.key });
    },
    onMutate: () => onSaving(true),
    onSettled: () => onSaving(false),
    // Perhaps only the answer was lost: the calendar behind shows what is really there.
    onError: onChanged,
    onSuccess: (result) => {
      onChanged();
      onClose();
      onDone({ tone: result.created.length > 0 ? "success" : "error", text: fillDone(result, numbered) }, result.created.map((m) => m.date));
    },
  });

  const change = <T,>(set: (v: T) => void) => (v: T) => {
    propose.reset();
    set(v);
  };
  // While a rule is saved too: the places asked again start from the rows on screen.
  const [ruling, setRuling] = useState(false);
  const busy = again.isPending || refill.isPending || save.isPending || ruling;

  const head = (
    <div className={styles.head}>
      <Heading slot="title" className={styles.title}>
        <BrandText text="Boh, riempi i giorni vuoti" />
      </Heading>
      <Button variant="secondary" className={styles.close} aria-label="Chiudi" aria-disabled={save.isPending || undefined} onClick={() => !save.isPending && onClose()}>
        <Icon as={X} />
      </Button>
    </div>
  );
  const whose = house ? `Nel calendario di ${houseLabel(house.name)}` : "Nel tuo calendario";

  if (!rows) {
    return (
      <form
        ref={form}
        className={styles.form}
        onSubmit={(e) => {
          e.preventDefault();
          if (valid && !propose.isPending) start();
        }}
        noValidate
      >
        {head}
        <p className={f.hint}>{whose}: una ricetta per ogni posto vuoto. Le guardi, le cambi, e solo dopo le metti.</p>
        {calendar.rules?.length ? <p className={f.hint}>Seguiamo le regole dei pasti: si cambiano dall'ingranaggio in alto nel calendario.</p> : null}
        <div className={styles.days}>
          <DateField label="Dal giorno" value={from} onChange={change(setFrom)} min={today} invalid={problem === "past"} />
          <DateField label="Al giorno" value={to} onChange={change(setTo)} min={today} invalid={problem === "order" || problem === "too_long"} />
        </div>
        {problem ? (
          <p className={f.error} role="alert">
            {RANGE_ERROR[problem]}
          </p>
        ) : null}
        <fieldset className={own.slots}>
          <legend>Quali pasti</legend>
          <div className={own.slotList}>
            {MEAL_SLOTS.map((s) => (
              <label key={s} className={f.radio}>
                <input
                  type="checkbox"
                  checked={slots.has(s)}
                  onChange={(e) => {
                    const next = new Set(slots);
                    if (e.target.checked) next.add(s);
                    else next.delete(s);
                    change(setSlots)(next);
                  }}
                />
                <span>{SLOT_LABEL[s]}</span>
              </label>
            ))}
          </div>
        </fieldset>
        {slots.size === 0 ? (
          <p className={f.error} role="alert">
            Scegli almeno un pasto.
          </p>
        ) : null}
        {propose.isError ? (
          <p className={f.error} role="alert">
            {propose.error.message}
          </p>
        ) : null}
        <p className={styles.summary} role="status" hidden={!propose.isSuccess}>
          {propose.isSuccess ? "In questi giorni non c'è nessun posto vuoto." : ""}
        </p>
        <div className={own.foot}>
          <Button type="submit" variant="accent" aria-disabled={!valid || propose.isPending || undefined}>
            {propose.isPending ? "Cerco…" : "Proponi"}
          </Button>
          <Button variant="secondary" onClick={onClose}>
            Annulla
          </Button>
        </div>
      </form>
    );
  }

  const found = rows.filter((r) => r.suggestion).length;
  const days = [...new Set(rows.map((r) => r.date))];
  return (
    <div className={styles.form}>
      {head}
      <p ref={count} tabIndex={-1} className={own.count}>
        {found === 0 ? "Nessuna proposta per questi posti." : `${found === 1 ? "1 proposta" : `${found} proposte`}. Niente è ancora nel calendario.`}
      </p>
      {days.map((day) => (
        <section key={day} className={own.day} aria-label={dayTitle(day)}>
          <h3>{dayTitle(day)}</h3>
          <ul className={own.places}>
            {rows
              .filter((r) => r.date === day)
              .map((row) => (
                <Place
                  key={row.slot}
                  calendarId={calendar.id}
                  row={row}
                  numbered={numbered}
                  busy={busy}
                  searching={searching === placeKey(row)}
                  onAgain={(anyTime) => regenerate(row, anyTime)}
                  onRuling={setRuling}
                  onRule={(changed, rules) => refill.mutate(emptiedBy(rows, changed, rules))}
                  onToggle={() => {
                    if (!save.isPending) patch(placeKey(row), (r) => ({ ...r, off: !r.off, note: null }));
                  }}
                />
              ))}
          </ul>
        </section>
      ))}
      <div className={own.foot}>
        {save.isError ? (
          <p className={f.error} role="alert" style={{ flexBasis: "100%" }}>
            {noticeOf(save.error).text}
          </p>
        ) : null}
        <Button
          variant="accent"
          aria-disabled={busy || items.length === 0 || undefined}
          onClick={() => {
            if (!busy && items.length > 0) save.mutate();
          }}
        >
          {save.isPending ? "Metto…" : items.length === 0 ? "Metti nel calendario" : `Metti nel calendario (${mealsCount(items.length)})`}
        </Button>
        <Button
          variant="secondary"
          aria-disabled={busy || undefined}
          onClick={() => {
            if (busy) return;
            propose.reset();
            save.reset();
            setRows(null);
            onProposing(false);
          }}
        >
          Cambia giorni
        </Button>
      </div>
    </div>
  );
}

function Place({ calendarId, row, numbered, busy, searching, onAgain, onRuling, onRule, onToggle }: { calendarId: string; row: FillRow; numbered: boolean; busy: boolean; searching: boolean; onAgain: (anyTime: boolean) => void; onRuling: (on: boolean) => void; onRule: (changed: Pick<CalendarRule, "slot" | "weekday">, rules: CalendarRule[]) => void; onToggle: () => void }) {
  const when = mealWhen(row, numbered);
  const recipe = row.suggestion?.recipe;
  const minutes = recipe?.times.totalMinutes || null;
  const muted = row.off || row.taken;
  const item = useRef<HTMLLIElement>(null);
  // The button that asked may be gone with the answer.
  const asked = useRef(false);
  useEffect(() => {
    if (asked.current && !searching && document.activeElement === document.body) item.current?.focus();
    asked.current = searching;
  }, [searching]);
  return (
    <li ref={item} tabIndex={-1} className={muted ? `${own.place} ${own.off}` : own.place}>
      <div className={own.what}>
        <span className={own.slot}>{SLOT_LABEL[row.slot]}</span>
        {recipe ? <span className={own.recipe}>{recipe.title}</span> : <span>{nothingFor(row, { numbered, still: row.retry })}{row.ruleExcludes && !row.retry ? " con queste regole" : ""}.</span>}
        {recipe && !muted && (minutes !== null || row.suggestion?.reason) ? (
          <span className={own.meta}>
            {minutes !== null ? <span className="num">{formatMinutes(minutes)}</span> : null}
            {row.suggestion?.reason ? <span>{row.suggestion.reason.text}</span> : null}
          </span>
        ) : null}
        <span className={own.meta} role="status">
          {row.taken ? "Nel frattempo questo posto è stato riempito." : row.off ? "Non va nel calendario." : row.note}
        </span>
      </div>
      {row.taken ? null : recipe ? (
        <div className={own.buttons}>
          {row.off ? null : (
            <Button variant="secondary" aria-label={`Rigenera ${when}`} aria-disabled={busy || undefined} onClick={() => onAgain(row.anyTime || row.longerExist)}>
              <Icon as={RefreshCw} size={16} />
              {searching ? "Cerco…" : "Rigenera"}
            </Button>
          )}
          <Button variant="secondary" aria-label={`${row.off ? "Rimetti" : "Togli"} ${when}`} onClick={onToggle}>
            {row.off ? "Rimetti" : "Togli"}
          </Button>
        </div>
      ) : row.retry || row.longerExist || row.ruleExcludes ? (
        <div className={own.empty}>
          {row.retry ? (
            <Button variant="secondary" className="fill-narrow" aria-label={`Riprova per ${when}`} aria-disabled={busy || undefined} onClick={() => onAgain(row.anyTime)}>
              {searching ? "Cerco…" : "Riprova"}
            </Button>
          ) : row.longerExist ? (
            <Button variant="secondary" className="fill-narrow" aria-label={`Cerca anche tra quelle più lunghe per ${when}`} aria-disabled={busy || undefined} onClick={() => onAgain(true)}>
              {searching ? "Cerco…" : "Cerca anche tra quelle più lunghe"}
            </Button>
          ) : null}
          {row.ruleExcludes ? (
            <ChangeRule
              calendarId={calendarId}
              date={row.date}
              slot={row.slot}
              when={when}
              busy={busy}
              onSaving={onRuling}
              onSaved={(changed, rules) => {
                item.current?.focus();
                onRule(changed, rules);
              }}
            />
          ) : null}
        </div>
      ) : null}
    </li>
  );
}
