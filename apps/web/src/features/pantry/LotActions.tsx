import type { DiscardReason, InventoryEventCreate, InventoryEventResult, PantryDetail, PantryLot, Unit } from "@boh/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { Button } from "../../components/ui/Button.tsx";
import { Segmented } from "../../components/ui/Segmented.tsx";
import { Select } from "../../components/ui/Select.tsx";
import { api, ApiError } from "../../lib/api.ts";
import { finishOperation, operationId } from "../../lib/operation.ts";
import { queryKeys } from "../../lib/queries.ts";
import f from "../forms.module.css";
import { parseAmount, qtyLabel, UNIT_OPTIONS } from "../pricing/format.ts";
import { REASON_LABEL } from "./lotEvents.ts";
import styles from "./pantry.module.css";

/** Omit that keeps each member of a union apart. */
type EventBody = InventoryEventCreate extends infer T ? (T extends unknown ? Omit<T, "operationId"> : never) : never;

const UNIT_DIMENSION: Record<Unit, string> = { mg: "mass", g: "mass", kg: "mass", ml: "volume", cl: "volume", l: "volume", piece: "count" };

/**
 * One fact sent once (spec §21.5): the operation id survives a reload of the
 * tab for the same intent on the same version of the lot, and is dropped when
 * the server has it.
 */
function useLotEvent(pantryId: string, scope: string, onDone: (r: InventoryEventResult) => void, onFail: (message: string) => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: EventBody) =>
      api<InventoryEventResult>(`/pantries/${pantryId}/inventory-events`, { method: "POST", body: { ...body, operationId: operationId(scope) } }),
    onSuccess: (r) => {
      finishOperation(scope);
      qc.setQueryData(queryKeys.pantry(pantryId), r.pantry);
      void qc.invalidateQueries({ queryKey: queryKeys.quotes });
      onDone(r);
    },
    onError: (err) => {
      const code = err instanceof ApiError ? err.code : null;
      // Already recorded (an answer lost on the way, then something else chosen), or the
      // lot changed elsewhere: the next intent starts fresh, and the list shows what is true.
      if (code === "IDEMPOTENCY_CONFLICT" || (err instanceof ApiError && err.status === 404)) {
        finishOperation(scope);
        void qc.invalidateQueries({ queryKey: queryKeys.pantry(pantryId) });
      }
      onFail(
        code === "IDEMPOTENCY_CONFLICT"
          ? "Era già registrato: abbiamo ricaricato la dispensa."
          : err instanceof ApiError && err.status === 404
            ? "Questo ingrediente è cambiato o non c'è più: abbiamo ricaricato la dispensa."
            : (err as Error).message,
      );
    },
  });
}

/** A lot that has just left the pantry: as it was, and the version it left with, to bring it back. */
export interface Gone {
  before: PantryLot;
  version: number;
  how: "finished" | "discarded";
  /** More was thrown away than the pantry had. */
  short: boolean;
}

const goneFrom = (r: InventoryEventResult, before: PantryLot, how: Gone["how"]): Gone | null => {
  const after = r.pantry.lots.find((l) => l.id === before.id);
  return after?.quantityState === "absent" ? { before, version: after.version, how, short: r.notSubtracted.length > 0 } : null;
};

