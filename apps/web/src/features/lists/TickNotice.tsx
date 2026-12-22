import type { ShoppingItem, ShoppingList } from "@boh/contracts";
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
  useKeptInView(box, item);
  const name = cap(item.name);
  const text = notice.gone
    ? "Non siamo riusciti a salvare la spunta: riprova."
    : notice.failed
      ? `Spunta non salvata. ${notice.failed}`
      : notice.amount
        ? amountChangedText(notice.amount.seen, amountNow(notice.amount, item))
        : item.checkedBy
          ? `Mentre eri senza rete ${authorLabel(item.checkedBy)} ha ${item.checked ? `spuntato «${name}»` : `tolto la spunta a «${name}»`}: abbiamo tenuto la sua.`
          : `Mentre eri senza rete la spunta di «${name}» è cambiata altrove: abbiamo tenuto quella.`;
  const again = notice.wanted ? "Spunta di nuovo" : "Togli di nuovo la spunta";
  // The buttons go with the notice: the focus goes to the tick they were about.
  const then = (act: () => void) => (e: MouseEvent) => {
    focusOn(e.currentTarget.closest("li")?.querySelector("input[type=checkbox]:enabled, button[aria-expanded]"));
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
  useKeptInView(box, null);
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

/** What the row asks for now: it may have changed again since the refusal, or not have been read again yet. */
function amountNow({ seen, now }: NonNullable<TickNotice["amount"]>, item: ShoppingItem) {
  const onScreen = seenOf(item);
  return sameToBuy(seen, onScreen) ? now : onScreen;
}

/**
 * A row at the bottom of the screen opens its notice below the edge, or under the bottom bar: it is
 * brought in view, again when the row is read again (the rows above may have grown). Only next to a row that is
 * on screen: a notice elsewhere, found when the network is back, does not move the page.
 */
function useKeptInView(box: RefObject<HTMLElement | null>, item: ShoppingItem | null) {
  useEffect(() => {
    const row = box.current?.closest("li")?.getBoundingClientRect();
    if (row && row.bottom > 0 && row.top < window.innerHeight) box.current?.scrollIntoView?.({ block: "nearest" });
  }, [box, item]);
}

/**
 * The next row; else the title of its section. When the section goes with this row, the nearest row
 * in the others: the title of the page, far above, only when no row is left.
 */
function focusAfter(button: HTMLElement) {
  const row = button.closest("li");
  const page = row?.closest("article");
  if (!row || !page) return;
  const next = row.nextElementSibling?.querySelector("input[type=checkbox], button");
  const title = row.previousElementSibling ? row.closest("section")?.querySelector("h2") : null;
  const others = [...page.querySelectorAll(`section.${styles.department} li input[type=checkbox]`)];
  const after = others.find((el) => row.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);
  focusOn(next ?? title ?? after ?? others.at(-1) ?? page.querySelector("h1"));
}

function focusOn(el: Element | null | undefined) {
  if (!(el instanceof HTMLElement)) return;
  if (/^H\d$/.test(el.tagName)) el.tabIndex = -1;
  el.focus();
}
