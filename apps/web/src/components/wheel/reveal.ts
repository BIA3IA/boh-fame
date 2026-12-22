/**
 * Keeps the wheel on screen while the page moves for something else. The drawer and the sheet scroll
 * on their own and have a sticky header (`scroll-padding-top`) and foot (`scroll-padding-bottom`), so
 * «on screen» is the part of the scroller those leave free, not the whole window.
 */

export type Band = { top: number; bottom: number };

const GAP = 8;

/** The nearest ancestor that scrolls on its own, or null when the window does. */
export function scrollerOf(el: Element): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const { overflowY } = getComputedStyle(p);
    if (overflowY === "auto" || overflowY === "scroll") return p;
  }
  return null;
}

const px = (v: string) => {
  const n = Number.parseFloat(v);
  return Number.isFinite(n) ? n : 0;
};

/** The part of the scroller that is free to read: inside its box, past the sticky header and foot. */
export function visibleBand(scroller: HTMLElement | null): Band {
  if (!scroller) return { top: 0, bottom: window.innerHeight };
  const box = scroller.getBoundingClientRect();
  const style = getComputedStyle(scroller);
  return { top: box.top + px(style.scrollPaddingTop), bottom: box.bottom - px(style.scrollPaddingBottom) };
}

/**
 * How far to scroll down (negative: up) to show `targetBottom` without the top of the wheel
 * (`stageTop`, where its pointer is) leaving the band. When both cannot fit, the wheel wins.
 */
export function scrollAmount(band: Band, stageTop: number, targetBottom: number): number {
  const need = Math.max(0, targetBottom - band.bottom);
  const room = stageTop - (band.top + GAP);
  return Math.min(need, room);
}

/** Scrolls `scroller` (or the window) by `delta` pixels, without motion when it is asked to be calm. */
export function scrollByAmount(scroller: HTMLElement | null, delta: number) {
  if (Math.abs(delta) < 1) return;
  const behavior: ScrollBehavior = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
  if (scroller) scroller.scrollTo?.({ top: scroller.scrollTop + delta, behavior });
  else window.scrollBy?.({ top: delta, behavior });
}

/** After a result appears: shows `target` (the focus goes there) and keeps the wheel's pointer in view. */
export function revealResult(stage: Element, target: Element) {
  const scroller = scrollerOf(stage);
  const delta = scrollAmount(visibleBand(scroller), stage.getBoundingClientRect().top, target.getBoundingClientRect().bottom);
  scrollByAmount(scroller, delta);
}
