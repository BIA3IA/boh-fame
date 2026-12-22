import type { ExpirySuggestionsResponse, LotExpirySource, LotStorage, PantryDetail, PantryLot } from "@boh/contracts";
import { zonedDate } from "@boh/domain";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "../../components/ui/Button.tsx";
import { DateField } from "../../components/ui/DateField.tsx";
import { Segmented } from "../../components/ui/Segmented.tsx";
import { api, ApiError } from "../../lib/api.ts";
import { queryKeys } from "../../lib/queries.ts";
import { cap } from "../../lib/text.ts";
import f from "../forms.module.css";
import { qtyLabel } from "../pricing/format.ts";
import styles from "./pantry.module.css";

export const STORAGE_LABEL: Record<LotStorage, string> = {
  fridge: "Frigo",
  freezer: "Freezer",
  pantry: "Dispensa",
};

const STORAGE_ORDER: readonly LotStorage[] = ["fridge", "freezer", "pantry"];

/** Short Italian date from ISO YYYY-MM-DD, using UTC so local timezone never shifts the day. */
export function formatIsoDate(iso: string): string {
  const d = new Date(`${iso}T12:00:00Z`);
  return d.toLocaleDateString("it-IT", { day: "numeric", month: "short", timeZone: "UTC" });
}

export function openedLabel(openedOn: string, today = zonedDate(new Date())): string {
  if (openedOn === today) return "Aperto oggi";
  return `Aperto il ${formatIsoDate(openedOn)}`;
}

export function expiryDaysLabel(daysLeft: number, expiresOn: string): string {
  if (daysLeft === 0) return "Scade oggi";
  if (daysLeft === 1) return "Scade domani";
  if (daysLeft > 1) return `Scade fra ${daysLeft} giorni`;
  if (daysLeft === -1) return "Scadeva ieri";
  return `Scadeva il ${formatIsoDate(expiresOn)}`;
}

/** Where it is kept (frigo.md §6.1): Frigo, Freezer or Dispensa, one tap to pick or take back. */
export function StorageToggle({
  value,
  onChange,
  pending = false,
  legend = "Dove lo tieni?",
}: {
  value: LotStorage | null;
  onChange: (next: LotStorage | null) => void;
  pending?: boolean;
  legend?: string;
}) {
  return (
    <div className={`${styles.choiceGroup} ${styles.short}`}>
      {/* The group below has the same name. */}
      <span className={f.label} aria-hidden="true">
        {legend} <span className={styles.optional}>(facoltativo)</span>
      </span>
      <Segmented
        fill="words"
        label={`${legend} (facoltativo)`}
        value={value}
        onChange={onChange}
        onClear={() => onChange(null)}
        pending={pending}
        options={STORAGE_ORDER.map((place) => ({ value: place, label: STORAGE_LABEL[place] }))}
      />
    </div>
  );
}

/**
 * Proposed expiry date shown in grey next to «Va bene» (frigo.md §6.2, A.3).
 * Never saved unless the user confirms it.
 */
export function ExpirySuggestionHint({
  suggestedExpiresOn,
  currentValue,
  onAccept,
}: {
  suggestedExpiresOn: string | null;
  currentValue: string;
  onAccept: (date: string) => void;
}) {
  if (!suggestedExpiresOn || currentValue === suggestedExpiresOn) return null;
  return (
    <div className={styles.suggestionRow}>
      <span className={styles.suggestionDate}>
        Proposta: <time dateTime={suggestedExpiresOn}>{formatIsoDate(suggestedExpiresOn)}</time>
      </span>
      <Button variant="secondary" className={styles.lotButton} onClick={() => onAccept(suggestedExpiresOn)}>
        Va bene
      </Button>
    </div>
  );
}

/**
 * «L'ho aperto» inline panel (frigo.md §6.2): queries the catalogue's open duration,
 * shows the proposed new date in grey with «Va bene», and saves only what the user confirms.
 */
