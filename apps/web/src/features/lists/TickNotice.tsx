import type { ItemSeen, ShoppingItem, ShoppingList } from "@boh/contracts";
import { sameToBuy, seenOf } from "@boh/domain";
import { type MouseEvent, type RefObject, useEffect, useRef } from "react";
import { Button } from "../../components/ui/Button.tsx";
import { cap } from "../../lib/text.ts";
import f from "../forms.module.css";
import { authorLabel } from "../houses/data.ts";
import styles from "./lists.module.css";
import { amountChangedText, goneText } from "./text.ts";
import type { TickNotice } from "./tickNotices.ts";

/**
 * A tick that was not applied (§10.3), said inside the row it is about: somebody else changed it
 * while this person was offline, or the row asks for another amount. The person can put it back.
 */
export function RowNotice({ notice, item, onReapply, onDismiss }: { notice: TickNotice; item: ShoppingItem; onReapply: (() => void) | null; onDismiss: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  useKeptInView(box, notice);
  const name = cap(item.name);
  const text = notice.gone
    ? "Non siamo riusciti a salvare la spunta: riprova."
    : notice.failed
      ? `Spunta non salvata. ${notice.failed}`
      : notice.amount
        ? amountChangedText(notice.amount.seen, amountNow(notice, item))
        : item.checkedBy
          ? `Mentre eri senza rete ${authorLabel(item.checkedBy)} ha ${item.checked ? `spuntato «${name}»` : `tolto la spunta a «${name}»`}: abbiamo tenuto la sua.`
          : `Mentre eri senza rete la spunta di «${name}» è cambiata altrove: abbiamo tenuto quella.`;
  const again = notice.wanted ? "Spunta di nuovo" : "Togli di nuovo la spunta";
  // The buttons go with the notice: the focus goes to the tick they were about.
  const then = (act: () => void) => (e: MouseEvent) => {
    focusOn(e.currentTarget.closest("li")?.querySelector("input[type=checkbox]"));
    act();
  };
  return (
    <div ref={box} className={styles.rowNotice} role="alert">
      <p>{text}</p>
      <div className={f.actions}>
        {onReapply && item.checked !== notice.wanted ? (
          <Button variant="secondary" aria-label={`${again}: ${item.name}`} onClick={then(onReapply)}>
            {again}
          </Button>
        ) : null}
        <Button variant="secondary" aria-label={`Va bene: ${item.name}`} onClick={then(onDismiss)}>
          Va bene
        </Button>
      </div>
    </div>
  );
}

/** Where a row was that is no longer in the list, until the person has read it. `covered`: how this page calls what is in the pantry. */
export function GoneRow({ notice, list, covered, onDismiss }: { notice: TickNotice; list: ShoppingList; covered: string; onDismiss: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  useKeptInView(box, notice);
  const name = notice.was?.item.name ?? null;
  return (
    <li className={styles.item}>
      <div ref={box} className={styles.rowNotice} role="alert">
        <p>{goneText(name, list.coveredByPantry, covered)}</p>
        <div className={f.actions}>
          <Button
            variant="secondary"
            aria-label={name ? `Va bene: ${name}` : undefined}
            onClick={(e) => {
              focusAfter(e.currentTarget);
              onDismiss();
            }}
          >
            Va bene
          </Button>
        </div>
      </div>
    </li>
  );
}

/**
 * What the row asks for now: it may have changed again since the refusal, even back to what it was.
 * Until the row is read again the page still has the old one, and the server's answer is newer.
 */
function amountNow({ amount, was }: TickNotice, item: ShoppingItem): ItemSeen {
  const onScreen = seenOf(item);
  return sameToBuy(amount!.seen, onScreen) && item.version === was?.item.version ? amount!.now : onScreen;
}

/**
 * A row at the bottom of the screen opens its notice below the edge, or under the bottom bar: it is
 * brought in view, and once more when the list was read again (the rows above may have grown). Not
 * later: if the amount changes again, whoever is reading elsewhere stays there. Only next to a row
 * that is in sight, between the two bars: a notice found when the network is back does not move the page.
 */
function useKeptInView(box: RefObject<HTMLElement | null>, notice: TickNotice) {
  const { read } = notice;
  useEffect(() => {
    const said = box.current?.getBoundingClientRect();
    const row = box.current?.closest("li")?.getBoundingClientRect();
    if (!said || !row) return;
    const bars = getComputedStyle(document.documentElement);
    const top = Number.parseFloat(bars.scrollPaddingTop) || 0;
    const bottom = window.innerHeight - (Number.parseFloat(bars.scrollPaddingBottom) || 0);
    // Without the notice, that has just made the row taller; a row that is gone is only its notice.
    const end = said.top > row.top + SAME_LINE_PX ? said.top : row.bottom;
    if (end > top && row.top < bottom) box.current?.scrollIntoView?.({ block: "nearest" });
  }, [box, read]);
}

/** The space above a notice that is alone in its row. */
const SAME_LINE_PX = 20;

/** The nearest row, so that the page does not move: the next or the one before, first in the same section. The title of the page only when no row is left. */
function focusAfter(button: HTMLElement) {
  const row = button.closest("li");
  const page = row?.closest("article");
  if (!row || !page) return;
  // Not in a closed aisle: there it would not be seen.
  const rows = [...page.querySelectorAll(`:is(.${styles.department}, .${styles.aisle}) li.${styles.item}`)].filter((r) => !r.closest("[hidden]"));
  const at = rows.indexOf(row);
  const near = row.nextElementSibling ?? row.previousElementSibling ?? rows[at + 1] ?? rows[at - 1];
  focusOn(near?.querySelector("input[type=checkbox], button") ?? page.querySelector("h1"));
}

function focusOn(el: Element | null | undefined) {
  if (!(el instanceof HTMLElement)) return;
  if (el.tagName === "H1") el.tabIndex = -1;
  el.focus();
}
