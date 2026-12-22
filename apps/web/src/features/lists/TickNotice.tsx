import type { ShoppingItem, ShoppingList } from "@boh/contracts";
import type { MouseEvent } from "react";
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
  const name = cap(item.name);
  const text = notice.gone
    ? "Non siamo riusciti a salvare la spunta: riprova."
    : notice.amount
      ? amountChangedText(notice.amount.seen, notice.amount.now)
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
    <div className={styles.rowNotice} role="alert">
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
  const name = notice.was?.item.name ?? null;
  return (
    <li className={styles.item}>
      <div className={styles.rowNotice} role="alert">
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

/** The next row; else the title of its section, or of the page when the section goes with this row. */
function focusAfter(button: HTMLElement) {
  const row = button.closest("li");
  const next = row?.nextElementSibling?.querySelector("input[type=checkbox], button");
  const title = row?.previousElementSibling ? row.closest("section")?.querySelector("h2") : null;
  focusOn(next ?? title ?? row?.closest("article")?.querySelector("h1"));
}

function focusOn(el: Element | null | undefined) {
  if (!(el instanceof HTMLElement)) return;
  if (/^H\d$/.test(el.tagName)) el.tabIndex = -1;
  el.focus();
}
