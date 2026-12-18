import type { RoomMode } from "@boh/contracts";
import { MovingVote, MovingWheel } from "../../components/ui/MovingIcons.tsx";

/**
 * The room's mode, with the same moving icons as the home: the ballot box for voting, the
 * Ferris wheel for the wheel game (a plain circle with spokes read as a steering wheel).
 * Decorative: the mode's name is always next to it. `still` in lists of rooms: one moving
 * icon per row would break the "two or three things move" rule (docs/design.md, 18).
 */
export function ModeIcon({ mode, size = 26, still }: { mode: RoomMode; size?: number; still?: boolean }) {
  return mode === "wheel" ? <MovingWheel size={size} still={still} /> : <MovingVote size={size} still={still} />;
}
