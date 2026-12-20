import type { CompatibilityStatus } from "../rooms/constraints.ts";

/**
 * The rooms' suggestions as they are today (docs/algoritmi/consigli.md §2, «Suggerimenti delle
 * stanze»): moved here from routes/rooms.ts without changing them, so the fotografie of
 * golden.test.ts pin them before the rooms go through the engine (§11, step 4).
 *
 * A fixed order, no taste and no season: compatible before «da controllare», then fewer extras,
 * the cheaper missing purchase (unknown last), the shorter time (unknown last), the title. The
 * first ROOM_SUGGESTIONS.
 */
export const ROOM_SUGGESTIONS = 24;

export interface RoomRankable {
  compatibility: { status: CompatibilityStatus };
  extras: number;
  estimateCents: number | null;
  totalMinutes: number | null;
  title: string;
}

const nullLast = (a: number | null, b: number | null) => (a === b ? 0 : a === null ? 1 : b === null ? -1 : a - b);

export function rankRoomSuggestions<T extends RoomRankable>(items: readonly T[], count: number = ROOM_SUGGESTIONS): T[] {
  return [...items]
    .sort(
      (a, b) =>
        (a.compatibility.status === "compatible" ? 0 : 1) - (b.compatibility.status === "compatible" ? 0 : 1) ||
        a.extras - b.extras ||
        nullLast(a.estimateCents, b.estimateCents) ||
        nullLast(a.totalMinutes, b.totalMinutes) ||
        a.title.localeCompare(b.title, "it"),
    )
    .slice(0, count);
}
