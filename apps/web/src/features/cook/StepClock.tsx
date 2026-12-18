import type { CookingTimer } from "@boh/contracts";
import { formatClock, type StepDuration } from "@boh/domain";
import { Pause, Play, RotateCcw } from "lucide-react";
import { useId, useState } from "react";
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
        <span className={styles.clockTime}>{state === "done" ? "Finito!" : total > 0 ? formatClock(left) : "–:––"}</span>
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
}: {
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
  const ids = { custom: useId(), title: useId() };
  const customMinutes = Number(custom.replace(",", "."));
  const customValid = custom.trim() !== "" && Number.isFinite(customMinutes) && customMinutes > 0 && customMinutes <= 600;
  const chosen: StepDuration | null = customValid
    ? { seconds: Math.round(customMinutes * 60), label: `${custom.trim()} min` }
    : (suggestions[picked] ?? suggestions[0] ?? null);

  const live = timer ? timerState(timer, now) : null;
  const state = live?.state ?? "idle";
  const total = timer?.durationSeconds ?? chosen?.seconds ?? 0;
  const left = live?.left ?? total;
  const start = () => chosen && onStart(`Passo ${stepNumber} · ${chosen.label}`, chosen.seconds);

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
                    pressed={!customValid && i === picked}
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
                id={ids.custom}
                className={f.input}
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
            <div className={styles.clockButtons}>
              <Button variant="secondary" onClick={start} disabled={!chosen}>
                <Icon as={Play} size={18} />
                Avvia
              </Button>
            </div>
          </>
        ) : (
          <div className={styles.clockButtons}>
            {state === "running" ? (
              <Button variant="secondary" onClick={onPause}>
                <Icon as={Pause} size={18} />
                Pausa
              </Button>
            ) : state === "paused" ? (
              <Button variant="secondary" onClick={onResume}>
                <Icon as={Play} size={18} />
                Riprendi
              </Button>
            ) : null}
            <Button variant="secondary" onClick={onReset}>
              <Icon as={RotateCcw} size={18} />
              Azzera
            </Button>
          </div>
        )}
      </div>
    </section>
  );
}
