import type { ExpirySuggestionsResponse, IngredientRef, LotExpirySource, LotStorage, PantryDetail, Quantity, Unit } from "@boh/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Plus } from "lucide-react";
import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { IngredientPicker } from "../../components/ingredients/IngredientPicker.tsx";
import { Button } from "../../components/ui/Button.tsx";
import { DateField } from "../../components/ui/DateField.tsx";
import { Icon } from "../../components/ui/Icon.tsx";
import { ErrorState } from "../../components/ui/Status.tsx";
import { api, ApiError, newIdempotencyKey } from "../../lib/api.ts";
import { basicsQuery, queryKeys } from "../../lib/queries.ts";
import { usePreference } from "../../lib/preferences.ts";
import { cap } from "../../lib/text.ts";
import type { ScannedCode } from "../barcode/code.ts";
import { ProductCard } from "../barcode/ProductCard.tsx";
import { type Scan, useBarcodeLookup, useRememberFood } from "../barcode/useLookup.ts";
import f from "../forms.module.css";
import { parseAmount } from "../pricing/format.ts";
import { BarcodePanel, BarcodeToggle, CodeDigits } from "./BarcodeAdd.tsx";
import { type Mode, ModeToggle, QuantityFields } from "./LotFields.tsx";
import styles from "./pantry.module.css";
import { ExpirySuggestionHint, StorageToggle } from "./StorageExpiry.tsx";

/** The top of the pantry: the field, with the barcode beside it and its panel under it. */
export function AddFood({ pantry }: { pantry: PantryDetail }) {
  const [scanning, setScanning] = useState(false);
  /** The code being added: its card takes the place of the reader until it is in, or put away. */
  const [scan, setScan] = useState<Scan | null>(null);
  /** Every code starts the form again; an add does not, so that it can say what it added. */
  const [formKey, setFormKey] = useState(0);
  /** Said in a line of its own that never goes away: a screen reader misses words that come with their box. */
  const [said, setSaid] = useState<ReactNode>(null);
  // Back to the reader, ready for the next thing in the bag.
  const [backs, setBacks] = useState(0);
  const panelId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (backs > 0) panelRef.current?.focus();
  }, [backs]);
  const lookup = useBarcodeLookup((next) => {
    setScan(next);
    setFormKey((k) => k + 1);
  });
  const remember = useRememberFood();

  const backToReader = (message: ReactNode = null) => {
    setSaid(message);
    setScan(null);
    setBacks((n) => n + 1);
  };
  const onCode = (code: ScannedCode) => {
    if (code.kind === "not_food") {
      setSaid(<>Il codice <CodeDigits code={code} /> è di un libro, una rivista o un buono, non di un alimento.</>);
      return;
    }
    setSaid(null);
    lookup.ask(code);
  };
  // The food is in the pantry whatever happens here. A 422 is the server's own «no»: the label
  // declares something that food does not have, so it is asked again every time (§4.1).
  const keepChoice = ({ code, lookup: known }: Scan, food: IngredientRef, name: string, quantity: Quantity | null) => {
    const answer = known?.food;
    if (answer && !answer.needsConfirmation && answer.proposal?.ingredientId === food.id && !name) return;
    remember.mutate(
      { code, ingredientId: food.id, ...(name ? { name, quantity } : {}) },
      {
        onError: (err) => {
          if (!(err instanceof ApiError && err.status === 422)) {
            setSaid(<>La scelta per il codice <CodeDigits code={code} /> non si è salvata: la prossima volta te la chiediamo di nuovo.</>);
          }
        },
      },
    );
  };

  const searching = scanning && !scan;
  // Going on by hand while a code is looked for: its answer would wipe what is being written.
  const onTouch = () => {
    if (!searching || !lookup.pending) return;
    lookup.forget();
    setSaid(<>Hai continuato a mano: il codice <CodeDigits code={lookup.pending} /> l'abbiamo lasciato perdere.</>);
  };

  return (
    <div className={`${styles.add} brand-surface`}>
      <AddLotForm
        key={formKey}
        pantry={pantry}
        scan={scan}
        onTouch={onTouch}
        trailing={
          <BarcodeToggle
            open={scanning}
            panelId={panelId}
            onToggle={() => {
              lookup.forget();
              setSaid(null);
              setScan(null);
              setScanning((o) => !o);
            }}
          />
        }
        onAdded={(food, name, quantity) => {
          if (!scan) return;
          backToReader();
          keepChoice(scan, food, name, quantity);
        }}
        onForget={() => backToReader()}
        onNotFood={() => backToReader("Segnato: non è un alimento. In dispensa non l'abbiamo messo.")}
      />
      {searching ? (
        <BarcodePanel
          ref={panelRef}
          id={panelId}
          onStart={() => {
            lookup.forget();
            setSaid(null);
          }}
          onCode={onCode}
        />
      ) : null}
      <p role="status" className={styles.barcodeResult}>
        {searching && lookup.pending ? <>Cerco il codice <CodeDigits code={lookup.pending} />…</> : said}
      </p>
    </div>
  );
}

/**
 * One field; how much, where and until when come once there is a food to say it of (docs/design.md,
 * «La dispensa»).
 */
