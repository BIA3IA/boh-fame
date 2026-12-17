import type { RoomView } from "@boh/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError } from "../../lib/api.ts";
import { putRoom, roomKeys } from "./data.ts";

/**
 * A room action: the server answers with the fresh room, shown at once.
 * A conflict (409) or a closed room (410) refreshes the room so what is on
 * screen matches the server before the user tries again.
 */
export function useRoomAction<V>(roomId: string, fn: (vars: V) => Promise<RoomView>, onDone?: (room: RoomView) => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: (room) => {
      putRoom(qc, room);
      onDone?.(room);
    },
    onError: (err) => {
      if (err instanceof ApiError && (err.status === 409 || err.status === 410 || err.status === 403)) void qc.invalidateQueries({ queryKey: roomKeys.one(roomId) });
    },
  });
}

/** Polite announcements for screen readers, cleared after a while so repeats are heard. */
export function useAnnouncer(): [string, (text: string) => void] {
  const [text, setText] = useState("");
  const timer = useRef<number | undefined>(undefined);
  const say = useCallback((t: string) => {
    window.clearTimeout(timer.current);
    setText(t);
    timer.current = window.setTimeout(() => setText(""), 6_000);
  }, []);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return [text, say];
}

/** Two-step confirmation for leaving, closing or removing someone. */
export function useConfirm(): [boolean, () => void, () => void] {
  const [asking, setAsking] = useState(false);
  return [asking, () => setAsking(true), () => setAsking(false)];
}
