import { type CalendarRule, type CalendarList, type CalendarRulePut, type CalendarRules, type CalendarSummary, type MealSlot, RULE_FOODS, RULE_SLOTS, type RuleFood, type RuleSlot } from "@boh/contracts";
import { ruleFor } from "@boh/domain";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Pencil } from "lucide-react";
import { type RefObject, useEffect, useId, useRef, useState } from "react";
import { Button } from "../../components/ui/Button.tsx";
import { Icon } from "../../components/ui/Icon.tsx";
import { OpenInPlace } from "../../components/ui/OpenInPlace.tsx";
import { Segmented } from "../../components/ui/Segmented.tsx";
import { Select } from "../../components/ui/Select.tsx";
import { api } from "../../lib/api.ts";
import f from "../forms.module.css";
import styles from "./calendar.module.css";
import own from "./CalendarRules.module.css";
import { calendarKeys, calendarsQuery, SLOT_LABEL } from "./data.ts";
import { noticeOf, type PanelNotice } from "./notice.ts";
import { FOOD_LABEL, ruleDay, rulePlace, ruleSentence, sameRulePlace } from "./rules.ts";

/**
 * «Regole dei pasti» (docs/algoritmi/calendario.md §14 step 10): what may be proposed in a place,
 * each rule a sentence. They are written in the settings of the calendar, and changed also from a
 * place they left empty (`ChangeRule`), with the same form.
 */

type Change = { put: CalendarRulePut } | { remove: CalendarRule };

type Saved = (change: Change, rules: CalendarRule[]) => void;
type Saving = (on: boolean) => void;

function useRuleChange(calendarId: string, onSaved: Saved, onSaving?: Saving) {
  const qc = useQueryClient();
  return useMutation({
    // Offline it says so, instead of waiting for the network with the window held open.
    networkMode: "always",
    mutationFn: (change: Change) =>
      "put" in change
        ? api<CalendarRules>(`/calendars/${calendarId}/rules`, { method: "PUT", body: change.put })
        : api<CalendarRules>(`/calendars/${calendarId}/rules/${change.remove.id}`, { method: "DELETE" }),
    onMutate: () => onSaving?.(true),
    onError: () => onSaving?.(false),
    onSuccess: ({ rules }, change) => {
      // Before the calendars are asked again: a rule taken away has no «Cambia la regola» to go back to.
      qc.setQueryData<CalendarList>(calendarKeys.list, (old) => old && { ...old, items: old.items.map((c) => (c.id === calendarId ? { ...c, rules } : c)) });
      onSaving?.(false);
      onSaved(change, rules);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: calendarKeys.all }),
  });
}

/** What may go in a place. Not a `<form>`: it also opens inside others. */
function RuleFields({ calendarId, place, rule, busy = false, onSaved, onSaving, onCancel }: { calendarId: string; place: Pick<CalendarRule, "slot" | "weekday">; rule?: CalendarRule; busy?: boolean; onSaved: Saved; onSaving?: Saving; onCancel: () => void }) {
  const [foods, setFoods] = useState<ReadonlySet<RuleFood>>(new Set(rule?.foods));
  const [missing, setMissing] = useState(false);
  const change = useRuleChange(calendarId, onSaved, onSaving);
  const waits = busy || change.isPending;
  const send = (c: Change) => !waits && change.mutate(c);
  return (
    <>
      <fieldset className={own.foods}>
        <legend>Proponi solo</legend>
        <div className={own.foodList}>
          {RULE_FOODS.map((x) => (
            <label key={x} className={f.radio}>
              <input
                type="checkbox"
                checked={foods.has(x)}
                onChange={(e) => {
                  const next = new Set(foods);
                  if (e.target.checked) next.add(x);
                  else next.delete(x);
                  setFoods(next);
                  setMissing(false);
                }}
              />
              <span>{FOOD_LABEL[x]}</span>
            </label>
          ))}
        </div>
      </fieldset>
      {missing || change.isError ? (
        <p className={f.error} role="alert">
          {missing ? "Scegli almeno una cosa." : noticeOf(change.error).text}
        </p>
      ) : null}
      <div className={`fill-rows ${own.buttons}`}>
        <Button aria-disabled={waits || undefined} onClick={() => (foods.size === 0 ? setMissing(true) : send({ put: { slot: place.slot, weekday: place.weekday, foods: RULE_FOODS.filter((x) => foods.has(x)) } }))}>
          {change.isPending ? "Salvo…" : "Salva la regola"}
        </Button>
        {rule ? (
          <Button variant="secondary" aria-disabled={waits || undefined} onClick={() => send({ remove: rule })}>
            Togli la regola
          </Button>
        ) : null}
        <Button variant="secondary" onClick={onCancel}>
          Annulla
        </Button>
      </div>
    </>
  );
}

