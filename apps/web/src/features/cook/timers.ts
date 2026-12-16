import type { CookingTimer } from "@boh/contracts";
import { remainingSeconds } from "@boh/domain";
import { useEffect, useState } from "react";

export type TimerState = "running" | "paused" | "done";

export function timerState(t: CookingTimer, nowMs: number): { state: TimerState; left: number } {
  if (t.endsAt === null) return { state: "paused", left: t.pausedRemainingSeconds ?? t.durationSeconds };
  // Clamped: a clock read just before the start must not show more than the duration.
  const left = Math.min(t.durationSeconds, remainingSeconds(t.endsAt, nowMs));
  return { state: left > 0 ? "running" : "done", left };
}

export function startTimer(label: string, seconds: number, stepId: string | null, nowMs: number): CookingTimer {
  return {
    id: crypto.randomUUID(),
    label: label.slice(0, 80),
    stepId,
    durationSeconds: seconds,
    endsAt: new Date(nowMs + seconds * 1000).toISOString(),
    pausedRemainingSeconds: null,
  };
}

export function pauseTimer(t: CookingTimer, nowMs: number): CookingTimer {
  if (t.endsAt === null) return t;
  return { ...t, endsAt: null, pausedRemainingSeconds: remainingSeconds(t.endsAt, nowMs) };
}

export function resumeTimer(t: CookingTimer, nowMs: number): CookingTimer {
  if (t.endsAt !== null) return t;
  return { ...t, endsAt: new Date(nowMs + (t.pausedRemainingSeconds ?? t.durationSeconds) * 1000).toISOString(), pausedRemainingSeconds: null };
}

/**
 * The clock: ticks every second while something runs and recomputes as soon
 * as the tab is visible again (spec §16.1: rebuild the remaining time).
 */
export function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const onVisible = () => document.visibilityState === "visible" && setNow(Date.now());
    document.addEventListener("visibilitychange", onVisible);
    if (!active) return () => document.removeEventListener("visibilitychange", onVisible);
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [active]);
  return now;
}
