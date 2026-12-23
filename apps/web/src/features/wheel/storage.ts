import { PERSONAL_WHEEL_MAX } from "@boh/contracts";
import { zonedDate } from "@boh/domain";

/**
 * The personal wheel's entries («Boh, sceglie la ruota») live in this browser only:
 * nothing reaches the server but the fill request, so guests can use it too.
 */
export type PersonalWheelEntry = {
  id: string;
  label: string;
  /** Set when the entry came from «Riempila…»: the winner then links to the recipe. */
  recipe?: { id: string; slug: string };
  /** Why it is there, or a warning: «ti era piaciuta», «da controllare». */
  note?: string;
  /** The only day the note is true («usa spinaci, da finire entro domani»), YYYY-MM-DD in Rome. */
  noteDay?: string;
};

/**
 * One wheel per account on this browser, and one shared by guests: someone who signs in
 * on a friend's browser neither sees nor overwrites the friend's wheel.
 * `accountId` is the signed-in principal's id; `null` means a guest or a visitor.
 */
export function wheelStorageKey(accountId: string | null): string {
  return accountId ? `boh.ruota.v1.account.${accountId}` : "boh.ruota.v1.guest";
}
export const WHEEL_LABEL_MAX = 80;

const isText = (v: unknown, max: number): v is string => typeof v === "string" && v.trim().length > 0 && v.length <= max;
/** Recipe ids go back to the server in «Riempila…»: anything else would make it refuse the request. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Whatever the storage holds, a valid list comes out: bad entries are dropped, never fixed up. */
export function parseWheel(raw: string | null, today = zonedDate(new Date())): PersonalWheelEntry[] {
  if (!raw) return [];
  try {
    const data: unknown = JSON.parse(raw);
    if (!Array.isArray(data)) return [];
    const out: PersonalWheelEntry[] = [];
    for (const v of data as Record<string, unknown>[]) {
      if (!v || typeof v !== "object" || !isText(v.id, 64) || !isText(v.label, WHEEL_LABEL_MAX)) continue;
      if (out.some((e) => e.id === v.id)) continue;
      const entry: PersonalWheelEntry = { id: v.id, label: v.label.trim() };
      const r = v.recipe as Record<string, unknown> | undefined;
      if (r && typeof r === "object" && typeof r.id === "string" && UUID.test(r.id) && typeof r.slug === "string" && r.slug.length <= 200) entry.recipe = { id: r.id, slug: r.slug };
      if (isText(v.note, 160) && (v.noteDay === undefined || v.noteDay === today)) {
        entry.note = v.note;
        if (v.noteDay !== undefined) entry.noteDay = today;
      }
      out.push(entry);
      if (out.length === PERSONAL_WHEEL_MAX) break;
    }
    return out;
  } catch {
    return [];
  }
}

export function readWheel(key: string, storage: Pick<Storage, "getItem"> | null = safeStorage()): PersonalWheelEntry[] {
  try {
    return parseWheel(storage?.getItem(key) ?? null);
  } catch {
    return [];
  }
}

export function writeWheel(key: string, entries: PersonalWheelEntry[], storage: Pick<Storage, "setItem" | "removeItem"> | null = safeStorage()): void {
  try {
    if (entries.length === 0) storage?.removeItem(key);
    else storage?.setItem(key, JSON.stringify(entries.slice(0, PERSONAL_WHEEL_MAX)));
  } catch {
    /* storage blocked or full: the wheel still works for this visit */
  }
}

function safeStorage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

/** Same words twice on the wheel would only double one slice's odds by mistake. */
export const sameLabel = (a: string, b: string) => a.trim().toLocaleLowerCase("it") === b.trim().toLocaleLowerCase("it");

/** How many recipes «Riempila…» asks for: up to 8 entries, then up to the maximum. */
export const fillCount = (current: number) => Math.max(0, (current < 8 ? 8 : PERSONAL_WHEEL_MAX) - current);

/** A float in [0, 1) from the browser's crypto, for the draw. */
export function cryptoRandom(): number {
  const [n] = crypto.getRandomValues(new Uint32Array(1));
  return n! / 2 ** 32;
}
