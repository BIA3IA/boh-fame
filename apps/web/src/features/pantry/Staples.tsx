import type { Dimension, IngredientRef, PantryDetail, PantryOutlook, PantryStaple, Quantity, RestockItem, Unit } from "@boh/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Pencil, Plus } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router";
import { IngredientPicker } from "../../components/ingredients/IngredientPicker.tsx";
import { Button } from "../../components/ui/Button.tsx";
import { Disclosure } from "../../components/ui/Disclosure.tsx";
import { Icon } from "../../components/ui/Icon.tsx";
import { Pieces } from "../../components/ui/Pieces.tsx";
import { Select } from "../../components/ui/Select.tsx";
import { ErrorState } from "../../components/ui/Status.tsx";
import { api, ApiError } from "../../lib/api.ts";
import { basicsQuery, pantryOutlookQuery, queryKeys } from "../../lib/queries.ts";
import { cap } from "../../lib/text.ts";
import f from "../forms.module.css";
import { houseLabel } from "../houses/data.ts";
import { parseAmount, qtyLabel, UNIT_OPTIONS } from "../pricing/format.ts";
import { lastEventLabel } from "./lotEvents.ts";
import styles from "./pantry.module.css";

/**
 * The pantry's outlook, reloaded each time the pantry is: a «Finito», a purchase or a correction
 * moves «Da ricomprare» (docs/algoritmi/frigo.md §5.5), and in a house the pantry's polling also
 * brings what other members changed that is not in the pantry's version: the staples, the lists.
 */
export function usePantryOutlook(pantryId: string, pantryUpdatedAt: number) {
  const qc = useQueryClient();
  const outlook = useQuery(pantryOutlookQuery(pantryId));
  const seen = useRef(pantryUpdatedAt);
  useEffect(() => {
    if (pantryUpdatedAt === 0 || seen.current === pantryUpdatedAt) return;
    const first = seen.current === 0;
    seen.current = pantryUpdatedAt;
    if (!first) void qc.invalidateQueries({ queryKey: queryKeys.pantryOutlook(pantryId) });
  }, [qc, pantryId, pantryUpdatedAt]);
  return outlook;
}

/** Why it is to buy again, in one calm line; who and when come from the «Finito» or «Buttato». */
export function restockReasonText(r: Pick<RestockItem, "reason" | "recorded" | "threshold" | "lastEvent">, now = new Date()): string {
  if ((r.reason === "finished" || r.reason === "discarded") && r.lastEvent) return lastEventLabel(r.lastEvent, now);
  if (r.reason === "finished") return "Finito";
  if (r.reason === "discarded") return "Buttato";
  if (r.reason === "missing") return "Non è in dispensa";
  return r.recorded && r.threshold ? `Ne risultano ${qtyLabel(r.recorded)}, la soglia è ${qtyLabel(r.threshold)}` : "Sotto la soglia";
}

/**
 * «Da ricomprare» (frigo.md §5.5, §8.2): the staples that are finished, thrown away, missing or
 * under their threshold, from facts only. Nothing to choose here: the next list proposes them.
 */
export function RestockFold({ outlook }: { outlook: PantryOutlook }) {
  if (outlook.restock.length === 0) return null;
  return (
    <Disclosure title={`Da ricomprare ${outlook.restock.length}`} hint={cap(outlook.restock.map((r) => r.ingredient.name).join(", "))}>
      <p className={f.hint}>Le cose da tenere sempre che sono finite o sotto la soglia: la prossima lista della spesa con questa dispensa le propone.</p>
      <ul className={styles.rows}>
        {outlook.restock.map((r) => (
          <li key={r.ingredient.id} className={styles.row}>
            <span className={styles.rowName}>{cap(r.ingredient.name)}</span>
            <span className={styles.rowMeta}>{restockReasonText(r)}</span>
            {r.suggested ? <span className={styles.rowMeta}>da comprare: {qtyLabel(r.suggested)}</span> : null}
            {r.inList ? (
              <span className={styles.rowMeta}>
                già nella lista <Link to={`/liste/${r.inList.id}`}>«{r.inList.name}»</Link>
              </span>
            ) : null}
          </li>
        ))}
      </ul>
    </Disclosure>
  );
}

/** The unit a new threshold starts in: one the server accepts for that ingredient. */
const DEFAULT_UNIT: Record<Dimension, Unit> = { mass: "g", volume: "ml", count: "piece" };

