import type { RoomMode } from "@boh/contracts";
import { MovingVote, MovingWheel } from "../../components/ui/MovingIcons.tsx";

/**
 * The room's mode, with the same moving icons as the home: the ballot box for voting, the
 * Ferris wheel for the wheel game (a plain circle with spokes read as a steering wheel).
 * Decorative: the mode's name is always next to it.
 */
export function ModeIcon({ mode, size = 26 }: { mode: RoomMode; size?: number }) {
  return mode === "wheel" ? <MovingWheel size={size} /> : <MovingVote size={size} />;
}
