import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Screen wake lock (spec §27 M4): asked only on an explicit toggle, asked
 * again when the tab becomes visible (browsers drop it when hidden).
 */
export function useWakeLock() {
  const supported = typeof navigator !== "undefined" && "wakeLock" in navigator;
  const [wanted, setWanted] = useState(false);
  const [active, setActive] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sentinel = useRef<WakeLockSentinel | null>(null);

  const acquire = useCallback(async () => {
    if (!supported || document.visibilityState !== "visible") return;
    try {
      sentinel.current = await navigator.wakeLock.request("screen");
      setActive(true);
      setError(null);
      sentinel.current.addEventListener("release", () => setActive(false));
    } catch {
      setActive(false);
      setError("Il browser non ha concesso di tenere acceso lo schermo (batteria scarica o risparmio energetico?).");
    }
  }, [supported]);

  useEffect(() => {
    if (!wanted) {
      void sentinel.current?.release();
      sentinel.current = null;
      return;
    }
    void acquire();
    const onVisible = () => {
      if (document.visibilityState === "visible" && (!sentinel.current || sentinel.current.released)) void acquire();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      void sentinel.current?.release();
      sentinel.current = null;
    };
  }, [wanted, acquire]);

  return { supported, wanted, setWanted, active, error };
}

/**
 * A short beep through Web Audio. The context is created on a user gesture
 * (starting a timer), as browsers require; without it the alert is visual only.
 */
export function useBeep() {
  const ctx = useRef<AudioContext | null>(null);
  const unlock = useCallback(() => {
    try {
      ctx.current ??= new AudioContext();
      if (ctx.current.state === "suspended") void ctx.current.resume();
    } catch {
      ctx.current = null;
    }
  }, []);
  const beep = useCallback(() => {
    const c = ctx.current;
    if (!c || c.state !== "running") return false;
    for (let i = 0; i < 3; i++) {
      const start = c.currentTime + i * 0.35;
      const osc = c.createOscillator();
      const gain = c.createGain();
      osc.frequency.value = 880;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.3, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.25);
      osc.connect(gain).connect(c.destination);
      osc.start(start);
      osc.stop(start + 0.3);
    }
    return true;
  }, []);
  useEffect(() => () => void ctx.current?.close(), []);
  return { unlock, beep };
}
