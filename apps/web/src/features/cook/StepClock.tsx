import type { CookingTimer } from "@boh/contracts";
import { formatClock, type StepDuration } from "@boh/domain";
import { Pause, Play, RotateCcw } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "../../components/ui/Button.tsx";
import { Chip } from "../../components/ui/Controls.tsx";
import { Icon } from "../../components/ui/Icon.tsx";
import f from "../forms.module.css";
import { timerState } from "./timers.ts";
import styles from "./cook.module.css";

const R = 52;
const CIRCUMFERENCE = 2 * Math.PI * R;

/** The round face: a ring that empties as time runs, the numbers in the middle. */
function Face({ left, total, state }: { left: number; total: number; state: "idle" | "running" | "paused" | "done" }) {
  const fraction = total > 0 ? Math.min(1, Math.max(0, left / total)) : 0;
  const time = state === "done" ? "Finito!" : total > 0 ? formatClock(left) : "–:––";
  // With hours the digits get smaller, so «10:00:00» still fits inside the ring.
  const size = state === "done" ? undefined : time.length >= 8 ? "hours-long" : time.length === 7 ? "hours" : undefined;
  return (
    <div className={styles.clockFace} data-state={state}>
      <svg viewBox="0 0 120 120" aria-hidden="true" focusable="false">
        <circle className={styles.clockTrack} cx="60" cy="60" r={R} />
        {state === "idle" || state === "done" ? null : (
          <circle
            className={styles.clockRing}
            cx="60"
            cy="60"
            r={R}
            strokeDasharray={CIRCUMFERENCE}
            strokeDashoffset={CIRCUMFERENCE * (1 - fraction)}
          />
        )}
      </svg>
      <span className={styles.clockNumbers}>
        <span className={styles.clockTime} data-size={size}>
          {time}
        </span>
        <span className={styles.clockState}>
          {state === "running" ? `di ${formatClock(total)}` : state === "paused" ? "in pausa" : state === "done" ? "tempo scaduto" : total > 0 ? "pronto" : "scegli i minuti"}
        </span>
      </span>
    </div>
  );
}

/**
 * The step's timer as a round clock inside the step card (the owner, 18/12/2026: «un
 * orologio rotondo direttamente lì nella card del passaggio, avviabile, azzerabile»). The
 * model stays the same: an end instant, a remaining time when paused, kept in
 * CookingProgress (spec §16.1). One clock per step; «Azzera» takes it back to the start.
 */
export function StepClock({
  stepNumber,
  timer,
  now,
  suggestions,
  onStart,
  onPause,
  onResume,
  onReset,
  focusMinutes = false,
}: {
  /** Opened by «Aggiungi un timer»: the minutes field takes the focus. */
  focusMinutes?: boolean;
  stepNumber: number;
  timer: CookingTimer | undefined;
  now: number;
  suggestions: StepDuration[];
  onStart: (label: string, seconds: number) => void;
  onPause: () => void;
  onResume: () => void;
  onReset: () => void;
}) {
  const [picked, setPicked] = useState(0);
  const [custom, setCustom] = useState("");
  const ids = { custom: useId(), title: useId(), customError: useId() };
  const customMinutes = Number(custom.trim().replace(",", "."));
  const customGiven = custom.trim() !== "";
  const customValid = customGiven && Number.isFinite(customMinutes) && customMinutes >= 1 && customMinutes <= 600;
  // Minutes typed but not usable: nothing starts, rather than the step's own duration in silence.
  const customInvalid = customGiven && !customValid;
  const chosen: StepDuration | null = customValid
    ? { seconds: Math.round(customMinutes * 60), label: `${custom.trim()} min` }
    : customInvalid
      ? null
      : (suggestions[picked] ?? suggestions[0] ?? null);

  const live = timer ? timerState(timer, now) : null;
  const state = live?.state ?? "idle";
  const total = timer?.durationSeconds ?? chosen?.seconds ?? 0;
  const left = live?.left ?? total;

  // «Avvia» and «Azzera» swap the idle controls for the running ones and back: focus follows
  // to the control that takes the pressed one's place, instead of falling to the page.
  const refocus = useRef<"running" | "idle" | null>(null);
  const startRef = useRef<HTMLButtonElement>(null);
  const customRef = useRef<HTMLInputElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const resetRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (refocus.current === "running" && state !== "idle") (toggleRef.current ?? resetRef.current)?.focus();
    else if (refocus.current === "idle" && state === "idle") (startRef.current && !startRef.current.disabled ? startRef.current : customRef.current)?.focus();
    else return;
    refocus.current = null;
  }, [state]);

  useEffect(() => {
    if (focusMinutes) customRef.current?.focus();
  }, [focusMinutes]);

  const start = () => {
    if (!chosen) return;
    refocus.current = "running";
    onStart(`Passo ${stepNumber} · ${chosen.label}`, chosen.seconds);
  };
  const reset = () => {
    refocus.current = "idle";
    onReset();
  };

  return (
    <section className={styles.clock} aria-labelledby={ids.title} data-state={state}>
      <h3 id={ids.title} className="visually-hidden">
        Timer del passo
      </h3>
      <Face left={left} total={total} state={state} />
      <div className={styles.clockSide}>
        {/* When it ends the page's alert band says so (role="alert"): the numbers are not announced every second. */}
        {state === "idle" ? (
          <>
            {suggestions.length > 1 ? (
              <div className={styles.clockChoices} role="group" aria-label="Durata scritta nel passo">
                {suggestions.map((d, i) => (
                  <Chip
                    key={`${d.label}-${i}`}
                    pressed={!customGiven && i === picked}
                    onClick={() => {
                      setPicked(i);
                      setCustom("");
                    }}
                  >
                    {d.label}
                  </Chip>
                ))}
              </div>
            ) : null}
            <div className={styles.clockCustom}>
              <label htmlFor={ids.custom} className={styles.customLabel}>
                {suggestions.length ? "Altri minuti" : "Minuti"}
                <span className="visually-hidden"> per il timer del passo</span>
              </label>
              <input
                ref={customRef}
                id={ids.custom}
                className={f.input}
                aria-invalid={customInvalid || undefined}
                aria-describedby={customInvalid ? ids.customError : undefined}
                inputMode="decimal"
                placeholder={suggestions.length ? String(Math.round((suggestions[picked] ?? suggestions[0]!).seconds / 60)) : "es. 10"}
                value={custom}
                onChange={(e) => setCustom(e.target.value.slice(0, 5))}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    start();
                  }
                }}
              />
            </div>
            {customInvalid ? (
              <p id={ids.customError} className={f.error}>
                Da 1 a 600 minuti
              </p>
            ) : null}
            <div className={styles.clockButtons}>
              <Button ref={startRef} variant="secondary" onClick={start} disabled={!chosen}>
                <Icon as={Play} size={18} />
                Avvia
              </Button>
            </div>
          </>
        ) : (
          <div className={styles.clockButtons}>
            {state === "running" ? (
              <Button ref={toggleRef} variant="secondary" onClick={onPause}>
                <Icon as={Pause} size={18} />
                Pausa
              </Button>
            ) : state === "paused" ? (
              <Button ref={toggleRef} variant="secondary" onClick={onResume}>
                <Icon as={Play} size={18} />
                Riprendi
              </Button>
            ) : null}
            <Button ref={resetRef} variant="secondary" onClick={reset}>
              <Icon as={RotateCcw} size={18} />
              Azzera
            </Button>
          </div>
        )}
      </div>
    </section>
  );
}