function AddLotForm({
  pantry,
  scan,
  onTouch,
  trailing,
  onAdded,
  onForget,
  onNotFood,
}: {
  pantry: PantryDetail;
  /** The code it starts from: the food and the package it proposes are already filled in, to be checked. */
  scan: Scan | null;
  /** Something was written or chosen, or is being saved. */
  onTouch: () => void;
  trailing: ReactNode;
  onAdded: (food: IngredientRef, name: string, quantity: Quantity | null) => void;
  onForget: () => void;
  onNotFood: () => void;
}) {
  const qc = useQueryClient();
  const formRef = useRef<HTMLFormElement>(null);
  const cardRef = useRef<HTMLElement>(null);
  const [storeId] = usePreference("salesContextId");
  const proposal = scan?.lookup?.food.proposal ?? null;
  const size = scan?.lookup?.product?.netQuantity ?? null;
  const [ingredient, setIngredient] = useState<IngredientRef | null>(proposal ? { id: proposal.ingredientId, name: proposal.name } : null);
  // A product whose size nobody wrote: it is there, and how much is not made up.
  const [mode, setMode] = useState<Mode>(scan?.lookup?.product && !size ? "present_unknown" : "known");
  const [amount, setAmount] = useState(size ? size.value.replace(".", ",") : "");
  const [unit, setUnit] = useState<Unit>(size?.unit ?? "g");
  /** Your own words for a code nobody knows. */
  const [name, setName] = useState("");
  const nameId = useId();
  const [storage, setStorage] = useState<LotStorage | null>(null);
  const [storageTouched, setStorageTouched] = useState(false);
  const [expiresOn, setExpiresOn] = useState("");
  const [expirySource, setExpirySource] = useState<LotExpirySource | null>(null);
  const [pickerKey, setPickerKey] = useState(0);
  const [searches, setSearches] = useState(0);
  // After an add the button that had focus is gone: the next ingredient starts from the search.
  useEffect(() => {
    if (searches > 0) formRef.current?.querySelector<HTMLElement>("[role=combobox]")?.focus();
  }, [searches]);
  // A code was read: to its card, or straight to the search when there is nothing on it to check.
  useEffect(() => {
    if (!scan) return;
    if (scan.lookup?.product || scan.lookup?.food.proposal || scan.lookup?.food.isFood === false) cardRef.current?.focus();
    else formRef.current?.querySelector<HTMLElement>("[role=combobox]")?.focus();
    // Only as it appears: every code has a form of its own.
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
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

  // A chain's own codes mean nothing outside it: without a store there is nowhere to keep them.
  const canRemember = scan !== null && (scan.code.kind === "gtin" || Boolean(storeId));
  const notFood = useRememberFood();

  /** From the card: the search field shows the name too. */
  const pickProposed = (next: IngredientRef) => {
    pickIngredient(next);
    setPickerKey((k) => k + 1);
    // The button that had the focus is gone.
    cardRef.current?.focus();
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
          ...(scan ? { gtin: scan.code.gtin } : {}),
          ...(mode === "known" && size?.unit === unit ? { packageQuantity: size } : {}),
        },
      }),
    onSuccess: (data) => {
      qc.setQueryData(queryKeys.pantry(pantry.id), data);
      void qc.invalidateQueries({ queryKey: queryKeys.pantryOutlook(pantry.id) });
      void qc.invalidateQueries({ queryKey: queryKeys.quotes });
      intentKey.current = newIdempotencyKey();
      setAdded(ingredient?.name ?? null);
      onAdded(ingredient!, name.trim(), mode === "known" ? { value: value!, unit } : null);
      setIngredient(null);
      setAmount("");
      setStorage(null);
      setStorageTouched(false);
      setExpiresOn("");
      setExpirySource(null);
      setTried(false);
      setName("");
      // With a code the reader comes back and takes the focus; by hand, the search does.
      if (scan) setMode("known");
      else setSearches((n) => n + 1);
      setPickerKey((k) => k + 1);
    },
  });

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    onTouch();
    if (!ingredient || (mode === "known" && !value)) return;
    add.mutate();
  };

  return (
    <form ref={formRef} className={styles.addForm} onSubmit={onSubmit} onChange={onTouch} noValidate aria-label="Aggiungi un ingrediente">
      {scan ? (
        <ProductCard ref={cardRef} scan={scan} chosen={ingredient} onPick={pickProposed}>
          <div className={`${f.actions} ${styles.codeActions}`}>
            <Button variant="secondary" onClick={onForget}>
              Togli il codice
            </Button>
            {canRemember && scan.lookup && scan.lookup.food.isFood !== false ? (
              <Button variant="secondary" disabled={notFood.isPending} onClick={() => notFood.mutate({ code: scan.code, isFood: false }, { onSuccess: onNotFood })}>
                Non è un alimento
              </Button>
            ) : null}
          </div>
          {notFood.isError ? <ErrorState error={notFood.error} /> : null}
        </ProductCard>
      ) : null}
      <IngredientPicker key={pickerKey} label="Aggiungi un ingrediente" value={ingredient} onChange={pickIngredient} required canAdd trailing={trailing} />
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
          {canRemember && !scan.lookup?.product ? (
            <div className={f.field}>
              <label htmlFor={nameId} className={f.label}>
                Nome sulla confezione <span className={styles.optional}>(facoltativo)</span>
              </label>
              <input id={nameId} className={f.input} value={name} maxLength={160} autoComplete="off" onChange={(e) => setName(e.target.value)} />
            </div>
          ) : null}
          <Button type="submit" variant="accent" disabled={add.isPending}>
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