/** «Avvisami sotto…»: a number and a unit, or none (only when it is finished). */
function ThresholdForm({ staple, busy, onSave, onCancel, children }: { staple: PantryStaple; busy: boolean; onSave: (threshold: Quantity | null) => void; onCancel: () => void; children: ReactNode }) {
  const amountId = useId();
  const start = staple.threshold ?? staple.recorded;
  const [amount, setAmount] = useState(staple.threshold ? staple.threshold.value.replace(".", ",") : "");
  const [unit, setUnit] = useState<Unit>(start && UNIT_OPTIONS.some((o) => o.value === start.unit) ? start.unit : DEFAULT_UNIT[staple.ingredient.dimension ?? "mass"]);
  const value = parseAmount(amount);
  return (
    <form
      className={styles.stapleEdit}
      aria-label={`Soglia di ${staple.ingredient.name}`}
      onSubmit={(e) => {
        e.preventDefault();
        if (value) onSave({ value, unit });
      }}
    >
      <div className={styles.qtyRow}>
        <div className={f.field}>
          <label htmlFor={amountId} className={f.label}>
            Avvisami sotto
          </label>
          <input id={amountId} className={f.input} inputMode="decimal" value={amount} placeholder="es. 500" onChange={(e) => setAmount(e.target.value)} />
        </div>
        <Select label="Unità" value={unit} onChange={(v) => setUnit(v as Unit)} options={UNIT_OPTIONS} className={styles.unitField} />
      </div>
      <div className={f.actions}>
        <Button type="submit" disabled={busy || !value}>
          Salva
        </Button>
        {staple.threshold ? (
          <Button variant="secondary" disabled={busy} onClick={() => onSave(null)}>
            Senza soglia
          </Button>
        ) : null}
        <Button variant="secondary" onClick={onCancel}>
          Annulla
        </Button>
        {children}
      </div>
    </form>
  );
}

/** One of the basics: whether it is there, and when to say so; the pencil opens the threshold. */
function StapleRow({ pantryId, staple, inPantry, onRemoved }: { pantryId: string; staple: PantryStaple; inPantry: boolean; onRemoved: () => void }) {
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const save = useMutation({
    mutationFn: (threshold: Quantity | null) =>
      api<PantryOutlook>(`/pantries/${pantryId}/staples/${staple.ingredient.id}`, { method: "PUT", body: { threshold, expectedVersion: staple.version } }),
    onSuccess: (data) => {
      qc.setQueryData(queryKeys.pantryOutlook(pantryId), data);
    },
    onError: (err) => {
      if (err instanceof ApiError && err.code === "VERSION_CONFLICT") void qc.invalidateQueries({ queryKey: queryKeys.pantryOutlook(pantryId) });
    },
  });
  const remove = useMutation({
    mutationFn: () => api<void>(`/pantries/${pantryId}/staples/${staple.ingredient.id}`, { method: "DELETE" }),
    onSuccess: () => {
      onRemoved();
      void qc.invalidateQueries({ queryKey: queryKeys.pantryOutlook(pantryId) });
    },
  });
  const error = save.error ?? remove.error;
  const name = staple.ingredient.name;
  const pencil = useRef<HTMLButtonElement>(null);
  const close = () => {
    setEditing(false);
    pencil.current?.focus();
  };
  return (
    <li className={styles.lot} data-staple="">
      <div className={styles.lotMain}>
        <span className={styles.lotText}>
          <span className={styles.lotName}>{cap(name)}</span>
          <Pieces
            className={styles.lotMeta}
            parts={[inPantry ? "ce l'hai" : "non ce l'hai", staple.threshold ? `avvisami sotto ${qtyLabel(staple.threshold)}` : "avvisami quando finisce"]}
          />
        </span>
        <Button
          ref={pencil}
          variant="secondary"
          className={styles.iconButton}
          data-focus="threshold"
          aria-expanded={editing}
          aria-label={`Soglia: ${name}`}
          title="Soglia"
          onClick={() => {
            save.reset();
            setEditing((v) => !v);
          }}
        >
          <Icon as={Pencil} size={18} />
        </Button>
      </div>
      {editing ? (
        <ThresholdForm staple={staple} busy={save.isPending || remove.isPending} onSave={(t) => save.mutate(t, { onSuccess: close })} onCancel={close}>
          <Button variant="danger" className={styles.pushEnd} aria-label={`Non tenere sempre: ${name}`} disabled={remove.isPending} onClick={() => remove.mutate()}>
            Non tenere sempre
          </Button>
        </ThresholdForm>
      ) : null}
      {error ? (
        <p className={f.error} role="alert">
          {error instanceof ApiError && error.code === "VERSION_CONFLICT" ? "La soglia è stata cambiata da un'altra parte: l'abbiamo ricaricata, riprova." : (error as Error).message}
        </p>
      ) : null}
    </li>
  );
}

/** The field that adds a staple, not the ones in the thresholds above it. */
const ADD_INPUT = "[data-staple-add] input";

/**
 * «Le basi» (frigo.md §5.1): you choose what must never be missing. The catalogue's basics are
 * only proposals, off until you tap them (spec §10.3). In a house these are the house's: anyone
 * in it changes them (§8.3). `children`: what else is about the basics; it needs no outlook, so
 * it is there even when that does not load.
 */
