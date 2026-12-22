import type { ExpirySuggestionsResponse, IngredientRef, LotExpirySource, LotStorage, PantryDetail, Unit } from "@boh/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Plus } from "lucide-react";
import { type FormEvent, type ReactNode, type RefObject, useCallback, useEffect, useId, useRef, useState } from "react";
import { IngredientPicker } from "../../components/ingredients/IngredientPicker.tsx";
import { Button } from "../../components/ui/Button.tsx";
import { DateField } from "../../components/ui/DateField.tsx";
import { Icon } from "../../components/ui/Icon.tsx";
import { ErrorState } from "../../components/ui/Status.tsx";
import { api, newIdempotencyKey } from "../../lib/api.ts";
import { basicsQuery, queryKeys } from "../../lib/queries.ts";
import { cap } from "../../lib/text.ts";
import f from "../forms.module.css";
import { parseAmount } from "../pricing/format.ts";
import { BarcodePanel, BarcodeToggle } from "./BarcodeAdd.tsx";
import { type Mode, ModeToggle, QuantityFields } from "./LotFields.tsx";
import styles from "./pantry.module.css";
import { ExpirySuggestionHint, StorageToggle } from "./StorageExpiry.tsx";

/** The top of the pantry: the field, with the barcode beside it and its panel under it. */
export function AddFood({ pantry }: { pantry: PantryDetail }) {
  const [scanning, setScanning] = useState(false);
  const panelId = useId();
  const formRef = useRef<HTMLFormElement>(null);
  // After a code is read, the next step is picking the food: focus goes to the field.
  const focusField = useCallback(() => formRef.current?.querySelector("input")?.focus(), []);
  return (
    <div className={styles.add}>
      <AddLotForm pantry={pantry} formRef={formRef} trailing={<BarcodeToggle open={scanning} panelId={panelId} onToggle={() => setScanning((o) => !o)} />} />
      {scanning ? <BarcodePanel id={panelId} onFood={focusField} /> : null}
    </div>
  );
}

/**
 * One field; how much, where and until when come once there is a food to say it of (docs/design.md,
 * «La dispensa»).
 */
