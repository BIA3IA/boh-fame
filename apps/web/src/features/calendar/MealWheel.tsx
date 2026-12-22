import type { Meal, WheelScope } from "@boh/contracts";
import { defaultWheelScope, wheelSlices } from "@boh/domain";
import { type RefObject, useEffect, useRef, useState } from "react";
import { FortuneWheel } from "../../components/wheel/FortuneWheel.tsx";
import { Button } from "../../components/ui/Button.tsx";
import { revealResult } from "../../components/wheel/reveal.ts";
import { Segmented } from "../../components/ui/Segmented.tsx";
import f from "../forms.module.css";
import { drawLine, optionsOf } from "./choice.ts";
import type { WheelShow } from "./wheel-show.ts";
import own from "./options.module.css";

/**
 * The wheel of one meal (docs/algoritmi/calendario-proposte.md §12.6): what goes on it, «Gira», and
 * once it stops the result with «Annulla» and «Chiudi». The server draws; this only turns to the
 * slice it said. `asked`: opened by the reader. For who finds it turning, by another phone or by the
 * deadline, the page neither scrolls nor moves the focus.
 */
export function MealWheel({ meal, show, asked, full, spinning, message, undoing, onSpin, onSettled, onUndo, onClose, undoRef, titleRef }: {
  meal: Meal;
  show: WheelShow | null;
  asked: boolean;
  /** In the sheet as tall as the phone, which has its own «Chiudi». */
  full: boolean;
  spinning: boolean;
  message: string | null;
  undoing: boolean;
  onSpin: (scope: WheelScope) => void;
  onSettled: () => void;
  /** Only for who spun, for 10 seconds. */
  onUndo: (() => void) | null;
  onClose: () => void;
  undoRef: RefObject<HTMLButtonElement | null>;
  titleRef: RefObject<HTMLParagraphElement | null>;
}) {
  const [picked, setPicked] = useState<WheelScope | null>(null);
  const options = optionsOf(meal);
  const all = wheelSlices(options, "all");
  const tied = wheelSlices(options, "tied");
  const scope: WheelScope = picked === "all" || tied.length === 0 ? "all" : (picked ?? defaultWheelScope(options));
  const slices = scope === "tied" ? tied : all;
  const draw = show?.draw ?? null;
  const entries = draw ? draw.entries.map((e) => ({ id: e.optionId, label: e.title })) : slices.map((o) => ({ id: o.id, label: o.title }));
  const turning = spinning || (draw !== null && !show!.settled);
  const winner = show?.settled ? draw!.entries[draw!.winnerIndex]! : null;
  const canSpin = !turning && slices.length > 0;

  // «Gira» goes when the wheel stops: what one may want next takes its focus.
  const focused = useRef<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!winner || !asked || focused.current === draw!.id) return;
    focused.current = draw!.id;
    const target = undoRef.current ?? titleRef.current;
    if (!target) return;
    // The focus alone scrolls the least to reach «Annulla», and that can take the pointer and the slice
    // out of view: it moves nothing, and the page moves only as far as the result needs.
    target.focus({ preventScroll: true });
    const stage = root.current?.querySelector("[data-wheel-stage]");
    if (stage) revealResult(stage, target);
  });

  return (
    <div ref={root} className={own.wheel} data-full={full || undefined}>
      {draw === null && tied.length > 0 && tied.length < all.length ? (
        <Segmented
          fill
          label="Quali opzioni vanno sulla ruota"
          options={[
            { value: "tied", label: `Solo le pari (${tied.length})` },
            { value: "all", label: `Tutte (${all.length})` },
          ]}
          value={scope}
          onChange={setPicked}
          pending={spinning}
        />
      ) : null}
      {entries.length > 0 ? (
        <FortuneWheel
          stacked
          entries={entries}
          winnerIndex={draw?.winnerIndex ?? null}
          spinId={draw?.id}
          // Already stopped when it is drawn again, as when the phone is turned: it stays there.
          instant={show?.settled ?? false}
          follow={asked}
          onSettled={onSettled}
          label={draw?.automatic ? "Ruota della scadenza" : "Ruota del pasto"}
        />
      ) : null}
      <div className={own.wheelFoot}>
        {message ? (
          <p className={f.error} role="alert">
            {message}
          </p>
        ) : null}
        {winner ? (
          <div className={`${own.wheelWinner} brand-surface`}>
            <p className={own.wheelKicker}>{draw!.automatic ? "Pari alla scadenza: ha deciso la ruota" : "Ha deciso la ruota"}</p>
            <p ref={titleRef} tabIndex={-1} className={own.wheelTitle}>
              {winner.title}
            </p>
            <p className={own.wheelBy}>{drawLine(draw!, { brief: true })}.</p>
          </div>
        ) : slices.length === 0 && draw === null ? (
          <p className={f.hint}>Per la ruota servono almeno due opzioni.</p>
        ) : meal.houseId ? (
          <p className={f.hint}>Decide la ruota: il risultato vale per tutta la casa.</p>
        ) : null}
        <div className={`${own.wheelActions} fill-rows`}>
          {winner || (!asked && turning) || (draw === null && slices.length === 0) ? null : (
            <Button aria-disabled={!canSpin || undefined} onClick={() => (canSpin ? onSpin(scope) : undefined)}>
              {turning ? "La ruota gira…" : "Gira"}
            </Button>
          )}
          {winner && onUndo ? (
            <Button ref={undoRef} variant="secondary" onClick={onUndo} disabled={undoing}>
              Annulla
            </Button>
          ) : null}
          {winner || (asked && !full) ? (
            <Button variant="secondary" onClick={onClose}>
              Chiudi
            </Button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
