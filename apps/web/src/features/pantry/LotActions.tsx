import type { DiscardReason, InventoryEventCreate, InventoryEventResult, PantryLot, Unit } from "@boh/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check } from "lucide-react";
import { useId, useState } from "react";
import { Button } from "../../components/ui/Button.tsx";
import { Icon } from "../../components/ui/Icon.tsx";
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

/** «Finito» on one lot: a single tap, no confirmation; a mistake is corrected from «Finiti». */
export function FinishedButton({ pantryId, lot, onDone }: { pantryId: string; lot: PantryLot; onDone: (message: string) => void }) {
  const finish = useLotEvent(
    pantryId,
    `pantry-finished:${lot.id}:v${lot.version}`,
    () => onDone(`Hai segnato finito: ${lot.ingredient.name}. Lo trovi tra i Finiti, dove puoi correggerlo.`),
    (message) => onDone(`Non abbiamo segnato finito ${lot.ingredient.name}. ${message}`),
  );
  return (
    <Button
      variant="secondary"
      className={styles.lotButton}
      disabled={finish.isPending}
      aria-label={`Finito: ${lot.ingredient.name}`}
      onClick={() => finish.mutate({ type: "finished", adjustments: [{ ingredientId: lot.ingredient.id, lotId: lot.id }] })}
    >
      <Icon as={Check} size={18} />
      Finito
    </Button>
  );
}

/**
 * «Buttato» (frigo.md §4.3): right in the row, never a dialog. The reason is
 * optional and nothing is chosen for you, except «Scaduto» on a lot whose date
 * has passed. For a lot with a known quantity, «Tutto» or «Una parte».
 */
export function DiscardPanel({ pantryId, lot, onClose, onDone }: { pantryId: string; lot: PantryLot; onClose: () => void; onDone: (message: string) => void }) {
  const [reason, setReason] = useState<DiscardReason | null>(lot.expired ? "expired" : null);
  const [part, setPart] = useState(false);
  const [amount, setAmount] = useState("");
  const [unit, setUnit] = useState<Unit>(lot.quantity?.unit ?? "g");
  const [tried, setTried] = useState(false);
  const ids = { reason: useId(), how: useId(), amount: useId(), amountError: useId() };
  const value = parseAmount(amount);
  const [failed, setFailed] = useState<string | null>(null);
  const discard = useLotEvent(
    pantryId,
    `pantry-discarded:${lot.id}:v${lot.version}`,
    (r) => {
      const thrown = part && value ? ` (${qtyLabel({ value, unit })})` : "";
      const missing = r.notSubtracted.length ? " Ce n'era meno di così: ora è finito." : "";
      onDone(`Buttato: ${lot.ingredient.name}${thrown}.${missing}`);
      onClose();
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
      <fieldset className={styles.choiceGroup}>
        <legend id={ids.reason} className={f.label}>
          Perché? <span className={styles.optional}>(facoltativo)</span>
        </legend>
        <div className={styles.choices}>
          {(Object.keys(REASON_LABEL) as DiscardReason[]).map((r) => (
            <button key={r} type="button" className={styles.choice} aria-pressed={reason === r} disabled={discard.isPending} onClick={() => setReason((cur) => (cur === r ? null : r))}>
              {REASON_LABEL[r]}
            </button>
          ))}
        </div>
      </fieldset>
      {lot.quantity ? (
        <fieldset className={styles.choiceGroup}>
          <legend className={f.label}>Quanto?</legend>
          <div className={`${styles.segmented} ${styles.short}`}>
            <label className={styles.segment}>
              <input type="radio" name={ids.how} checked={!part} onChange={() => setPart(false)} />
              <span>Tutto ({qtyLabel(lot.quantity)})</span>
            </label>
            <label className={styles.segment}>
              <input type="radio" name={ids.how} checked={part} onChange={() => setPart(true)} />
              <span>Una parte</span>
            </label>
          </div>
        </fieldset>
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
