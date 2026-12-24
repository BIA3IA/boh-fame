import { useEffect } from "react";

/**
 * The page behind a panel or a window stays still: a rule of ours in base.css, because the content
 * security policy refuses the <style> React Aria's own lock adds on iOS.
 */
export function useScrollLock(): void {
  useEffect(() => {
    const page = document.documentElement;
    // Locked already by the panel under this one, which will unlock it.
    if (page.dataset.scrollLock !== undefined) return;
    // The room of the scrollbar stays only where there was one, or the page would shift.
    page.dataset.scrollLock = window.innerWidth > page.clientWidth ? "gutter" : "";
    return () => void delete page.dataset.scrollLock;
  }, []);
}
