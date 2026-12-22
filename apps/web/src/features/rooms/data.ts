import type { RoomMode, RoomState, RoomSummary, RoomView, ShoppingList } from "@boh/contracts";
import { type QueryClient, queryOptions } from "@tanstack/react-query";
import { api, ApiError } from "../../lib/api.ts";

/**
 * Rooms sync by polling (spec §14.7): every few seconds while the tab is
 * visible, never in the background, slower after errors. The server answers
 * 304 when nothing changed (ETag), so a quiet room costs almost nothing.
 */
export const POLL_MS = 3_000;

export const roomKeys = {
  all: ["rooms"] as const,
  one: (id: string) => ["rooms", id] as const,
  list: (id: string) => ["rooms", id, "list"] as const,
  recipe: (id: string, versionId: string) => ["rooms", id, "recipe", versionId] as const,
};

const gone = (err: unknown) => err instanceof ApiError && (err.status === 404 || err.status === 401 || err.status === 403);

/** Back off after failures: 3 s, 6 s, 12 s … up to 30 s, or the base when that is longer (never faster after an error). */
export function pollDelay(failures: number, base = POLL_MS): number {
  return failures > 0 ? Math.min(Math.max(30_000, base * 2), base * 2 ** Math.min(failures, 4)) : base;
}

/**
 * Nothing was ever read and the reading failed: asking again by itself would put the page back to «loading»
 * and take «Riprova» away while someone is reaching for it. The button, or coming back to the tab, asks again.
 */
const neverRead = (state: { data: unknown; error: Error | null }) => state.data === undefined && state.error !== null;

const finished = (state: RoomState | undefined) => state === "closed" || state === "expired";

export const roomsQuery = queryOptions({
  queryKey: roomKeys.all,
  queryFn: async ({ signal }) => (await api<{ items: RoomSummary[] }>("/rooms", { signal })).items,
});

export const roomQuery = (id: string) =>
  queryOptions({
    queryKey: roomKeys.one(id),
    queryFn: ({ signal }) => api<RoomView>(`/rooms/${encodeURIComponent(id)}`, { signal }),
    refetchInterval: (q) => (gone(q.state.error) || neverRead(q.state) || finished(q.state.data?.state) ? false : pollDelay(q.state.fetchFailureCount)),
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    retry: (count, err) => !gone(err) && count < 2,
  });

export const roomListQuery = (id: string) =>
  queryOptions({
    queryKey: roomKeys.list(id),
    queryFn: ({ signal }) => api<ShoppingList>(`/rooms/${encodeURIComponent(id)}/list`, { signal }),
    refetchInterval: (q) => (gone(q.state.error) || neverRead(q.state) ? false : pollDelay(q.state.fetchFailureCount, 4_000)),
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    retry: (count, err) => !gone(err) && count < 2,
  });

/** Every mutation answers with the fresh room: show it at once, no extra round trip. */
export function putRoom(qc: QueryClient, room: RoomView): void {
  qc.setQueryData(roomKeys.one(room.id), room);
  void qc.invalidateQueries({ queryKey: roomKeys.all, exact: true });
}

// ---------------------------------------------------------------------------
// Invite tokens. The server keeps only their hash, so the host's browser is
// the only place the link exists; a new one can always be made (rotate).
// ---------------------------------------------------------------------------

const INVITE_PREFIX = "bohfame.invite.";

export function readInvite(roomId: string): string | null {
  try {
    return window.localStorage.getItem(INVITE_PREFIX + roomId);
  } catch {
    return null;
  }
}

export function saveInvite(roomId: string, token: string | null): void {
  try {
    if (token) window.localStorage.setItem(INVITE_PREFIX + roomId, token);
    else window.localStorage.removeItem(INVITE_PREFIX + roomId);
  } catch {
    /* private mode: the link is shown now and can be regenerated later */
  }
}

/** The token travels in the fragment: it never reaches servers or logs (spec §23.2). */
export const inviteLink = (token: string) => `${window.location.origin}/invito#${token}`;

/** Accepts a full link, a fragment or the bare code. */
export function tokenFrom(text: string): string | null {
  const t = text.trim();
  const m = /#([A-Za-z0-9_-]{22,128})\s*$/.exec(t) ?? /^([A-Za-z0-9_-]{22,128})$/.exec(t);
  return m ? m[1]! : null;
}

// ---------------------------------------------------------------------------
// Copy
// ---------------------------------------------------------------------------

export const MODE_LABELS: Record<RoomMode, string> = { vote: "Votiamo", wheel: "Ruota della fortuna" };

export const STATE_LABELS: Record<RoomState, string> = {
  lobby: "In preparazione",
  voting: "Si vota",
  chosen: "Scelta fatta",
  closed: "Chiusa",
  expired: "Scaduta",
};

/** The wheel has no vote: an open wheel room is "aperta" until someone spins. */
export function stateLabel(state: RoomState, mode: RoomMode, spun = false): string {
  if (mode === "wheel" && state === "lobby") return spun ? "Ruota girata" : "Aperta";
  return STATE_LABELS[state];
}

export function expiryLabel(iso: string, now = Date.now()): string {
  const ms = new Date(iso).getTime() - now;
  if (ms <= 0) return "scaduta";
  const h = Math.floor(ms / 3_600_000);
  if (h >= 48) return `scade tra ${Math.round(h / 24)} giorni`;
  if (h >= 1) return `scade tra ${h} ${h === 1 ? "ora" : "ore"}`;
  const m = Math.max(1, Math.round(ms / 60_000));
  return `scade tra ${m} ${m === 1 ? "minuto" : "minuti"}`;
}

export const people = (n: number) => (n === 1 ? "1 persona" : `${n} persone`);

export function roomTitle(room: { name: string | null; mode: RoomMode }): string {
  return room.name ?? (room.mode === "wheel" ? "Ruota della fortuna" : "Stanza senza nome");
}

/** The last display name used in a room, offered again next time (this browser only). */
const NAME_KEY = "bohfame.roomDisplayName";

export function rememberedName(): string {
  try {
    return window.localStorage.getItem(NAME_KEY) ?? "";
  } catch {
    return "";
  }
}

export function rememberName(name: string): void {
  try {
    window.localStorage.setItem(NAME_KEY, name.trim());
  } catch {
    /* not essential */
  }
}