function AddLotForm({ pantry, formRef, trailing }: { pantry: PantryDetail; formRef: RefObject<HTMLFormElement | null>; trailing: ReactNode }) {
  const qc = useQueryClient();
  const [ingredient, setIngredient] = useState<IngredientRef | null>(null);
  const [mode, setMode] = useState<Mode>("known");
  const [amount, setAmount] = useState("");
  const [unit, setUnit] = useState<Unit>("g");
  const [storage, setStorage] = useState<LotStorage | null>(null);
  const [storageTouched, setStorageTouched] = useState(false);
  const [expiresOn, setExpiresOn] = useState("");
  const [expirySource, setExpirySource] = useState<LotExpirySource | null>(null);
  const [pickerKey, setPickerKey] = useState(0);
  // After an add the button that had focus is gone: the next ingredient starts from the search.
  useEffect(() => {
    if (pickerKey > 0) formRef.current?.querySelector("input")?.focus();
  }, [pickerKey]);
  const [tried, setTried] = useState(false);
  const [added, setAdded] = useState<string | null>(null);
  const intentKey = useRef(newIdempotencyKey());
  const radioName = useId();
  const value = parseAmount(amount);

  const pickIngredient = (next: IngredientRef | null) => {
    setAdded(null);
    setIngredient(next);
    setStorage(null);
    setStorageTouched(false);
    setExpiresOn("");
    setExpirySource(null);
  };

  // Ask the catalogue for the default storage and proposed expiry date (frigo.md §6.2, A.3).
  const suggestion = useQuery({
    queryKey: ["pantry", pantry.id, "expiry-suggestion", "add", ingredient?.id ?? null, storageTouched ? storage : "default"],
    enabled: Boolean(ingredient),
    queryFn: () =>
      api<ExpirySuggestionsResponse>(`/pantries/${pantry.id}/expiry-suggestions`, {
        method: "POST",
        body: {
          items: [
            {
              ingredientId: ingredient!.id,
              action: "add",
              ...(storageTouched ? { storage } : {}),
            },
          ],
        },
      }),
    staleTime: 60_000,
    retry: false,
  });

  const firstSuggestion = suggestion.data?.items[0] ?? null;
  const effectiveStorage = storageTouched ? storage : (firstSuggestion?.storage ?? null);
  const proposedDate = firstSuggestion?.suggestedExpiresOn ?? null;

  const add = useMutation({
    mutationFn: () =>
      api<PantryDetail>(`/pantries/${pantry.id}/lots`, {
        method: "POST",
        idempotencyKey: intentKey.current,
        body: {
          ingredientId: ingredient!.id,
          quantityState: mode,
          quantity: mode === "known" ? { value: value!, unit } : null,
          storage: effectiveStorage,
          expiresOn: expiresOn || null,
          ...(expiresOn ? { expirySource: expirySource ?? "user" } : {}),
        },
      }),
    onSuccess: (data) => {
      qc.setQueryData(queryKeys.pantry(pantry.id), data);
      void qc.invalidateQueries({ queryKey: queryKeys.pantryOutlook(pantry.id) });
      void qc.invalidateQueries({ queryKey: queryKeys.quotes });
      intentKey.current = newIdempotencyKey();
      setAdded(ingredient?.name ?? null);
      setIngredient(null);
      setAmount("");
      setStorage(null);
      setStorageTouched(false);
      setExpiresOn("");
      setExpirySource(null);
      setTried(false);
      setPickerKey((k) => k + 1);
    },
  });

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (!ingredient || (mode === "known" && !value)) return;
    add.mutate();
  };

  return (
    <form ref={formRef} className={styles.addForm} onSubmit={onSubmit} noValidate aria-label="Aggiungi un ingrediente">
      <IngredientPicker key={pickerKey} label="Aggiungi un ingrediente" value={ingredient} onChange={pickIngredient} required trailing={trailing} />
      <p role="status" className={styles.said}>
        {added ? `${cap(added)}: aggiunto.` : null}
      </p>
      {tried && !ingredient ? <p className={f.error}>Scegli un ingrediente dall'elenco.</p> : null}
      {/* How much and until when only matter once you've picked what. */}
      {ingredient ? (
        <>
          <ModeToggle mode={mode} setMode={setMode} name={radioName} />
          {mode === "known" ? (
            <QuantityFields amount={amount} setAmount={setAmount} unit={unit} setUnit={setUnit} invalid={tried && !value} />
          ) : (
            <p className={f.hint}>Lo segniamo come presente: nelle stime ti chiederemo se basta, senza inventare quantità.</p>
          )}
          {tried && mode === "known" && !value ? <p className={f.error}>Indica una quantità maggiore di zero, ad esempio 250.</p> : null}
          <StorageToggle
            value={effectiveStorage}
            onChange={(next) => {
              setStorage(next);
              setStorageTouched(true);
              if (expirySource === "suggested") {
                setExpiresOn("");
                setExpirySource(null);
              }
            }}
            pending={add.isPending}
          />
          <div className={styles.expiryFieldWrap}>
            <DateField
              label={
                <>
                  Scadenza <span className={styles.optional}>(facoltativa)</span>
                </>
              }
              value={expiresOn}
              onChange={(v) => {
                setExpiresOn(v);
                setExpirySource(v ? "user" : null);
              }}
              clearable
            />
            {!expiresOn ? (
              <ExpirySuggestionHint
                suggestedExpiresOn={proposedDate}
                currentValue={expiresOn}
                onAccept={(d) => {
                  setExpiresOn(d);
                  setExpirySource("suggested");
                }}
              />
            ) : null}
          </div>
          <Button type="submit" disabled={add.isPending}>
            {add.isPending ? "Aggiungo…" : `Aggiungi ${ingredient.name}`}
          </Button>
        </>
      ) : null}
      {add.isError ? <ErrorState error={add.error} /> : null}
    </form>
  );
}

/** The catalogue's basics, one tap for «ce l'ho»: nothing is taken for granted (spec §10.3). */
export function Basics({ pantry, title }: { pantry: PantryDetail; title: string }) {
  const qc = useQueryClient();
  const basics = useQuery(basicsQuery);
  const have = new Set(pantry.lots.filter((l) => l.quantityState !== "absent").map((l) => l.ingredient.id));
  const add = useMutation({
    mutationFn: (ingredientId: string) =>
      api<PantryDetail>(`/pantries/${pantry.id}/lots`, { method: "POST", body: { ingredientId, quantityState: "present_unknown" } }),
    onSuccess: (data) => {
      qc.setQueryData(queryKeys.pantry(pantry.id), data);
      void qc.invalidateQueries({ queryKey: queryKeys.quotes });
    },
  });
  if (!basics.data) return null;
  return (
    <section aria-labelledby="basics-title" className={styles.basics}>
      <h3 id="basics-title" className={styles.basicsTitle}>
        {title}
      </h3>
      <p className={f.hint}>Non diamo per scontato niente: sale e olio non sono gratis.</p>
      <ul className={styles.chips}>
        {basics.data.items.map((b) => {
          const on = have.has(b.id);
          return (
            <li key={b.id}>
              <button
                type="button"
                className={styles.chip}
                aria-pressed={on}
                // aria-disabled, not disabled: the chip keeps focus while saving and once added.
                aria-disabled={on || add.isPending || undefined}
                onClick={() => {
                  if (!on && !add.isPending) add.mutate(b.id);
                }}
              >
                <Icon as={on ? Check : Plus} size={16} /> {b.name}
              </button>
            </li>
          );
        })}
      </ul>
      {add.isError ? <p className={f.error} role="alert">{(add.error as Error).message}</p> : null}
    </section>
  );
}
