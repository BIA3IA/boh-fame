import type { RoomMode } from "@boh/contracts";

/** A tick for voting, a four-slice wheel for the wheel game. Decorative. */
export function ModeIcon({ mode }: { mode: RoomMode }) {
  return (
    <svg viewBox="0 0 24 24" width="60%" height="60%" aria-hidden="true" focusable="false">
      {mode === "wheel" ? (
        <g fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
          <circle cx="12" cy="12" r="9" />
          <path d="M12 3v18M3 12h18" />
          <circle cx="12" cy="12" r="2" fill="currentColor" />
        </g>
      ) : (
        <path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
      )}
    </svg>
  );
}
