import { useCallback, useEffect, useRef, useState } from "react";
import { usePreference } from "../../lib/preferences.ts";

const REFUSED = "Il browser non tiene acceso lo schermo: può essere il risparmio energetico o la batteria scarica.";
const TAP = "Tocca un punto della pagina per tenere acceso lo schermo.";

/**
 * Screen wake lock (spec §27 M4): asked only once turned on, which this browser remembers for the
 * next recipes (the owner, 23/12/2026). Asked again when the tab becomes visible (browsers drop it
 * when hidden) and, after a no, at the next tap: some browsers want one before they say yes.
 */
export function useWakeLock() {
  const supported = typeof navigator !== "undefined" && "wakeLock" in navigator;
  const [stored, setStored] = usePreference("cookAwake");
  const wanted = supported && stored === "1";
  /** Turned on here, by a tap: not remembered from another recipe. */
  const switched = useRef(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!wanted) return;
    let tapped = switched.current;
    let refused = false;
    let over = false;
    let asking = false;
    let held: WakeLockSentinel | null = null;
    let again = false;
    const acquire = async () => {
      // Back on the page before the browser answered: that answer may be a no for a hidden page.
      if (asking) again = true;
      if (asking || (held && !held.released) || document.visibilityState !== "visible") return;
      asking = true;
      try {
        const lock = await navigator.wakeLock.request("screen");
        // Switched off, or left the page, while the browser was answering.
        if (over) return void lock.release();
        held = lock;
        refused = false;
        setError(null);
        lock.addEventListener("release", () => {
          // Hidden page: it is asked again on the way back. In sight, the system took it away.
          if (over || document.visibilityState !== "visible") return;
          refused = true;
          setError(REFUSED);
        });
      } catch {
        // Hidden meanwhile: not a refusal, it is asked again on the way back.
        if (!over && document.visibilityState === "visible") {
          refused = true;
          setError(tapped ? REFUSED : TAP);
        }
      } finally {
        asking = false;
      }
      if (again && !over) {
        again = false;
        await acquire();
      }
    };
    const onVisible = () => void acquire();
    const onTap = () => {
      tapped = true;
      if (refused) void acquire();
    };
    void acquire();
    document.addEventListener("click", onTap);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      over = true;
      document.removeEventListener("click", onTap);
      document.removeEventListener("visibilitychange", onVisible);
      void held?.release();
      setError(null);
    };
  }, [wanted]);

  const setWanted = (on: boolean) => {
    switched.current = on;
    setStored(on ? "1" : null);
  };
  return { supported, wanted, setWanted, error };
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
