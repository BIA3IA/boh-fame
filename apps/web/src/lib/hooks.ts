import { useEffect, useState, useSyncExternalStore } from "react";

/** Debounced copy of a value (spec §5.1: 300 ms for text search). */
export function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/** True while the media query matches; without an argument, on screens wide enough for the week grid (desktop, §13.3). */
export function useWideScreen(query = "(min-width: 1024px)"): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const mql = typeof window !== "undefined" ? window.matchMedia?.(query) : undefined;
      mql?.addEventListener("change", onChange);
      return () => mql?.removeEventListener("change", onChange);
    },
    () => (typeof window !== "undefined" ? !!window.matchMedia?.(query).matches : false),
    () => false,
  );
}