function EditRule({ rule, ...fields }: { calendarId: string; rule: CalendarRule; busy?: boolean; onSaved: Saved; onSaving?: Saving; onCancel: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const titleId = useId();
  useEffect(() => box.current?.querySelector<HTMLElement>("input")?.focus(), []);
  return (
    <div ref={box} role="group" aria-labelledby={titleId} className={own.form}>
      <p id={titleId} className={own.title}>
        {rulePlace(rule)}
      </p>
      <RuleFields {...fields} place={rule} rule={rule} />
    </div>
  );
}

function AddRule({ calendarId, rules, onSaved, onSaving, onCancel }: { calendarId: string; rules: readonly CalendarRule[]; onSaved: Saved; onSaving: Saving; onCancel: () => void }) {
  const [slot, setSlot] = useState<RuleSlot>("dinner");
  const [weekday, setWeekday] = useState<number | null>(null);
  const name = useId();
  const same = rules.find((r) => sameRulePlace(r, { slot, weekday }));
  return (
    <>
      <Segmented wrap name={name} label="Pasto" options={RULE_SLOTS.map((value) => ({ value, label: SLOT_LABEL[value] }))} value={slot} onChange={setSlot} />
      <Select
        label="Quando"
        value={String(weekday ?? "")}
        onChange={(v) => setWeekday(v === "" ? null : Number(v))}
        options={[null, 0, 1, 2, 3, 4, 5, 6].map((d) => ({ value: String(d ?? ""), label: ruleDay(d) }))}
        className={own.when}
      />
      {same ? <p className={f.hint}>C'è già «{ruleSentence(same)}»: questa prende il suo posto.</p> : null}
      <RuleFields calendarId={calendarId} place={{ slot, weekday }} onSaved={onSaved} onSaving={onSaving} onCancel={onCancel} />
    </>
  );
}

/** The rules of the calendar on screen, in its settings (`CalendarSettings`). */
export function RulesSection({ calendar, onNotice, onSaving }: { calendar: CalendarSummary; onNotice: (n: PanelNotice | null) => void; onSaving: Saving }) {
  const [editing, setEditing] = useState<string | null>(null);
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const add = useRef<HTMLButtonElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const { rules } = calendar;
  // Missing from a server of before.
  if (!rules) return null;
  const said = (c: Change) => onNotice({ tone: "success", text: "put" in c ? `Regola salvata. ${ruleSentence(c.put)}.` : `Regola tolta: ${rulePlace(c.remove).toLowerCase()}.` });
  const close = (id: string, removed = false) => {
    setEditing(null);
    // The pencil comes back with the next render; that of a rule taken away is about to go. With
    // the form for a new one open there is no button either.
    requestAnimationFrame(() => (removed ? (add.current ?? body.current) : buttons.current.get(id))?.focus());
  };
  return (
    <section ref={body} tabIndex={-1} aria-labelledby={titleId} className={own.body}>
      <h3 id={titleId} className={own.heading}>
        Regole dei pasti
      </h3>
      <p className={f.hint}>Per le ricette proposte e «Riempi i giorni vuoti»: a mano metti quello che vuoi. La regola di un giorno vale al posto di quella di ogni giorno.</p>
      {rules.length > 0 ? (
        <ul className={own.list} aria-label="Regole dei pasti">
          {rules.map((r) => (
            <li key={r.id}>
              {editing === r.id ? (
                <EditRule
                  calendarId={calendar.id}
                  rule={r}
                  onSaving={onSaving}
                  onSaved={(c) => {
                    close(r.id, "remove" in c);
                    said(c);
                  }}
                  onCancel={() => close(r.id)}
                />
              ) : (
                <div className={own.rule}>
                  <span>{ruleSentence(r)}</span>
                  <button
                    type="button"
                    ref={(el) => {
                      if (el) buttons.current.set(r.id, el);
                      else buttons.current.delete(r.id);
                    }}
                    className={styles.iconButton}
                    aria-label={`Cambia la regola: ${rulePlace(r).toLowerCase()}`}
                    onClick={() => setEditing(r.id)}
                  >
                    <Icon as={Pencil} size={18} />
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      ) : null}
      <OpenInPlace label="Aggiungi una regola" level="h4" buttonRef={add}>
        {(done) => (
          <AddRule
            calendarId={calendar.id}
            rules={rules}
            onSaving={onSaving}
            onSaved={(c) => {
              done();
              said(c);
            }}
            onCancel={done}
          />
        )}
      </OpenInPlace>
    </section>
  );
}

/** «Cambia la regola» where a rule left a place empty: the form opens there, nothing else is lost. */
export function ChangeRule({
  calendarId,
  date,
  slot,
  when,
  busy = false,
  buttonRef,
  onSaving,
  onSaved,
}: {
  calendarId: string;
  date: string;
  slot: MealSlot;
  when?: string;
  busy?: boolean;
  buttonRef?: RefObject<HTMLButtonElement | null>;
  onSaving?: Saving;
  /** Which rule it was, and all of them as they are now. */
  onSaved: (changed: Pick<CalendarRule, "slot" | "weekday">, rules: CalendarRule[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const mine = useRef<HTMLButtonElement>(null);
  const button = buttonRef ?? mine;
  const { data } = useQuery(calendarsQuery);
  const rule = ruleFor(data?.items.find((c) => c.id === calendarId)?.rules, date, slot);
  if (!rule) return null;
  if (open) {
    const close = () => {
      setOpen(false);
      requestAnimationFrame(() => button.current?.focus());
    };
    return (
      <EditRule
        calendarId={calendarId}
        rule={rule}
        busy={busy}
        onSaving={onSaving}
        onSaved={(c, rules) => {
          setOpen(false);
          onSaved("put" in c ? c.put : c.remove, rules);
        }}
        onCancel={close}
      />
    );
  }
  return (
    <Button ref={button} variant="secondary" className="fill-narrow" aria-label={when ? `Cambia la regola per ${when}` : undefined} aria-disabled={busy || undefined} onClick={() => !busy && setOpen(true)}>
      Cambia la regola
    </Button>
  );
}