/** «Finito» on one lot: a single tap, no confirmation; the row it leaves has «Annulla». */
export function FinishedButton({ pantryId, lot, onDone, onFail }: { pantryId: string; lot: PantryLot; onDone: (gone: Gone) => void; onFail: (message: string | null) => void }) {
  const finish = useLotEvent(
    pantryId,
    `pantry-finished:${lot.id}:v${lot.version}`,
    (r) => {
      const gone = goneFrom(r, lot, "finished");
      if (gone) onDone(gone);
    },
    (message) => onFail(`Non abbiamo segnato finito ${lot.ingredient.name}. ${message}`),
  );
  return (
    <Button
      variant="secondary"
      className={styles.lotButton}
      data-focus="done"
      // aria-disabled, not disabled: after an error the button still has the focus.
      aria-disabled={finish.isPending || undefined}
      aria-label={`Finito: ${lot.ingredient.name}`}
      onClick={() => {
        if (finish.isPending) return;
        onFail(null);
        finish.mutate({ type: "finished", adjustments: [{ ingredientId: lot.ingredient.id, lotId: lot.id }] });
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
export function GoneRow({ pantryId, gone, onUndone }: { pantryId: string; gone: Gone; onUndone: () => void }) {
  const qc = useQueryClient();
  const { before, version } = gone;
  const word = gone.how === "finished" ? "Finito" : "Buttato";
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
    onSuccess: (data) => {
      qc.setQueryData(queryKeys.pantry(pantryId), data);
      void qc.invalidateQueries({ queryKey: queryKeys.quotes });
      onUndone();
    },
    onError: (err) => {
      if (err instanceof ApiError && (err.code === "VERSION_CONFLICT" || err.status === 404)) void qc.invalidateQueries({ queryKey: queryKeys.pantry(pantryId) });
    },
  });
  return (
    <li className={styles.lot} data-lot={before.id} data-gone="">
      <div className={styles.lotMain}>
        <span className={styles.lotMeta}>
          {word}: {before.ingredient.name}
          {gone.short && gone.how === "discarded" ? ". Ce n'era meno di così: ora è finito." : null}
        </span>
        <Button
          variant="secondary"
          className={styles.lotButton}
          data-focus="undo"
          aria-disabled={undo.isPending || undefined}
          aria-label={`Annulla «${word}»: ${before.ingredient.name}`}
          onClick={() => {
            if (!undo.isPending) undo.mutate();
          }}
        >
          Annulla
        </Button>
      </div>
      {undo.isError ? (
        <p className={f.error} role="alert">
          {(undo.error as Error).message}
        </p>
      ) : null}
    </li>
  );
}

/**
 * «Buttato» (frigo.md §4.3): right in the row, never a dialog. The reason is
 * optional and nothing is chosen for you, except «Scaduto» on a lot whose date
 * has passed. For a lot with a known quantity, «Tutto» or «Una parte».
 */
export function DiscardPanel({ pantryId, lot, onClose, onGone, onDone }: { pantryId: string; lot: PantryLot; onClose: () => void; onGone: (gone: Gone) => void; onDone: (message: string) => void }) {
  const [reason, setReason] = useState<DiscardReason | null>(lot.expired ? "expired" : null);
  const [part, setPart] = useState(false);
  const [amount, setAmount] = useState("");
  const [unit, setUnit] = useState<Unit>(lot.quantity?.unit ?? "g");
  const [tried, setTried] = useState(false);
  const ids = { how: useId(), amount: useId(), amountError: useId() };
  const value = parseAmount(amount);
  const [failed, setFailed] = useState<string | null>(null);
  const discard = useLotEvent(
    pantryId,
    `pantry-discarded:${lot.id}:v${lot.version}`,
    (r) => {
      const gone = goneFrom(r, lot, "discarded");
      if (gone) onGone(gone);
      else onDone(`Buttato: ${lot.ingredient.name}${part && value ? ` (${qtyLabel({ value, unit })})` : ""}.`);
    },
    setFailed,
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
        if (part && !value) return;
        discard.mutate({ type: "discarded", adjustments: [{ lotId: lot.id, quantity: part && value ? { value, unit } : null, reason }] });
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
          onChange={setReason}
          onClear={() => setReason(null)}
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
              onChange={(v) => setPart(v === "part")}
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
              onChange={(e) => setAmount(e.target.value)} placeholder="es. 200" />
          </div>
          <Select label="Unità" value={unit} onChange={(v) => setUnit(v as Unit)} options={units} className={styles.unitField} />
        </div>
      ) : null}
      {tried && part && !value ? (
        <p id={ids.amountError} className={f.error}>
          Indica quanto ne hai buttato, ad esempio 200.
        </p>
      ) : null}
      <div className={f.actions}>
        <Button type="submit" disabled={discard.isPending}>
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
