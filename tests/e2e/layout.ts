import type { Page } from "@playwright/test";

/**
 * Records the widest the page gets, frame by frame, from now on. A box that pokes out
 * sideways (a rotated wheel, say) widens the page on a phone, which then zooms out and
 * moves every tap target: `widest` catches it even if it lasts only part of an animation.
 */
export async function watchPageWidth(page: Page): Promise<{ widest: () => Promise<{ scrollWidth: number; screenWidth: number }> }> {
  // Not window.innerWidth: on a phone it grows with the page once the browser zooms out.
  const screenWidth = page.viewportSize()?.width ?? 0;
  await page.evaluate(() => {
    const w = window as unknown as { __widest?: number };
    w.__widest = document.documentElement.scrollWidth;
    const tick = () => {
      w.__widest = Math.max(w.__widest ?? 0, document.documentElement.scrollWidth);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  return {
    widest: () =>
      page
        .evaluate(() => Math.max((window as unknown as { __widest?: number }).__widest ?? 0, document.documentElement.scrollWidth))
        .then((scrollWidth) => ({ scrollWidth, screenWidth })),
  };
}
