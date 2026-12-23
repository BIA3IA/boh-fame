import type { RecipeVoices } from "@boh/contracts";
import { voiceKey } from "@boh/domain";
import { api, ApiError } from "../../lib/api.ts";

/**
 * Why there is no recording. `missing`: this step does not have one yet. `refused`: this recipe has
 * none for whoever asks, and will not have one. `connection`: it could not be downloaded.
 */
export type Absence = "missing" | "refused" | "connection";

/** Where the recorded pieces of a step come from. */
export interface Recordings {
  /**
   * One file for each piece, all in the same version of the voice, or why not when even one is
   * missing. The reason comes at once, without a promise, when it is already known.
   */
  clips(pieces: string[]): Promise<Blob[] | Absence> | Absence;
}

const ASK_AGAIN_MS = 60_000;

/**
 * The recordings of one recipe (docs/algoritmi/voce-cucina.md), only for who has an account. The
 * list is asked at the first step read aloud, never before: asking is also what puts a recipe in
 * the queue. When a piece is missing it is asked again, at most once a minute: recordings arrive
 * while the page is open, and nobody should have to reload it. Files stay in memory until the page
 * is closed, so «Rileggi» does not download again.
 */
export function createRecordings(recipeId: string): Recordings {
  let asked: Promise<void> | null = null;
  let askedAt = 0;
  let voices: RecipeVoices["voices"] | null = null;
  let refused = false;
  const files = new Map<string, Promise<Blob>>();

  const ask = () => {
    if (asked) return asked;
    askedAt = Date.now();
    return (asked = api<RecipeVoices>(`/recipes/${recipeId}/voice`, { method: "POST" }).then(
      (r) => {
        voices = r.voices;
      },
      (err: unknown) => {
        // The site says there is nothing for this recipe or this person: no more asking.
        if (err instanceof ApiError && err.status === 404) {
          voices = [];
          refused = true;
        }
        // Anything else may be the connection: the next step tries again.
        else asked = null;
      },
    ));
  };

  /** In the background: the answer is for the next step, or for this one read again. */
  const askAgain = () => {
    if (refused || !navigator.onLine || Date.now() - askedAt < ASK_AGAIN_MS) return;
    asked = null;
    void ask();
  };

  const file = (key: string) => {
    let blob = files.get(key);
    if (!blob) {
      blob = fetch(`/api/v1/recipes/${recipeId}/voice/${key}`, { credentials: "same-origin", cache: "no-store" }).then((res) => {
        if (!res.ok) throw new ApiError(res.status, "NETWORK", "recording");
        return res.blob();
      });
      files.set(key, blob);
      blob.catch(() => files.delete(key));
    }
    return blob;
  };

  /** The keys of the pieces in the newest version that has them all. */
  const keysOf = (pieces: string[]) => {
    for (const { version, keys } of voices ?? []) {
      const wanted = pieces.map((p) => voiceKey(p, version));
      if (wanted.every((k) => keys.includes(k))) return wanted;
    }
    return null;
  };

  return {
    clips(pieces) {
      const none = () => (refused ? "refused" : "missing");
      if (pieces.length === 0) return none();
      const known = keysOf(pieces);
      if (voices && !known) {
        askAgain();
        return none();
      }
      // Files already here play without a network too.
      if (!navigator.onLine && !known?.every((k) => files.has(k))) return "connection";
      return (async () => {
        if (!voices) await ask();
        if (!voices) return "connection";
        const keys = keysOf(pieces);
        if (!keys) return none();
        try {
          return await Promise.all(keys.map(file));
        } catch (err) {
          return err instanceof ApiError && err.status === 404 ? "missing" : "connection";
        }
      })();
    },
  };
}
