import { minutesFromSteps, parseStepsText } from "@boh/domain";
import { useId, useMemo, useRef, useState } from "react";
import { Button } from "../../components/ui/Button.tsx";
import { useDebounced } from "../../lib/hooks.ts";
import f from "../forms.module.css";
import styles from "./form.module.css";
import type { FormState } from "./formState.ts";
import { formatMinutes } from "./format.ts";
import { rowsToText } from "./rows.ts";
import { type Phase, proposedTotal, totalOf } from "./times.ts";

const LABELS: Record<Phase, [label: string, name: string]> = {
  prep: ["Preparazione", "la preparazione"],
  cook: ["Cottura", "la cottura"],
  rest: ["Riposo", "il riposo"],
};
const FIELDS = ["prep", "cook", "rest", "total"] as const;

/** What the server refused, on the box it is about. */
export type TimeErrors = Partial<Record<(typeof FIELDS)[number], string>>;

const inWords = (min: number) => (min === 1 ? "1 minuto" : min < 60 ? `${min} minuti` : formatMinutes(min));

/**
 * Four boxes, minutes in each. What the app can work out is a question under them, and enters
 * only with a tap: cooking and resting read in the steps, the total from the phases. Unknown
 * stays unknown, never zero (spec §7.5).
 */
export function TimesFields({ titleId, state, setState, errors }: { titleId: string; state: FormState; setState: (change: (s: FormState) => FormState) => void; errors: TimeErrors }) {
  const id = useId();
  const error = FIELDS.map((k) => errors[k]).find(Boolean);
  const fields = useRef<HTMLDivElement>(null);
  const read = useMemo(() => minutesFromSteps(parseStepsText(rowsToText(state.steps)).map((s) => s.text)), [state.steps]);
  const inSteps = { prep: null, cook: read.cookMinutes, rest: read.restMinutes };
  // Phases taken from the steps with a tap, until the person writes over them.
  const [taken, setTaken] = useState<Partial<Record<Phase, string>>>({});
  const total = totalOf(state);
  const worked = state.minutes.total === "" && total.totalMinutes !== null;
  const value = (k: Phase | "total") => (k === "total" && worked ? String(total.totalMinutes) : state.minutes[k]);
  // The button that was tapped goes away: the focus moves to the field it filled.
  const goTo = (k: Phase | "total") => fields.current?.querySelector<HTMLElement>(`[data-time="${k}"]`)?.focus();
  const write = (k: Phase | "total", v: string) =>
    setState((s) => ({ ...s, minutes: { ...s.minutes, [k]: v }, summed: k === "total" ? null : s.summed }));

  const fromSteps = (k: Phase) => taken[k] !== undefined && taken[k] === state.minutes[k];
  const current = (k: Phase) => inSteps[k] !== null && String(inSteps[k]) === state.minutes[k];
  const note = (k: Phase | "total") => (k === "total" ? (worked ? "la somma" : null) : fromSteps(k) && current(k) ? "dai passaggi" : null);
  // Also for a time taken before the steps changed: it stays as it is until the new one is taken.
  const offers = (["cook", "rest"] as const).filter((k) => inSteps[k] !== null && (state.minutes[k] === "" || (fromSteps(k) && !current(k))));
  const sum = proposedTotal(state);
  const question = sum ? `In tutto fanno ${inWords(sum.minutes)}?` : "";
  // Read out once the typing stops, not at every digit.
  const said = useDebounced(question, 1000);

  return (
    <div role="group" aria-labelledby={titleId} className={styles.timesGroup}>
      <div ref={fields} className={styles.times}>
        {FIELDS.map((k) => {
          const unit = note(k) ? `${id}-${k}-unit ${id}-${k}-note` : `${id}-${k}-unit`;
          return (
            <div key={k} className={styles.time}>
              <label htmlFor={`${id}-${k}`}>{k === "total" ? "In tutto" : LABELS[k][0]}</label>
              <div className={styles.timeValue}>
                <input
                  id={`${id}-${k}`}
                  inputMode="numeric"
                  autoComplete="off"
                  data-time={k}
                  enterKeyHint="next"
                  aria-invalid={!!errors[k] || undefined}
                  aria-describedby={errors[k] ? `${unit} ${id}-error` : unit}
                  value={value(k)}
                  onChange={(e) => {
                    if (k !== "total") setTaken((t) => ({ ...t, [k]: undefined }));
                    write(k, e.target.value.replace(/\D/g, "").slice(0, 5));
                  }}
                />
                <span id={`${id}-${k}-unit`}>min</span>
              </div>
              {/* On a line of its own: next to the number it does not fit on a phone. */}
              {note(k) ? <small id={`${id}-${k}-note`}>{note(k)}</small> : null}
            </div>
          );
        })}
      </div>
      {error ? (
        <p id={`${id}-error`} className={f.error}>
          {error}
        </p>
      ) : null}
      {offers.map((k) => (
        <p key={k} className={styles.offer}>
          Nei passaggi {LABELS[k][1]} è di {inWords(inSteps[k]!)}?
          <Button
            variant="secondary"
            aria-label={`Sì, ${formatMinutes(inSteps[k]!)} per ${LABELS[k][1]}`}
            onClick={() => {
              const v = String(inSteps[k]);
              setTaken((t) => ({ ...t, [k]: v }));
              write(k, v);
              goTo(k);
            }}
          >
            Sì, {formatMinutes(inSteps[k]!)}
          </Button>
        </p>
      ))}
      {sum ? (
        <p className={styles.offer}>
          {question}
          <Button
            variant="secondary"
            onClick={() => {
              setState((s) => ({ ...s, summed: sum.phases }));
              goTo("total");
            }}
          >
            Sì, {formatMinutes(sum.minutes)}
          </Button>
        </p>
      ) : null}
      {total.totalMinutes === null ? <p className={f.hint}>Senza totale la ricetta non esce nei filtri sul tempo.</p> : null}
      <p className="visually-hidden" role="status">
        {said === question ? said : ""}
      </p>
    </div>
  );
}
