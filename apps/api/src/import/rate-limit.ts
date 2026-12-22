/**
 * Per-source request budget (spec §8.3 rateLimit, §22.3). Sliding window over one
 * minute (per site for the ones not in the registry), kept in memory: R1 has a single worker process (spec §22.1).
 */
export class SourceRateLimiter {
  private readonly hits = new Map<string, number[]>();

  /** Takes one slot, or tells when the next one frees up. Never sleeps. */
  take(key: string, perMinute: number, nowMs: number): { ok: true } | { ok: false; retryAt: number } {
    const windowStart = nowMs - 60_000;
    // One key per site opened: the ones idle for a minute are forgotten.
    if (this.hits.size > 200) for (const [k, times] of this.hits) if (times.every((t) => t <= windowStart)) this.hits.delete(k);
    const list = (this.hits.get(key) ?? []).filter((t) => t > windowStart);
    if (list.length >= perMinute) {
      this.hits.set(key, list);
      return { ok: false, retryAt: list[0]! + 60_000 };
    }
    list.push(nowMs);
    this.hits.set(key, list);
    return { ok: true };
  }
}
