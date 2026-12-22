import type { DiscardReason, InventoryEventCreate, InventoryEventResult, PantryDetail, PantryLot, Unit } from "@boh/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { Button } from "../../components/ui/Button.tsx";
import { Segmented } from "../../components/ui/Segmented.tsx";
import { Select } from "../../components/ui/Select.tsx";
import { api, ApiError } from "../../lib/api.ts";
import { finishOperation, operationId } from "../../lib/operation.ts";
import { queryKeys } from "../../lib/queries.ts";
import { cap } from "../../lib/text.ts";
import f from "../forms.module.css";
import { parseAmount, qtyLabel, UNIT_OPTIONS } from "../pricing/format.ts";
import { useDraft } from "./drafts.ts";
import { REASON_LABEL } from "./lotEvents.ts";
import styles from "./pantry.module.css";
import { showPantry } from "./pantryCache.ts";

/** Omit that keeps each member of a union apart. */
type EventBody = InventoryEventCreate extends infer T ? (T extends unknown ? Omit<T, "operationId"> : never) : never;

const UNIT_DIMENSION: Record<Unit, string> = { mg: "mass", g: "mass", kg: "mass", ml: "volume", cl: "volume", l: "volume", piece: "count" };

/** `lost`: the row is about to change or go away with the reload, so the page has to say it. */
type OnFail = (message: string, lost: boolean) => void;

/**
 * One fact sent once (spec §21.5): the operation id survives a reload of the
 * tab for the same intent on the same version of the lot, and is dropped when
 * the server has it. `before` is the lot on screen when it was sent.
 */
function useLotEvent(pantryId: string, kind: string, onDone: (r: InventoryEventResult, before: PantryLot) => void, onFail: OnFail) {
  const qc = useQueryClient();
  const scopeOf = (lot: PantryLot) => `${kind}:${lot.id}:v${lot.version}`;
  return useMutation({
    mutationFn: ({ body, before }: { body: EventBody; before: PantryLot }) =>
      api<InventoryEventResult>(`/pantries/${pantryId}/inventory-events`, { method: "POST", body: { ...body, operationId: operationId(scopeOf(before)) } }),
    onSuccess: async (r, { before }) => {
      finishOperation(scopeOf(before));
      await showPantry(qc, pantryId, r.pantry);
      onDone(r, before);
    },
    onError: (err, { before }) => {
      const code = err instanceof ApiError ? err.code : null;
      // Already recorded (an answer lost on the way, then something else chosen), or the
      // lot changed elsewhere: the next intent starts fresh, and the list shows what is true.
      const lost = code === "IDEMPOTENCY_CONFLICT" || (err instanceof ApiError && err.status === 404);
      if (lost) {
        finishOperation(scopeOf(before));
        void qc.invalidateQueries({ queryKey: queryKeys.pantry(pantryId) });
      }
      onFail(
        code === "IDEMPOTENCY_CONFLICT"
          ? "Era già registrato: abbiamo ricaricato la dispensa."
          : err instanceof ApiError && err.status === 404
            ? "Questo ingrediente è cambiato o non c'è più: abbiamo ricaricato la dispensa."
            : (err as Error).message,
        lost,
      );
    },
  });
}

/** A lot that has just left the pantry: as it was, and the version it left with, to bring it back. */
export interface Gone {
  before: PantryLot;
  version: number;
  /** False when someone changed it just before: «as it was» on this screen would undo their change too. */
  undoable: boolean;
  how: "finished" | "discarded";
  /** More was thrown away than the pantry had. */
  short: boolean;
}

const goneFrom = (r: InventoryEventResult, before: PantryLot, how: Gone["how"]): Gone | null => {
  const after = r.pantry.lots.find((l) => l.id === before.id);
  if (after?.quantityState !== "absent") return null;
  // The event adds exactly one to the version of the lot it found, and nothing to one that
  // someone else had already finished: then the last event is theirs.
  const undoable = after.version === before.version + 1 && after.lastEvent?.byMe !== false;
  return { before, version: after.version, undoable, how, short: how === "discarded" && r.notSubtracted.length > 0 };
};

const HOW_LABEL: Record<Gone["how"], string> = { finished: "Finito", discarded: "Buttato" };
const goneText = (gone: Gone) => `${HOW_LABEL[gone.how]}: ${gone.before.ingredient.name}${gone.short ? ". Ce n'era meno di così: ora è finito" : ""}`;
/** The same, aloud, with what can be done about it. */
export const goneSaid = (gone: Gone) => `${goneText(gone)}. ${gone.undoable ? "Puoi annullare." : NOT_UNDOABLE}`;
const NOT_UNDOABLE = "Nel frattempo era cambiato qualcosa: se serve, lo correggi da «Finiti».";

