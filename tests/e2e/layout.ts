import type { Locator, Page } from "@playwright/test";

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

/**
 * The boxes stacked in the page's reading column that do not share its two edges, as text for the
 * failure message. A box is anything with a border all round that takes more than half of the
 * column; what is inside another box follows that box, so only the outer ones count.
 * A page without a reading column says which `column` to look at.
 */
export async function crookedBoxes(page: Page, column = readingColumn(page)): Promise<{ boxes: number; crooked: string[] }> {
  return column.evaluate((column) => {
    const { left, right, width } = column.getBoundingClientRect();
    const boxes: Element[] = [];
    const visit = (el: Element) => {
      const style = getComputedStyle(el);
      const box = el.getBoundingClientRect();
      const bordered = ["Top", "Right", "Bottom", "Left"].every((side) => parseFloat(style.getPropertyValue(`border-${side.toLowerCase()}-width`)) > 0);
      const control = el.matches("input, button, select, textarea, a");
      if (bordered && !control && box.height > 0 && box.width > width / 2) boxes.push(el);
      else for (const child of el.children) visit(child);
    };
    visit(column);
    const crooked = boxes
      .map((el) => ({ el, box: el.getBoundingClientRect() }))
      .filter(({ box }) => Math.abs(box.left - left) > 1 || Math.abs(box.right - right) > 1)
      .map(({ el, box }) => `«${el.textContent.trim().slice(0, 40)}»: ${Math.round(box.left)}–${Math.round(box.right)}, not ${Math.round(left)}–${Math.round(right)}`);
    return { boxes: boxes.length, crooked };
  });
}

const readingColumn = (page: Page): Locator => page.locator("[class*='reading']").filter({ has: page.locator("h1") });
