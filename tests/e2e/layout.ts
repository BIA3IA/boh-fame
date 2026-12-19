import type { Page } from "@playwright/test";

type Watched = { __widest?: number; __widestLoop?: boolean };

/**
 * Records the widest the page gets, frame by frame, from now on. A box that pokes out
 * sideways (a rotated wheel, say) widens the page on a phone, which then zooms out and
 * moves every tap target: `widest` catches it even if it lasts only part of an animation.
 * Calling it again restarts the record on the same loop. Same document only: a full
 * navigation in between makes `widest` throw instead of passing on a fresh page.
 */
export async function watchPageWidth(page: Page): Promise<{ widest: () => Promise<{ scrollWidth: number; screenWidth: number }> }> {
  // Not window.innerWidth: on a phone it grows with the page once the browser zooms out.
  const screenWidth = page.viewportSize()?.width ?? 0;
  await page.evaluate(() => {
    const w = window as unknown as Watched;
    w.__widest = document.documentElement.scrollWidth;
    if (w.__widestLoop) return;
    w.__widestLoop = true;
    const tick = () => {
      w.__widest = Math.max(w.__widest ?? 0, document.documentElement.scrollWidth);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  return {
    widest: async () => {
      const widest = await page.evaluate(() => {
        const w = window as unknown as Watched;
        return w.__widest === undefined ? null : Math.max(w.__widest, document.documentElement.scrollWidth);
      });
      if (widest === null) throw new Error("watchPageWidth: the page was reloaded since the watch started");
      return { scrollWidth: widest, screenWidth };
    },
  };
}
