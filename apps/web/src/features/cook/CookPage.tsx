import type { CookingProgress, CookingTimer, RecipeDetail } from "@boh/contracts";
import { D, formatClock, scaleFactor, stepTimers } from "@boh/domain";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, ArrowRight, type LucideIcon, Monitor, MonitorOff, Pause, Play, RotateCcw, Square, Timer, Volume2, VolumeX } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { Button, ButtonAnchor } from "../../components/ui/Button.tsx";
import { Icon } from "../../components/ui/Icon.tsx";
import { ConnectionBanner } from "../../components/ui/Controls.tsx";
import { Disclosure } from "../../components/ui/Disclosure.tsx";
import { ErrorState, Loading } from "../../components/ui/Status.tsx";
import { api, ApiError } from "../../lib/api.ts";
import { meQuery, progressQuery, recipeQuery } from "../../lib/queries.ts";
import { NotFoundPage } from "../misc/NotFoundPage.tsx";
import { type IngredientChoices, IngredientList } from "../recipes/IngredientList.tsx";
import f from "../forms.module.css";
import { CookedPanel } from "./CookedPanel.tsx";
import { inputFor } from "./input.ts";
import { useBeep, useWakeLock } from "./device.ts";
import { StepClock } from "./StepClock.tsx";
import { pauseTimer, resumeTimer, startTimer, timerState, useNow } from "./timers.ts";
import { useStepVoice } from "./voice.ts";
import styles from "./cook.module.css";

interface Progress {
  stepIndex: number;
  timers: CookingTimer[];
}

const localKey = (versionId: string) => `bohfame.cook.${versionId}`;

function readLocal(versionId: string): Progress | null {
  try {
    const raw = window.sessionStorage.getItem(localKey(versionId));
    return raw ? (JSON.parse(raw) as Progress) : null;
  } catch {
    return null;
  }
}

/**
 * Progress per revision (spec §16.1): on the server when there is a session,
 * otherwise in this tab. A new revision starts from its own first step.
 */
function useProgress(versionId: string, stepCount: number) {
  const remote = useQuery(progressQuery(versionId));
  const [progress, setProgress] = useState<Progress | null>(null);
  useEffect(() => {
    if (remote.isPending || progress) return;
    const base: Progress = remote.data ? { stepIndex: remote.data.stepIndex, timers: remote.data.timers } : (readLocal(versionId) ?? { stepIndex: 0, timers: [] });
    setProgress({ ...base, stepIndex: Math.min(base.stepIndex, Math.max(stepCount, 1) - 1) });
  }, [remote.isPending, remote.data, progress, versionId, stepCount]);

  const hasSession = remote.data !== null && remote.data !== undefined;
  const last = useRef<string | null>(null);
  useEffect(() => {
    if (!progress) return;
    const json = JSON.stringify(progress);
    if (json === last.current) return;
    const first = last.current === null;
    last.current = json;
    if (first) return;
    try {
      window.sessionStorage.setItem(localKey(versionId), json);
    } catch {
      /* memory only */
    }
    if (!hasSession) return;
    const t = window.setTimeout(() => {
      void api<CookingProgress>(`/cooking-progress/${versionId}`, { method: "PUT", body: progress }).catch(() => {
        /* the tab copy is enough until the next change */
      });
    }, 600);
    return () => window.clearTimeout(t);
  }, [progress, hasSession, versionId]);

  return [progress, setProgress] as const;
}

/**
 * Timers of the other steps, still running while you read on: a short row each, with the
 * way back to their step. The current step's timer is the clock in its card.
 */
