import { describe, expect, it, vi } from "vitest";
import { isChunkLoadError, reloadForNewVersion } from "./new-version.ts";

const memory = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
};

describe("reload after a deploy", () => {
  it("recognizes a missing lazy chunk in the main browsers", () => {
    expect(isChunkLoadError(new TypeError("Failed to fetch dynamically imported module: https://x/assets/CookPage-abc.js"))).toBe(true);
    expect(isChunkLoadError(new TypeError("error loading dynamically imported module: https://x/assets/a.js"))).toBe(true);
    expect(isChunkLoadError(new TypeError("Importing a module script failed."))).toBe(true);
    expect(isChunkLoadError(new Error("Qualcosa non va"))).toBe(false);
    expect(isChunkLoadError("Failed to fetch dynamically imported module")).toBe(false);
  });

  it("reloads once, then lets the error page show if it happens again right away", () => {
    const storage = memory();
    const reload = vi.fn();
    const err = new TypeError("Failed to fetch dynamically imported module: /assets/x.js");
    expect(reloadForNewVersion(err, { storage, reload, now: 1_000_000 })).toBe(true);
    expect(reloadForNewVersion(err, { storage, reload, now: 1_010_000 })).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(reloadForNewVersion(err, { storage, reload, now: 1_100_000 })).toBe(true);
    expect(reloadForNewVersion(new Error("altro"), { storage, reload, now: 2_000_000 })).toBe(false);
  });
});