export function StaplesFold({ pantry, outlook, error, onRetry, children }: { pantry: PantryDetail; outlook: PantryOutlook | undefined; error: unknown; onRetry: () => void; children?: ReactNode }) {
  const qc = useQueryClient();
  const basics = useQuery(basicsQuery);
  const [ingredient, setIngredient] = useState<IngredientRef | null>(null);
  const [pickerKey, setPickerKey] = useState(0);
  const staples = outlook?.staples ?? [];
  const total = staples.length;
  const inside = useRef<HTMLDivElement>(null);
  // The row or the proposal just tapped goes away: the focus goes to the one that takes its place.
  const refocus = useRef<{ list: string; index: number } | null>(null);
  useEffect(() => {
    const at = refocus.current;
    refocus.current = null;
    if (!at || (document.activeElement && document.activeElement !== document.body)) return;
    const left = inside.current?.querySelectorAll<HTMLElement>(at.list);
    (left?.[Math.min(at.index, left.length - 1)] ?? inside.current?.querySelector<HTMLElement>(ADD_INPUT))?.focus();
  }, [total]);
  const marked = new Set(staples.map((s) => s.ingredient.id));
  const have = new Set(pantry.lots.filter((l) => l.quantityState !== "absent").map((l) => l.ingredient.id));
  const missing = staples.filter((s) => !have.has(s.ingredient.id)).map((s) => s.ingredient.name);
  const mark = useMutation({
    mutationFn: (ingredientId: string) => api<PantryOutlook>(`/pantries/${pantry.id}/staples/${ingredientId}`, { method: "PUT", body: {} }),
    onSuccess: (data) => {
      qc.setQueryData(queryKeys.pantryOutlook(pantry.id), data);
      setIngredient(null);
      setPickerKey((k) => k + 1);
    },
  });
  const proposals = (basics.data?.items ?? []).filter((b) => !marked.has(b.id));
  const purpose = `Quello che non deve mai mancare${pantry.owner.kind === "house" ? ` in ${houseLabel(pantry.owner.houseName)}` : ""}: quando finisce te lo mettiamo tra le cose da ricomprare.`;
  if (!outlook) {
    return (
      <Disclosure title="Le basi" hint={error ? "Non siamo riusciti a caricare quelle da tenere sempre" : purpose}>
        <div ref={inside} className={styles.staples}>
          {error ? (
            <>
              <p className={f.hint}>Non sappiamo dirti quali cose tieni sempre e cosa c'è da ricomprare. Il resto della dispensa funziona.</p>
              <ErrorState
                error={error}
                onRetry={() => {
                  // The button goes away while it tries again: the focus waits on the fold's title.
                  inside.current?.closest("details")?.querySelector("summary")?.focus();
                  onRetry();
                }}
              />
            </>
          ) : (
            <p className={f.hint}>Carichiamo quelle da tenere sempre…</p>
          )}
          {children}
        </div>
      </Disclosure>
    );
  }
  return (
    <Disclosure
      title={total > 0 ? `Le basi: ne hai ${total - missing.length} su ${total}` : "Le basi"}
      hint={total === 0 ? purpose : missing.length > 0 ? `${missing.length === 1 ? "Manca" : "Mancano"}: ${missing.join(", ")}` : "Ci sono tutte"}
    >
      <div ref={inside} className={styles.staples}>
        {total > 0 ? <p className={f.hint}>{purpose}</p> : null}
        {total > 0 ? (
          <ul className={styles.lots}>
            {staples.map((s, i) => (
              <StapleRow
                key={s.ingredient.id}
                pantryId={pantry.id}
                staple={s}
                inPantry={have.has(s.ingredient.id)}
                onRemoved={() => {
                  refocus.current = { list: "[data-focus=threshold]", index: i };
                }}
              />
            ))}
          </ul>
        ) : null}
        <form
          className={styles.stapleAdd}
          data-staple-add=""
          aria-label="Aggiungi una cosa da tenere sempre"
          onSubmit={(e) => {
            e.preventDefault();
            if (!ingredient || mark.isPending) return;
            refocus.current = { list: ADD_INPUT, index: 0 };
            mark.mutate(ingredient.id);
          }}
        >
          <IngredientPicker key={pickerKey} label="Cosa non deve mancare?" value={ingredient} onChange={setIngredient} canAdd />
          {ingredient ? (
            <Button type="submit" variant="secondary" disabled={mark.isPending || marked.has(ingredient.id)}>
              {marked.has(ingredient.id) ? `${cap(ingredient.name)} c'è già` : `Tieni sempre ${ingredient.name}`}
            </Button>
          ) : null}
        </form>
        {proposals.length > 0 ? (
          <div className={styles.basics}>
            <h3 className={styles.basicsTitle}>Da tenere sempre, per esempio</h3>
            <ul className={styles.chips}>
              {proposals.map((b, i) => (
                <li key={b.id}>
                  <button
                    type="button"
                    className={styles.chip}
                    data-proposal=""
                    aria-label={`Tieni sempre ${b.name}`}
                    aria-disabled={mark.isPending || undefined}
                    onClick={() => {
                      if (mark.isPending) return;
                      refocus.current = { list: "[data-proposal]", index: i };
                      mark.mutate(b.id);
                    }}
                  >
                    <Icon as={Plus} size={16} /> {b.name}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {mark.isError ? (
          <p className={f.error} role="alert">
            {(mark.error as Error).message}
          </p>
        ) : null}
        {children}
      </div>
    </Disclosure>
  );
}