function OtherTimers({
  label = "Altri timer",
  timers,
  steps,
  now,
  onChange,
  onGo,
}: {
  label?: string;
  timers: CookingTimer[];
  steps: Array<{ id: string }>;
  now: number;
  onChange: (fn: (t: CookingTimer[]) => CookingTimer[]) => void;
  onGo?: (index: number) => void;
}) {
  if (timers.length === 0) return null;
  return (
    <section className={styles.timers} aria-label={label}>
      <ul>
        {timers.map((t) => {
          const { state, left } = timerState(t, now);
          const stepIndex = steps.findIndex((s) => s.id === t.stepId);
          return (
            <li key={t.id} className={styles.timer} data-state={state}>
              <span className={styles.timerLabel}>{t.label}</span>
              <span className={styles.timerClock}>{state === "done" ? "Finito!" : formatClock(left)}</span>
              <span className={styles.timerActions}>
                {stepIndex >= 0 && onGo ? (
                  <Button variant="secondary" onClick={() => onGo(stepIndex)}>
                    Vai al passo {stepIndex + 1}
                  </Button>
                ) : null}
                {state === "running" ? (
                  <Button variant="secondary" onClick={() => onChange((all) => all.map((x) => (x.id === t.id ? pauseTimer(x, Date.now()) : x)))}>
                    <Icon as={Pause} size={18} />
                    Pausa<span className="visually-hidden"> {t.label}</span>
                  </Button>
                ) : state === "paused" ? (
                  <Button variant="secondary" onClick={() => onChange((all) => all.map((x) => (x.id === t.id ? resumeTimer(x, Date.now()) : x)))}>
                    <Icon as={Play} size={18} />
                    Riprendi<span className="visually-hidden"> {t.label}</span>
                  </Button>
                ) : null}
                <Button variant="secondary" onClick={() => onChange((all) => all.filter((x) => x.id !== t.id))}>
                  <Icon as={RotateCcw} size={18} />
                  Azzera<span className="visually-hidden"> {t.label}</span>
                </Button>
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** How long the words stay after a press. */
const SAID_MS = 2500;

/**
 * One of the two things cook mode can do for you while your hands are busy. Only the icon
 * (the owner, 23/12/2026): the words come on hover, and for a moment after each press (`Cook`
 * shows them, one line for both switches).
 */
function CookSwitch({
  icon,
  label,
  supported,
  checked,
  onChange,
  describedBy,
}: {
  icon: LucideIcon;
  label: string;
  supported: boolean;
  checked: boolean;
  onChange: (next: boolean) => void;
  describedBy: string | undefined;
}) {
  const name = supported ? label : `${label}: non supportato da questo browser`;
  return (
    <label className={styles.tool} title={name}>
      <input
        type="checkbox"
        role="switch"
        aria-label={name}
        checked={checked}
        disabled={!supported}
        aria-describedby={describedBy}
        onChange={(e) => onChange(e.target.checked)}
      />
      <Icon as={icon} size={22} />
    </label>
  );
}

export function CookPage() {
  const { recipeId = "" } = useParams();
  const [params] = useSearchParams();
  const versionParam = params.get("versione") ?? undefined;
  const recipe = useQuery(recipeQuery(recipeId, versionParam));
  if (recipe.isPending) return <Loading />;
  if (recipe.isError) {
    if (recipe.error instanceof ApiError && recipe.error.status === 404) return <NotFoundPage />;
    return <ErrorState error={recipe.error} onRetry={() => void recipe.refetch()} />;
  }
  return <Cook key={recipe.data.shownVersion.id} r={recipe.data} dosi={params.get("dosi")} />;
}

function Cook({ r, dosi }: { r: RecipeDetail; dosi: string | null }) {
  const steps = r.steps ?? [];
  const versionId = r.shownVersion.id;
  const [progress, setProgress] = useProgress(versionId, steps.length);
  const [finished, setFinished] = useState(false);
  // Once «Com'è andata?» is saved the cooking is over: no way back to the steps, and the
  // card stays mounted from the first «Ho finito» so what was typed, and the save, survive.
  const [saved, setSaved] = useState(false);
  const [cardMounted, setCardMounted] = useState(false);
  const [choices, setChoices] = useState<IngredientChoices>({ alternatives: {}, optionals: [], rounding: {} });
  // The step whose clock was asked for with «Aggiungi un timer» (a step with no wait in it).
  const [clockAsked, setClockAsked] = useState<string | null>(null);
  const wake = useWakeLock();
  const { unlock, beep } = useBeep();
  const fired = useRef(new Set<string>());
  const stepRef = useRef<HTMLHeadingElement>(null);

  const original = r.yield.value ?? "1";
  const target = dosi && /^\d{1,5}$/.test(dosi) ? dosi : original;
  const factor = r.capabilities.canScale ? (scaleFactor(r.yield, { kind: r.yield.kind, value: target }) ?? new D(1)) : new D(1);
  const input = useMemo(() => inputFor(r, target), [r, target]);
  const recipeHref = `/ricette/${r.id}/${r.slug}${target !== original ? `?dosi=${target}` : ""}`;

  const timers = progress?.timers ?? [];
  const running = timers.some((t) => t.endsAt !== null);
  const now = useNow(running);
  const index = progress?.stepIndex ?? 0;
  const step = steps[index];
  const personalVoice = useQuery(meQuery).data?.personalVoice ?? false;
  const voice = useStepVoice(progress && !finished ? (step ?? null) : null, index + 1, progress?.timers, personalVoice ? r.id : null, steps[index + 1] ?? null);
  const voiceNotice = useId();
  const wakeNotice = useId();
  // The switch pressed last: a new object at each press, so the words stay their full time.
  const [pressed, setPressed] = useState<{ tool: "wake" | "voice" } | null>(null);
  useEffect(() => {
    if (!pressed) return;
    const t = window.setTimeout(() => setPressed(null), SAID_MS);
    return () => window.clearTimeout(t);
  }, [pressed]);
  const press = (tool: "wake" | "voice", setWanted: (on: boolean) => void) => (on: boolean) => {
    setWanted(on);
    setPressed({ tool });
  };
  // Nothing when a line on the page already says it did not work.
  let said: string | null = null;
  if (pressed?.tool === "wake" && !wake.error) said = wake.wanted ? "Lo schermo resta acceso" : "Lo schermo può spegnersi";
  if (pressed?.tool === "voice" && !voice.notice) said = voice.wanted ? "Leggo i passi" : "Non leggo più i passi";

  // A timer that reaches zero rings once, with a visual equivalent always.
  const { announceTimer } = voice;
  const done = timers.filter((t) => timerState(t, now).state === "done");
  useEffect(() => {
    for (const t of done) {
      if (fired.current.has(t.id)) continue;
      fired.current.add(t.id);
      announceTimer(t, beep());
      if ("vibrate" in navigator) navigator.vibrate?.([200, 100, 200]);
    }
  }, [done, beep, announceTimer]);

  const finish = () => {
    setCardMounted(true);
    setFinished(true);
  };
  const go = (i: number) => {
    if (!progress || saved) return;
    const next = Math.max(0, Math.min(steps.length - 1, i));
    setProgress({ ...progress, stepIndex: next });
    setFinished(false);
    requestAnimationFrame(() => stepRef.current?.focus({ preventScroll: true }));
  };
  const setTimers = (fn: (t: CookingTimer[]) => CookingTimer[]) => progress && setProgress({ ...progress, timers: fn(progress.timers).slice(-10) });
  const addTimer = (label: string, seconds: number) => {
    unlock();
    // One clock per step: a new start replaces whatever that step had.
    setTimers((all) => [...all.filter((t) => !step || t.stepId !== step.id), startTimer(label, seconds, step?.id ?? null, Date.now())]);
  };
  const updateStepTimer = (fn: (t: CookingTimer) => CookingTimer | null) =>
    setTimers((all) => all.flatMap((t) => (step && t.stepId === step.id ? (fn(t) ?? []) : [t])));

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      // On the «Com'è andata?» card the arrows do not take you back to the steps.
      // A switch does nothing with the arrows: right after «Leggi i passi» they still change step.
      if (finished || el.closest("input:not([type=checkbox]), textarea, select, [contenteditable]") || e.altKey || e.ctrlKey || e.metaKey) return;
      if (e.key === "ArrowRight") go(index + 1);
      if (e.key === "ArrowLeft") go(index - 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  useEffect(() => {
    document.title = `Cucina: ${r.title} · Boh, fame.`;
  }, [r.title]);

  const servings = r.yield.kind === "servings" ? Number(target) : null;

  const alarm =
    done.length > 0 ? (
      <div className={styles.alarm} role="alert">
        <Icon as={Timer} size={24} />
        {done.length === 1 ? `Timer «${done[0]!.label}» finito!` : `${done.length} timer finiti!`}
      </div>
    ) : null;

  if (r.steps === null) {
    return (
      <div className={styles.page}>
        <h1 className={styles.title}>{r.title}</h1>
        <p>La fonte non permette di mostrare il procedimento qui.</p>
        {r.attribution.url ? (
          <p>
            <ButtonAnchor variant="secondary" href={r.attribution.url} target="_blank" rel="noopener noreferrer">
              Seguilo sulla ricetta originale
            </ButtonAnchor>
          </p>
        ) : null}
        <CookedPanel recipeVersionId={versionId} title={r.title} input={input} servings={servings} active />
      </div>
    );
  }
  if (!progress) return <Loading />;

  // A timer only where there is something to wait for (docs/decisions.md, 19/12/2026): the
  // author's own duration, or a wait written in the step. Anything else is one tap away.
  const suggestions = step ? (step.timerSeconds ? [{ seconds: step.timerSeconds, label: step.timerSeconds % 60 === 0 ? `${step.timerSeconds / 60} min` : formatClock(step.timerSeconds) }] : stepTimers(step.text)) : [];
  const stepTimer = step ? timers.filter((t) => t.stepId === step.id).at(-1) : undefined;
  const showClock = !!step && (suggestions.length > 0 || stepTimer !== undefined || clockAsked === step.id);
  const otherTimers = timers.filter((t) => !step || t.stepId !== step.id);
  const last = index === steps.length - 1;

  return (
    <div className={styles.page}>
      <ConnectionBanner />
      <header className={styles.top}>
        <p className={styles.eyebrow}>Modalità cucina{servings ? ` · ${servings} ${servings === 1 ? "persona" : "persone"}` : ""}</p>
        <h1 className={styles.title}>{r.title}</h1>
        {steps.length === 0 || finished ? null : (
          <div className={styles.tools}>
            <CookSwitch icon={wake.wanted ? Monitor : MonitorOff} label="Schermo acceso" supported={wake.supported} checked={wake.wanted} onChange={press("wake", wake.setWanted)} describedBy={wake.error ? wakeNotice : undefined} />
            <CookSwitch icon={voice.wanted ? Volume2 : VolumeX} label="Leggi i passi" supported={voice.supported} checked={voice.wanted} onChange={press("voice", voice.setWanted)} describedBy={voice.notice ? voiceNotice : undefined} />
            {/* A screen reader already hears the switch change. */}
            {said ? (
              <span className={styles.said} aria-hidden="true">
                {said}
              </span>
            ) : null}
          </div>
        )}
        <Link to={recipeHref} className={styles.exit}>
          Esci
        </Link>
      </header>

      {finished || steps.length === 0 ? null : (
        <>
        <p id={wakeNotice} role="status" className={`${f.hint} ${styles.notice}`}>
          {wake.error}
        </p>
        {alarm}
        <OtherTimers timers={otherTimers} steps={steps} now={now} onChange={setTimers} onGo={go} />

          <div className={styles.layout}>
            <nav className={styles.index} aria-label="Passaggi">
              <ol>
                {steps.map((s, i) => (
                  <li key={s.id}>
                    <button type="button" aria-current={i === index ? "step" : undefined} data-done={i < index || undefined} onClick={() => go(i)}>
                      <span className={styles.indexNum}>{i + 1}</span>
                      <span className={styles.indexText}>{s.text}</span>
                    </button>
                  </li>
                ))}
              </ol>
            </nav>

            <section className={styles.stepCard} aria-labelledby="step-title">
              <div className={styles.stepBar} aria-hidden="true">
                <span style={{ transform: `scaleX(${(index + 1) / steps.length})` }} />
              </div>
              <div className={styles.stepHead}>
                <h2 id="step-title" ref={stepRef} tabIndex={-1} className={styles.stepCount}>
                  Passo {index + 1} di {steps.length}
                  {step?.section ? <span className={styles.section}> · {step.section}</span> : null}
                </h2>
                {voice.on ? (
                  <Button variant="secondary" className={styles.readAgain} onClick={voice.reading ? voice.stop : voice.again}>
                    <Icon as={voice.reading ? Square : Volume2} size={18} />
                    {voice.reading ? "Ferma" : "Rileggi"}
                  </Button>
                ) : null}
              </div>
              {/* Always here, so that a line that comes later is announced. */}
              <p id={voiceNotice} role="status" className={`${f.hint} ${styles.notice}`}>
                {voice.notice}
              </p>
              <p className={styles.stepText}>{step?.text}</p>
              {factor.eq(1) ? null : <p className={f.hint}>Le quantità scritte nei passaggi restano quelle originali.</p>}

              {step && showClock ? (
                <StepClock
                  key={step.id}
                  focusMinutes={clockAsked === step.id && suggestions.length === 0 && stepTimer === undefined}
                  stepNumber={index + 1}
                  timer={stepTimer}
                  now={now}
                  suggestions={suggestions}
                  onStart={addTimer}
                  onPause={() => updateStepTimer((t) => pauseTimer(t, Date.now()))}
                  onResume={() => {
                    unlock();
                    updateStepTimer((t) => resumeTimer(t, Date.now()));
                  }}
                  onReset={() => {
                    // Back to the start, the clock stays (even after a reload, on a step with no wait).
                    setClockAsked(step.id);
                    updateStepTimer(() => null);
                  }}
                />
              ) : step ? (
                <button type="button" className={styles.addTimer} onClick={() => setClockAsked(step.id)}>
                  <Icon as={Timer} size={18} />
                  Aggiungi un timer
                </button>
              ) : null}

              <div className={styles.nav}>
                <Button variant="secondary" size="large" onClick={() => go(index - 1)} disabled={index === 0}>
                  Indietro
                </Button>
                {last ? (
                  <Button size="large" onClick={finish}>
                    Ho finito
                  </Button>
                ) : (
                  <Button size="large" onClick={() => go(index + 1)}>
                    Avanti
                  </Button>
                )}
              </div>
              <p className={styles.keys}>
                Puoi usare anche le frecce della tastiera
                <kbd>
                  <Icon as={ArrowLeft} size={14} />
                  <span className="visually-hidden">sinistra</span>
                </kbd>
                <kbd>
                  <Icon as={ArrowRight} size={14} />
                  <span className="visually-hidden">destra</span>
                </kbd>
              </p>
            </section>

            <Disclosure title="Ingredienti" look="box" className={styles.ingredients}>
              <IngredientList lines={r.ingredients} factor={factor} choices={choices} onChange={setChoices} />
            </Disclosure>
          </div>
        </>
      )}

      {cardMounted || steps.length === 0 ? (
        <div className={styles.finish} hidden={!finished && steps.length > 0}>
          {steps.length === 0 ? <p className={styles.noSteps}>Questa ricetta non ha passaggi da seguire: quando l'hai preparata, dicci com'è andata.</p> : null}
          {steps.length > 0 && !saved ? (
            <Button variant="secondary" onClick={() => go(index)}>
              Torna ai passaggi
            </Button>
          ) : null}
          {/* Timers still running when the steps are over stay in sight, with their alarm. */}
          {finished ? alarm : null}
          {finished ? <OtherTimers label="Timer" timers={timers} steps={steps} now={now} onChange={setTimers} /> : null}
          <CookedPanel
            recipeVersionId={versionId}
            title={r.title}
            input={input}
            servings={servings}
            active={finished || steps.length === 0}
            onSaved={() => {
              setSaved(true);
              // Saved while back on the steps: the card comes back, since the steps are closed now.
              setFinished(true);
            }}
          />
        </div>
      ) : null}
    </div>
  );
}