export function OpenLotPanel({
  pantryId,
  lot,
  onClose,
  onDone,
}: {
  pantryId: string;
  lot: PantryLot;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const qc = useQueryClient();
  const [storage, setStorage] = useState<LotStorage | null>(lot.storage);
  const [expiresOn, setExpiresOn] = useState("");
  const [expirySource, setExpirySource] = useState<LotExpirySource | null>(null);
  const [failed, setFailed] = useState<string | null>(null);

  const suggestion = useQuery({
    queryKey: ["pantry", pantryId, "expiry-suggestion", "open", lot.id, lot.version, storage],
    queryFn: () =>
      api<ExpirySuggestionsResponse>(`/pantries/${pantryId}/expiry-suggestions`, {
        method: "POST",
        body: { items: [{ ingredientId: lot.ingredient.id, lotId: lot.id, action: "open", storage }] },
      }),
    staleTime: 60_000,
    retry: false,
  });

  const proposed = suggestion.data?.items[0]?.suggestedExpiresOn ?? null;
  const willSplit =
    lot.openedOn === null &&
    lot.quantityState === "known" &&
    lot.quantity !== null &&
    lot.packageQuantity !== null &&
    Number(lot.quantity.value) > Number(lot.packageQuantity.value);

  const openLot = useMutation({
    mutationFn: () =>
      api<PantryDetail>(`/pantries/${pantryId}/lots/${lot.id}/open`, {
        method: "POST",
        body: {
          expectedVersion: lot.version,
          storage,
          ...(expiresOn ? { expiresOn, expirySource: expirySource ?? "user" } : {}),
        },
      }),
    onSuccess: (data) => {
      qc.setQueryData(queryKeys.pantry(pantryId), data);
      void qc.invalidateQueries({ queryKey: queryKeys.pantryOutlook(pantryId) });
      void qc.invalidateQueries({ queryKey: queryKeys.quotes });
      onDone(
        willSplit
          ? `Hai aperto una confezione di ${lot.ingredient.name}; il resto rimane chiuso.`
          : `Hai segnato aperto: ${lot.ingredient.name}.`,
      );
    },
    onError: (err) => {
      if (err instanceof ApiError && err.code === "VERSION_CONFLICT") {
        void qc.invalidateQueries({ queryKey: queryKeys.pantry(pantryId) });
      }
      setFailed((err as Error).message);
    },
  });

  return (
    <form
      className={styles.lotEdit}
      aria-label={`Segna aperto ${lot.ingredient.name}`}
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        openLot.mutate();
      }}
    >
      {willSplit && lot.packageQuantity ? (
        <p className={f.hint}>Apre una confezione da {qtyLabel(lot.packageQuantity)}; il resto rimane chiuso.</p>
      ) : null}
      <StorageToggle value={storage} onChange={(next) => {
        setStorage(next);
        if (expirySource === "suggested") {
          setExpiresOn("");
          setExpirySource(null);
        }
      }} pending={openLot.isPending} legend="Dove lo metti da aperto?" />
      <div className={styles.expiryFieldWrap}>
        <DateField
          label={
            <>
              Nuova scadenza <span className={styles.optional}>(facoltativa)</span>
            </>
          }
          value={expiresOn}
          onChange={(v) => {
            setExpiresOn(v);
            setExpirySource(v ? "user" : null);
          }}
          clearable
        />
        <ExpirySuggestionHint
          suggestedExpiresOn={proposed}
          currentValue={expiresOn}
          onAccept={(d) => {
            setExpiresOn(d);
            setExpirySource("suggested");
          }}
        />
      </div>
      <div className={f.actions}>
        <Button type="submit" disabled={openLot.isPending}>
          {openLot.isPending ? "Salvo…" : "Segna aperto"}
        </Button>
        <Button variant="secondary" onClick={onClose}>
          Annulla
        </Button>
      </div>
      {openLot.isError && failed ? (
        <p className={f.error} role="alert">
          {failed}
        </p>
      ) : null}
    </form>
  );
}

/**
 * «Ancora buono» inline panel on an expired lot (frigo.md §6.3):
 * asks until when (user-written date) and keeps the old date in the event history.
 */
export function StillGoodPanel({
  pantryId,
  lot,
  onClose,
  onDone,
}: {
  pantryId: string;
  lot: PantryLot;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const qc = useQueryClient();
  const today = zonedDate(new Date());
  const [expiresOn, setExpiresOn] = useState("");
  const [tried, setTried] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);

  const confirm = useMutation({
    mutationFn: () =>
      api<PantryDetail>(`/pantries/${pantryId}/lots/${lot.id}/still-good`, {
        method: "POST",
        body: { expectedVersion: lot.version, expiresOn },
      }),
    onSuccess: (data) => {
      qc.setQueryData(queryKeys.pantry(pantryId), data);
      void qc.invalidateQueries({ queryKey: queryKeys.pantryOutlook(pantryId) });
      void qc.invalidateQueries({ queryKey: queryKeys.quotes });
      onDone(`${cap(lot.ingredient.name)} confermato ancora buono fino al ${formatIsoDate(expiresOn)}.`);
    },
    onError: (err) => {
      if (err instanceof ApiError && err.code === "VERSION_CONFLICT") {
        void qc.invalidateQueries({ queryKey: queryKeys.pantry(pantryId) });
      }
      setFailed((err as Error).message);
    },
  });

  return (
    <form
      className={styles.lotEdit}
      aria-label={`Ancora buono: ${lot.ingredient.name}`}
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        setTried(true);
        if (!expiresOn || expiresOn < today) return;
        confirm.mutate();
      }}
    >
      <div className={styles.expiryFieldWrap}>
        <DateField label="Fino a quando è ancora buono?" value={expiresOn} onChange={setExpiresOn} min={today} invalid={tried && (!expiresOn || expiresOn < today)} />
      </div>
      {tried && (!expiresOn || expiresOn < today) ? <p className={f.error}>Indica oggi o una data futura.</p> : null}
      <div className={f.actions}>
        <Button type="submit" disabled={confirm.isPending}>
          {confirm.isPending ? "Salvo…" : "Conferma data"}
        </Button>
        <Button variant="secondary" onClick={onClose}>
          Annulla
        </Button>
      </div>
      {confirm.isError && failed ? (
        <p className={f.error} role="alert">
          {failed}
        </p>
      ) : null}
    </form>
  );
}