/** «Finito» on one lot: a single tap, no confirmation; the row it leaves has «Annulla». */
export function FinishedButton({ pantryId, lot, describedBy, onDone, onFail }: { pantryId: string; lot: PantryLot; describedBy?: string | undefined; onDone: (gone: Gone) => void; onFail: (message: string | null, lost?: boolean) => void }) {
  const finish = useLotEvent(
    pantryId,
    "pantry-finished",
    (r, before) => {
      const gone = goneFrom(r, before, "finished");
      if (gone) onDone(gone);
    },
    (message, lost) => onFail(`Non abbiamo segnato finito ${lot.ingredient.name}. ${message}`, lost),
  );
  return (
    <Button
      variant="secondary"
      className={styles.lotButton}
      data-focus="done"
      // aria-disabled, not disabled: after an error the button still has the focus.
      aria-disabled={finish.isPending || undefined}
      aria-label={`Finito: ${lot.ingredient.name}`}
      aria-describedby={describedBy}
      onClick={() => {
        if (finish.isPending) return;
        onFail(null);
        finish.mutate({ body: { type: "finished", adjustments: [{ ingredientId: lot.ingredient.id, lotId: lot.id }] }, before: lot });
      }}
    >
      Finito
    </Button>
  );
}

/**
 * Where a finished food was, until the next one: «Finito: latte» and «Annulla». Taking it back is
 * a correction like the one from «Finiti» (frigo.md §4.3), to the lot exactly as it was.
 */
export function GoneRow({ pantryId, gone, problem, onUndone, onFail }: { pantryId: string; gone: Gone; problem: string | null; onUndone: () => void; onFail: (message: string | null, lost?: boolean) => void }) {
  const qc = useQueryClient();
  const { before, version } = gone;
  const name = before.ingredient.name;
  const undo = useMutation({
    mutationFn: () =>
      api<PantryDetail>(`/pantries/${pantryId}/lots/${before.id}`, {
        method: "PATCH",
        body: {
          expectedVersion: version,
          quantityState: before.quantityState,
          quantity: before.quantity,
          storage: before.storage,
          openedOn: before.openedOn,
          expiresOn: before.expiresOn,
          expirySource: before.expirySource,
          packageQuantity: before.packageQuantity,
          note: before.note,
        },
      }),
    onSuccess: async (data) => {
      await showPantry(qc, pantryId, data);
      onUndone();
    },
    onError: (err) => {
      const missing = err instanceof ApiError && err.status === 404;
      const changed = err instanceof ApiError && err.code === "VERSION_CONFLICT";
      if (missing || changed) void qc.invalidateQueries({ queryKey: queryKeys.pantry(pantryId) });
      onFail(
        missing
          ? `${cap(name)}: non abbiamo annullato, qualcun altro l'ha tolto dalla dispensa.`
          : changed
            ? `${cap(name)}: non abbiamo annullato, nel frattempo qualcun altro ha cambiato qualcosa. Ora vedi la dispensa aggiornata.`
            : `Non abbiamo annullato «${HOW_LABEL[gone.how]}»: ${name}. ${(err as Error).message}`,
        missing || changed,
      );
    },
  });
  return (
    <li className={styles.lot} data-lot={before.id} data-gone="">
      <div className={styles.lotMain}>
        <span className={styles.lotMeta}>
          {goneText(gone)}
          {gone.undoable ? (gone.short ? "." : null) : `. ${NOT_UNDOABLE}`}
        </span>
        {gone.undoable ? (
          <Button
            variant="secondary"
            className={styles.lotButton}
            data-focus="undo"
            aria-disabled={undo.isPending || undefined}
            aria-label={`Annulla «${HOW_LABEL[gone.how]}»: ${name}`}
            onClick={() => {
              if (undo.isPending) return;
              onFail(null);
              undo.mutate();
            }}
          >
            Annulla
          </Button>
        ) : null}
      </div>
      {problem ? <p className={f.error}>{problem}</p> : null}
    </li>
  );
}

/**
 * «Buttato» (frigo.md §4.3): right in the row, never a dialog. The reason is
 * optional and nothing is chosen for you, except «Scaduto» on a lot whose date
 * has passed. For a lot with a known quantity, «Tutto» or «Una parte».
 */
