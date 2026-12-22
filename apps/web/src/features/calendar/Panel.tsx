import { X } from "lucide-react";
import { type KeyboardEvent as ReactKeyboardEvent, type ReactNode, useEffect, useId, useRef } from "react";
import { Icon } from "../../components/ui/Icon.tsx";
import styles from "./calendar.module.css";

/**
 * The panel of a meal or of an empty place, over the page: a sheet from the bottom on phones, a
 * drawer on the right on desktop, where the week stays as it was behind it (§13.2, §13.3). Escape,
 * «Chiudi» and a press outside close it and give focus back to what opened it. `full`: a sheet as
 * tall as the phone, possibly over a panel already open, for the wheel (calendario-proposte.md §12.6).
 */
export function Panel({ title, wide, full = false, onClose, children }: { title: string; wide: boolean; full?: boolean; onClose: () => void; children: ReactNode }) {
  const headingId = useId();
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    ref.current?.focus();
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Escape taken by something open inside, a list or a menu, closes only that.
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (full) e.preventDefault();
      onClose();
    };
    // The one on top hears it first, so the panel under it stays open.
    document.addEventListener("keydown", onKey, full);
    return () => document.removeEventListener("keydown", onKey, full);
  }, [onClose, full]);
  // The page behind stays still: a rule of ours in base.css, because the content security policy
  // refuses the <style> React Aria's own lock adds on iOS.
  useEffect(() => {
    const page = document.documentElement;
    // Locked already by the panel under this one, which will unlock it.
    if (page.dataset.scrollLock !== undefined) return;
    // The room of the scrollbar stays only where there was one, or the page would shift.
    page.dataset.scrollLock = window.innerWidth > page.clientWidth ? "gutter" : "";
    return () => void delete page.dataset.scrollLock;
  }, []);
  // Modal: Tab cycles inside it instead of reaching the week behind.
  const onKeyDown = (e: ReactKeyboardEvent<HTMLElement>) => {
    if (e.key !== "Tab") return;
    // A portal's events also reach the panel it was opened from, which would move the focus again.
    e.stopPropagation();
    const focusable = [...e.currentTarget.querySelectorAll<HTMLElement>("a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex='-1'])")]
      // Where Tab doesn't stop: the controls of closed rows, and React Aria's own hidden <select>.
      .filter((el) => el.tabIndex >= 0 && !el.closest("[hidden]"));
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (!first || !last) return;
    if (e.shiftKey && (document.activeElement === first || document.activeElement === ref.current)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };
  return (
    <>
      <div className={styles.backdrop} data-light={wide || undefined} data-full={full || undefined} onClick={onClose} aria-hidden="true" />
      <aside className={wide ? styles.drawer : styles.sheet} data-full={full || undefined} aria-labelledby={headingId} role="dialog" aria-modal onKeyDown={onKeyDown}>
        <header className={styles.panelHeader}>
          <h2 id={headingId} ref={ref} tabIndex={-1} className={styles.panelTitle}>
            {title}
          </h2>
          <button type="button" className={styles.iconButton} onClick={onClose} aria-label="Chiudi">
            <Icon as={X} size={20} />
          </button>
        </header>
        <div className={styles.panelBody}>{children}</div>
      </aside>
    </>
  );
}
