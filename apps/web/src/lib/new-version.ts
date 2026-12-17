/**
 * After a deploy, a tab opened on the previous build may ask for a lazy page
 * chunk that no longer exists. Browsers word that failure differently; all of
 * them mean "reload to get the new build". One automatic reload per minute at
 * most, so a real outage never turns into a reload loop.
 */
const CHUNK_LOAD_ERROR =
  /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|is not a valid JavaScript MIME type|Unable to preload CSS/i;
const KEY = "bohfame.reloadedForNewVersion";
const MIN_INTERVAL_MS = 60_000;

export function isChunkLoadError(error: unknown): boolean {
  return error instanceof Error && CHUNK_LOAD_ERROR.test(error.message);
}

export function reloadForNewVersion(
  error: unknown,
  env: { storage: Pick<Storage, "getItem" | "setItem"> | null; reload: () => void; now: number },
): boolean {
  if (!isChunkLoadError(error)) return false;
  try {
    const last = Number(env.storage?.getItem(KEY) ?? 0);
    if (env.now - last < MIN_INTERVAL_MS) return false;
    env.storage?.setItem(KEY, String(env.now));
  } catch {
    // Storage blocked: still reload once; the next failure shows the error page.
  }
  env.reload();
  return true;
}
