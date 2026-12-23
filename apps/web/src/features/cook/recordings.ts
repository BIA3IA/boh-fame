import type { RecipeVoices } from "@boh/contracts";
import { voiceKey } from "@boh/domain";
import { api, ApiError } from "../../lib/api.ts";

/** Where the recorded pieces of a step come from. */
export interface Recordings {
  /**
   * One file for each piece, all in the same version of the voice, or null when even one is
   * missing. Null at once, without a promise, when it is already known that there is nothing.
   */
  clips(pieces: string[]): Promise<Blob[] | null> | null;
}

/**
 * The recordings of one recipe (docs/algoritmi/voce-cucina.md), only for who has an account. The
 * list is asked at the first step read aloud, never before: asking is also what puts a recipe in
 * the queue. Files stay in memory until the page is closed, so «Rileggi» does not download again.
 */
export function createRecordings(recipeId: string): Recordings {
  let asked: Promise<void> | null = null;
  let voices: RecipeVoices["voices"] | null = null;
  const files = new Map<string, Promise<Blob>>();

  const ask = () =>
    (asked ??= api<RecipeVoices>(`/recipes/${recipeId}/voice`, { method: "POST" }).then(
      (r) => {
        voices = r.voices;
      },
      (err: unknown) => {
        // The site says there is nothing for this recipe or this person: no more asking.
        if (err instanceof ApiError && err.status >= 400 && err.status < 500 && err.status !== 429) voices = [];
        // Anything else may be the connection: the next step tries again.
        else asked = null;
      },
    ));

  const file = (key: string) => {
    let blob = files.get(key);
    if (!blob) {
      blob = fetch(`/api/v1/recipes/${recipeId}/voice/${key}`, { credentials: "same-origin", cache: "no-store" }).then((res) => {
        if (!res.ok) throw new Error(`recording: ${res.status}`);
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
      if (pieces.length === 0 || !navigator.onLine) return null;
      if (voices && !keysOf(pieces)) return null;
      return (async () => {
        if (!voices) await ask();
        const keys = keysOf(pieces);
        if (!keys) return null;
        try {
          return await Promise.all(keys.map(file));
        } catch {
          return null;
        }
      })();
    },
  };
}