export function DiscardPanel({ pantryId, lot, onClose, onGone, onDone, onLost }: { pantryId: string; lot: PantryLot; onClose: () => void; onGone: (gone: Gone) => void; onDone: (message: string) => void; onLost: (message: string) => void }) {
  const { value: draft, set } = useDraft(lot.id, "discard", () => ({
    reason: (lot.expired ? "expired" : null) as DiscardReason | null,
    part: false,
    amount: "",
    unit: (lot.quantity?.unit ?? "g") as Unit,
  }));
  const { reason, amount, unit } = draft;
  // Someone may have written meanwhile that they don't know how much there is.
  const part = draft.part && lot.quantity !== null;
  const [tried, setTried] = useState(false);
  const ids = { how: useId(), amount: useId(), amountError: useId() };
  const value = parseAmount(amount);
  const [failed, setFailed] = useState<string | null>(null);
  const discard = useLotEvent(
    pantryId,
    "pantry-discarded",
    (r, before) => {
      const gone = goneFrom(r, before, "discarded");
      if (gone) onGone(gone);
      else onDone(`Buttato: ${lot.ingredient.name}${part && value ? ` (${qtyLabel({ value, unit })})` : ""}.`);
    },
    (message, lost) => (lost ? onLost(`Non abbiamo segnato buttato ${lot.ingredient.name}. ${message}`) : setFailed(message)),
  );
  const units = lot.quantity ? UNIT_OPTIONS.filter((o) => UNIT_DIMENSION[o.value] === UNIT_DIMENSION[lot.quantity!.unit]) : UNIT_OPTIONS;

  return (
    <form
      className={styles.lotEdit}
      aria-label={`Butta via ${lot.ingredient.name}`}
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        setTried(true);
        if (discard.isPending || (part && !value)) return;
        discard.mutate({ body: { type: "discarded", adjustments: [{ lotId: lot.id, quantity: part && value ? { value, unit } : null, reason }] }, before: lot });
      }}
    >
      <div className={styles.choiceGroup}>
        {/* The group below has the same name. */}
        <span className={f.label} aria-hidden="true">
          Perché? <span className={styles.optional}>(facoltativo)</span>
        </span>
        <Segmented
          fill="words"
          label="Perché? (facoltativo)"
          value={reason}
          onChange={(r) => set({ reason: r })}
          onClear={() => set({ reason: null })}
          pending={discard.isPending}
          options={(Object.keys(REASON_LABEL) as DiscardReason[]).map((r) => ({ value: r, label: REASON_LABEL[r] }))}
        />
      </div>
      {lot.quantity ? (
        <div className={styles.choiceGroup}>
          <span className={f.label} aria-hidden="true">
            Quanto?
          </span>
          <div className={styles.short}>
            <Segmented
              fill
              label="Quanto?"
              name={ids.how}
              value={part ? "part" : "all"}
              onChange={(v) => set({ part: v === "part" })}
              options={[
                { value: "all", label: `Tutto (${qtyLabel(lot.quantity)})` },
                { value: "part", label: "Una parte" },
              ]}
            />
          </div>
        </div>
      ) : null}
      {part ? (
        <div className={`${styles.qtyRow} ${styles.short}`}>
          <div className={f.field}>
            <label htmlFor={ids.amount} className={f.label}>
              Quanto ne hai buttato
            </label>
            <input
              id={ids.amount}
              className={f.input}
              inputMode="decimal"
              value={amount}
              aria-invalid={tried && !value}
              aria-describedby={tried && !value ? ids.amountError : undefined}
              onChange={(e) => set({ amount: e.target.value })}
              placeholder="es. 200"
            />
          </div>
          <Select label="Unità" value={unit} onChange={(v) => set({ unit: v as Unit })} options={units} className={styles.unitField} />
        </div>
      ) : null}
      {tried && part && !value ? (
        <p id={ids.amountError} className={f.error}>
          Indica quanto ne hai buttato, ad esempio 200.
        </p>
      ) : null}
      <div className={f.actions}>
        <Button type="submit" aria-disabled={discard.isPending || undefined}>
          {discard.isPending ? "Butto…" : "Butta via"}
        </Button>
        <Button variant="secondary" onClick={onClose}>
          Annulla
        </Button>
      </div>
      {discard.isError && failed ? (
        <p className={f.error} role="alert">
          {failed}
        </p>
      ) : null}
    </form>
  );
}
