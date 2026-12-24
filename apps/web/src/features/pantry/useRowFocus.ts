import { type RefObject, useEffect, useRef } from "react";

/** Where the focus was, and what was around it: enough to find a place for it if that goes away. */
interface Spot {
  el: Element;
  row: Element;
  id: string;
  /** The foods to try when this one is gone: the ones after it, then the ones before. */
  others: string[];
  titleId: string | null;
}

const rowOf = (id: string) => [...document.querySelectorAll<HTMLElement>(`[data-lot="${id}"]`)];

/** The first of these buttons that can take the focus: not inside a closed fold. */
function buttonOf(id: string, to: string): HTMLElement | null {
  const found = rowOf(id).map((row) => row.querySelector<HTMLElement>(`[data-focus="${to}"]`));
  return found.find((b) => b && !b.closest("details:not([open])")) ?? null;
}

function spotOf(target: EventTarget | null): Spot | null {
  const el = target instanceof Element ? target : null;
  const row = el?.closest("[data-lot]");
  if (!el || !row) return null;
  const ids = [...(row.parentElement?.children ?? [])].map((r) => r.getAttribute("data-lot") ?? "");
  const at = ids.indexOf(row.getAttribute("data-lot")!);
  return {
    el,
    row,
    id: ids[at]!,
    others: [...ids.slice(at + 1), ...ids.slice(0, at).reverse()],
    titleId: row.closest("section")?.getAttribute("aria-labelledby") ?? null,
  };
}

/**
 * The focus never falls to the top of the page when what had it goes away, whoever took it away:
 * you, someone else in the house, or an error. It goes to the button asked for with the returned
 * ref, else to the food's pencil, else to the next food's (never its «Finito»: a second Enter
 * would finish it), else to the title of the list, or of the first one left. If you moved on
 * meanwhile, it stays with you.
 */
export function useRowFocus(openId: string | null): RefObject<{ id: string; to: "undo" | "done" } | null> {
  const last = useRef<Spot | null>(null);
  const prefer = useRef<{ id: string; to: "undo" | "done" } | null>(null);
  useEffect(() => {
    // The click too: Safari does not focus a tapped button.
    const note = (e: Event) => {
      last.current = spotOf(e.target);
    };
    document.addEventListener("focusin", note);
    document.addEventListener("click", note, true);
    return () => {
      document.removeEventListener("focusin", note);
      document.removeEventListener("click", note, true);
    };
  }, []);
  useEffect(() => {
    const was = last.current;
    if (!was || was.el.isConnected) return;
    last.current = null;
    const wanted = prefer.current?.id === was.id ? prefer.current.to : null;
    prefer.current = null;
    if (document.activeElement && document.activeElement !== document.body) return;
    // The form is still there, only a part of it went away.
    if (was.row.isConnected && openId === was.id) return;
    const title = (was.titleId ? document.getElementById(was.titleId) : null) ?? document.getElementById("lots-title") ?? document.querySelector<HTMLElement>("[data-group-title]");
    const next = () => was.others.reduce<HTMLElement | null>((found, id) => found ?? buttonOf(id, "fix"), null);
    ((wanted ? buttonOf(was.id, wanted) : null) ?? buttonOf(was.id, "fix") ?? next() ?? title)?.focus();
  });
  return prefer;
}
