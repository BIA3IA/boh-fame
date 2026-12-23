import type { CookingTimer } from "@boh/contracts";
import { formatClock, type StepDuration } from "@boh/domain";
import { Pause, Play, RotateCcw } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "../../components/ui/Button.tsx";
import { Chip } from "../../components/ui/Controls.tsx";
import { Icon } from "../../components/ui/Icon.tsx";
import { Segmented } from "../../components/ui/Segmented.tsx";
import f from "../forms.module.css";
import { timerState } from "./timers.ts";
import styles from "./cook.module.css";

const R = 52;
const CIRCUMFERENCE = 2 * Math.PI * R;

/** One tap for a step with no duration of its own; anything else goes in «Altri minuti». */
const QUICK_MINUTES = ["5", "10", "15", "20", "30"].map((value) => ({ value, label: value }));

type ClockState = "idle" | "running" | "paused" | "done";

const leftFraction = (left: number, total: number) => (total > 0 ? Math.min(1, Math.max(0, left / total)) : 0);

/** The numbers, inside a ring that empties on a phone; on a wider screen `Bar` takes the ring's place. */
function Face({ left, total, state }: { left: number; total: number; state: ClockState }) {
  const fraction = leftFraction(left, total);
  // Minutes typed but not usable: no time to show, which is not «0:00».
  const time = state === "done" ? "Finito!" : total > 0 ? formatClock(left) : "–:––";
  // With hours the digits get smaller, so «10:00:00» still fits inside the ring.
  const size = state === "done" ? undefined : time.length >= 8 ? "hours-long" : time.length === 7 ? "hours" : undefined;
  return (
    <div className={styles.clockFace} data-state={state}>
      <svg viewBox="0 0 120 120" aria-hidden="true" focusable="false">
        <circle className={styles.clockTrack} cx="60" cy="60" r={R} />
        {state === "done" ? null : (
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

/** Wider screens: a bar that fills with orange and purple stripes, moving like a barber's pole while time runs. */
function Bar({ left, total, state }: { left: number; total: number; state: ClockState }) {
  const passed = state === "idle" ? 0 : state === "done" ? 1 : 1 - leftFraction(left, total);
  return (
    <div className={styles.clockBar} data-state={state} aria-hidden="true">
      <div className={styles.clockFill} style={{ transform: `translateX(${(passed - 1) * 100}%)` }}>
        <span className={styles.clockStripes} />
      </div>
    </div>
  );
}

/**
 * The step's timer as a round clock inside the step card (the owner, 18/12/2026: «un
 * orologio rotondo direttamente lì nella card del passaggio, avviabile, azzerabile»). The
 * model stays the same: an end instant, a remaining time when paused, kept in
 * CookingProgress (spec §16.1). One clock per step; «Azzera» takes it back to the start.
 * A step with no duration has no empty clock: first the minutes, then the time.
 * From 641 px the ring is a bar across the card (the owner, 23/12/2026).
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
  /** Opened by «Aggiungi un timer»: the first of the quick minutes takes the focus (no keyboard over them on a phone). */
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
  const [quick, setQuick] = useState<string | null>(null);
  const [custom, setCustom] = useState("");
  const ids = { custom: useId(), title: useId(), customError: useId() };
  const customMinutes = Number(custom.trim().replace(",", "."));
  const customGiven = custom.trim() !== "";
  const picking = suggestions.length === 0;
  const customValid = customGiven && Number.isFinite(customMinutes) && customMinutes >= 1 && customMinutes <= 600;
  // Minutes typed but not usable: nothing starts, rather than the step's own duration in silence.
  const customInvalid = customGiven && !customValid;
  const chosen: StepDuration | null = customValid
    ? { seconds: Math.round(customMinutes * 60), label: `${custom.trim()} min` }
    : customInvalid
      ? null
      : picking
        ? quick !== null
          ? { seconds: Number(quick) * 60, label: `${quick} min` }
          : null
        : (suggestions[picked] ?? suggestions[0]!);

  const live = timer ? timerState(timer, now) : null;
  const state = live?.state ?? "idle";
  const total = timer?.durationSeconds ?? chosen?.seconds ?? 0;
  const left = live?.left ?? total;

  // «Avvia» and «Azzera» swap the idle controls for the running ones and back: focus follows
  // to the control that takes the pressed one's place, instead of falling to the page.
  const refocus = useRef<"running" | "idle" | null>(null);
  const startRef = useRef<HTMLButtonElement>(null);
  const quickRef = useRef<HTMLDivElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const resetRef = useRef<HTMLButtonElement>(null);
  // «Avvia» when there is a time to start, otherwise the first of the quick minutes.
  const focusIdle = () => (startRef.current && !startRef.current.disabled ? startRef.current : quickRef.current?.querySelector("button"))?.focus();
  useEffect(() => {
    if (refocus.current === "running" && state !== "idle") (toggleRef.current ?? resetRef.current)?.focus();
    else if (refocus.current === "idle" && state === "idle") focusIdle();
    else return;
    refocus.current = null;
  }, [state]);

  useEffect(() => {
    if (focusMinutes) focusIdle();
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

  const field = (
    <div className={styles.clockCustom}>
      <label htmlFor={ids.custom} className={styles.customLabel}>
        Altri minuti<span className="visually-hidden"> per il timer del passo</span>
      </label>
      <input
        id={ids.custom}
        className={f.input}
        aria-invalid={customInvalid || undefined}
        aria-describedby={customInvalid ? ids.customError : undefined}
        inputMode="decimal"
        placeholder="es. 12"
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
  );
  const error = customInvalid ? (
    <p id={ids.customError} className={f.error}>
      Da 1 a 600 minuti
    </p>
  ) : null;
  const startButton = (
    <Button ref={startRef} variant="secondary" onClick={start} disabled={!chosen}>
      <Icon as={Play} size={18} />
      Avvia
    </Button>
  );

  return (
    <section className={styles.clock} aria-labelledby={ids.title} data-state={state}>
      <h3 id={ids.title} className="visually-hidden">
        Timer del passo
      </h3>
      {/* When it ends the page's alert band says so (role="alert"): the numbers are not announced every second. */}
      {state === "idle" && picking ? (
        <div className={styles.clockPick}>
          <div ref={quickRef} className={styles.clockQuick}>
            <span className={styles.customLabel} aria-hidden="true">
              Quanti minuti?
            </span>
            <Segmented
              label="Quanti minuti?"
              options={QUICK_MINUTES}
              value={customGiven ? null : quick}
              onChange={(minutes) => {
                setQuick(minutes);
                setCustom("");
              }}
              fill
            />
          </div>
          {field}
          {startButton}
          {error}
        </div>
      ) : (
        <>
          <Face left={left} total={total} state={state} />
          <div className={styles.clockSide}>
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
                {field}
                {error}
                {startButton}
              </>
            ) : (
              <>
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
              </>
            )}
          </div>
          <Bar left={left} total={total} state={state} />
        </>
      )}
    </section>
  );
}
