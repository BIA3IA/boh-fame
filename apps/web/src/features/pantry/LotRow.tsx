import type { ExpirySuggestionsResponse, LotExpirySource, LotStorage, PantryDetail, PantryLot, Unit } from "@boh/contracts";
import { classifyExpiry, zonedDate } from "@boh/domain";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Pencil } from "lucide-react";
import { Fragment, type KeyboardEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Button } from "../../components/ui/Button.tsx";
import { DateField } from "../../components/ui/DateField.tsx";
import { Icon } from "../../components/ui/Icon.tsx";
import { Segmented } from "../../components/ui/Segmented.tsx";
import { api, ApiError } from "../../lib/api.ts";
import { queryKeys } from "../../lib/queries.ts";
import { cap, DOT, keepDots } from "../../lib/text.ts";
import f from "../forms.module.css";
import { parseAmount, qtyLabel } from "../pricing/format.ts";
import { type Gone, DiscardPanel, FinishedButton } from "./LotActions.tsx";
import { type Mode, ModeToggle, QuantityFields } from "./LotFields.tsx";
import { lastEventLabel } from "./lotEvents.ts";
import styles from "./pantry.module.css";
import { ExpirySuggestionHint, expiryDaysLabel, formatIsoDate, openedLabel, OpenLotPanel, STORAGE_LABEL, StillGoodPanel, StorageToggle } from "./StorageExpiry.tsx";

/** What the pencil can do to a food that is there. */
type View = "fix" | "open_lot" | "discard" | "still_good";

const VIEW_LABEL: Record<View, string> = {
  still_good: "Ancora buono",
  fix: "Correggi",
  open_lot: "L'ho aperto",
  discard: "Buttato",
};

/** How much, in words when nobody said: never a zero (spec §10.2). */
function Amount({ lot }: { lot: PantryLot }) {
  if (lot.quantity) return <span className={styles.lotQty}>{qtyLabel(lot.quantity)}</span>;
  return <span className={styles.lotMeta}>{lot.quantityState === "check_expiry" ? "da verificare" : "c'è, non so quanto"}</span>;
}

/** The muted line: the date first when it presses, then where it is and the rest that is known. */
function Meta({ lot, staple }: { lot: PantryLot; staple: boolean }) {
  const parts: ReactNode[] = [];
  if (lot.quantityState === "absent") {
    parts.push(lot.lastEvent ? keepDots(lastEventLabel(lot.lastEvent)) : "Finito");
  } else {
    const { status, daysLeft } = classifyExpiry(lot.expiresOn, zonedDate(new Date()));
    const presses = status === "expired" || status === "expiring";
    if (presses) {
      parts.push(
        <span className={styles.due} data-status={status}>
          {expiryDaysLabel(daysLeft!, lot.expiresOn!)}
        </span>,
      );
    }
    if (lot.storage) parts.push(STORAGE_LABEL[lot.storage]);
    if (lot.openedOn) parts.push(openedLabel(lot.openedOn).toLowerCase());
    if (lot.expiresOn && !presses) parts.push(`scade il ${formatIsoDate(lot.expiresOn)}`);
    if (staple) parts.push("da tenere sempre");
    if (lot.lastEvent) parts.push(keepDots(lastEventLabel(lot.lastEvent)));
  }
  if (parts.length === 0) return null;
  return (
    <span className={styles.lotMeta}>
      {parts.map((part, i) => (
        // A short piece stays whole («aperto il 18 dic»): the line breaks after a dot.
        <Fragment key={i}>
          <span className={styles.piece}>
            {part}
            {i < parts.length - 1 ? DOT.trimEnd() : null}
          </span>
          {i < parts.length - 1 ? " " : null}
        </Fragment>
      ))}
    </span>
  );
}

/**
 * One food in one low row: «Finito» for what happens most, and the pencil for the rest, which
 * opens in place (docs/design.md, «La dispensa»). The page keeps one row open at a time and
 * moves the focus when a row or its panel goes away.
 */
export function LotRow({
  pantryId,
  lot,
  staple = false,
  open,
  message,
  onToggle,
  onClose,
  onGone,
  onDone,
  onRemoved,
}: {
  pantryId: string;
  lot: PantryLot;
  staple?: boolean;
  open: boolean;
  /** What the last action on this food did, when the row is still there to say it. */
  message: string | null;
  onToggle: () => void;
  onClose: () => void;
  /** Finished, or thrown away whole. */
  onGone: (gone: Gone) => void;
  /** Changed and still there. */
  onDone: (message: string | null) => void;
  onRemoved: () => void;
}) {
  const panelId = useId();
  const [failed, setFailed] = useState<string | null>(null);
  const name = lot.ingredient.name;
  return (
    <li className={styles.lot} data-lot={lot.id} data-open={open || undefined}>
      <div className={styles.lotMain}>
        <span className={styles.lotText}>
          <span className={styles.lotHead}>
            <span className={styles.lotName}>{cap(name)}</span>
            {lot.quantityState === "absent" ? null : <Amount lot={lot} />}
          </span>
          <Meta lot={lot} staple={staple} />
        </span>
        {lot.quantityState === "absent" ? null : <FinishedButton pantryId={pantryId} lot={lot} onDone={onGone} onFail={setFailed} />}
        <Button
          variant="secondary"
          className={styles.iconButton}
          data-focus="fix"
          aria-expanded={open}
          aria-controls={open ? panelId : undefined}
          onClick={onToggle}
          aria-label={`Correggi ${name}`}
          title="Correggi"
        >
          <Icon as={Pencil} size={18} />
        </Button>
      </div>
      {failed ? (
        <p className={f.error} role="alert">
          {failed}
        </p>
      ) : message ? (
        // Said aloud by the page's own status line.
        <p className={f.hint}>{message}</p>
      ) : null}
      {open ? <LotPanel id={panelId} pantryId={pantryId} lot={lot} onClose={onClose} onGone={onGone} onDone={onDone} onRemoved={onRemoved} /> : null}
    </li>
  );
}

/** Under the row: what happened to this food, one thing at a time. A finished one can only be corrected. */
function LotPanel({ id, pantryId, lot, onClose, onGone, onDone, onRemoved }: { id: string; pantryId: string; lot: PantryLot; onClose: () => void; onGone: (gone: Gone) => void; onDone: (message: string | null) => void; onRemoved: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const expired = classifyExpiry(lot.expiresOn, zonedDate(new Date())).status === "expired";
  const views: View[] = lot.quantityState === "absent" ? ["fix"] : [...(expired ? (["still_good"] as const) : []), "fix", ...(lot.openedOn ? [] : (["open_lot"] as const)), "discard"];
  const [chosen, setChosen] = useState<View>(views[0]!);
  // A refresh can take a choice away (someone opened it meanwhile).
  const view = views.includes(chosen) ? chosen : "fix";
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>("button, input:checked, input:not([type='radio'])")?.focus();
  }, []);
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    // Not the Escape that closes a list or a calendar opened from here.
    if (e.key !== "Escape" || e.defaultPrevented || !e.currentTarget.contains(e.target as Node)) return;
    onClose();
  };
  const panel = { pantryId, lot, onClose, onDone };
  return (
    <div ref={ref} id={id} className={styles.lotPanel} onKeyDown={onKeyDown}>
      {views.length > 1 ? (
        <Segmented
          fill={views.length > 3 ? true : "words"}
          wrap={views.length > 3}
          label={`Cosa è successo: ${lot.ingredient.name}`}
          value={view}
          onChange={setChosen}
          options={views.map((v) => ({ value: v, label: VIEW_LABEL[v] }))}
        />
      ) : null}
      {view === "still_good" ? <StillGoodPanel {...panel} /> : null}
      {view === "open_lot" ? <OpenLotPanel {...panel} /> : null}
      {view === "discard" ? <DiscardPanel {...panel} onGone={onGone} /> : null}
      {view === "fix" ? <FixPanel pantryId={pantryId} lot={lot} onClose={onClose} onSaved={onDone} onRemoved={onRemoved} /> : null}
    </div>
  );
}

/**
 * The form starts from the lot as it is when opened and keeps what you type while the house
 * pantry refreshes every 15 s; it saves against the version it opened with, so a change made
 * meanwhile by someone else is a conflict, not overwritten. After a conflict the form shows the
 * lot as it is now, ready to try again.
 */
function FixPanel({ pantryId, lot, onClose, onSaved, onRemoved }: { pantryId: string; lot: PantryLot; onClose: () => void; onSaved: (message: string | null) => void; onRemoved: () => void }) {
  const qc = useQueryClient();
  // A finished lot brought back usually comes back with a number.
  const modeOf = (l: PantryLot): Mode => (l.quantityState === "known" || l.quantityState === "absent" ? "known" : "present_unknown");
  const amountOf = (l: PantryLot) => (l.quantity ? l.quantity.value.replace(".", ",") : "");
  const [mode, setMode] = useState<Mode>(modeOf(lot));
  const [amount, setAmount] = useState(amountOf(lot));
  const [unit, setUnit] = useState<Unit>(lot.quantity?.unit ?? "g");
  const [storage, setStorage] = useState<LotStorage | null>(lot.storage);
  const [expiresOn, setExpiresOn] = useState(lot.expiresOn ?? "");
  const [expirySource, setExpirySource] = useState<LotExpirySource | null>(lot.expirySource);
  const [baseVersion, setBaseVersion] = useState(lot.version);
  const [reloadAfterConflict, setReloadAfterConflict] = useState(false);
  // The reload after a conflict brought a newer version: the form starts again from it.
  useEffect(() => {
    if (!reloadAfterConflict || lot.version === baseVersion) return;
    setReloadAfterConflict(false);
    setMode(modeOf(lot));
    setAmount(amountOf(lot));
    setUnit(lot.quantity?.unit ?? "g");
    setStorage(lot.storage);
    setExpiresOn(lot.expiresOn ?? "");
    setExpirySource(lot.expirySource);
    setBaseVersion(lot.version);
  }, [reloadAfterConflict, lot, baseVersion]);
  const radioName = useId();
  const value = parseAmount(amount);
  const gone = lot.quantityState === "absent";

  // Suggest a new expiry date when moving a lot to/from the freezer inside «Correggi» (§6.2).
  const moveAction =
    storage !== lot.storage
      ? storage === "freezer"
        ? ("to_freezer" as const)
        : lot.storage === "freezer" && storage === "fridge"
          ? ("from_freezer" as const)
          : null
      : null;
  const moveSuggestion = useQuery({
    queryKey: ["pantry", pantryId, "expiry-suggestion", moveAction, lot.id, lot.version, storage],
    enabled: Boolean(moveAction),
    queryFn: () =>
      api<ExpirySuggestionsResponse>(`/pantries/${pantryId}/expiry-suggestions`, {
        method: "POST",
        body: { items: [{ ingredientId: lot.ingredient.id, lotId: lot.id, action: moveAction!, storage }] },
      }),
    staleTime: 60_000,
    retry: false,
  });
  const proposedOnMove = moveSuggestion.data?.items[0]?.suggestedExpiresOn ?? null;

  // A new quantity or state is recorded as a correction (frigo.md §4.3).
  const save = useMutation({
    mutationFn: () =>
      api<PantryDetail>(`/pantries/${pantryId}/lots/${lot.id}`, {
        method: "PATCH",
        body: {
          expectedVersion: baseVersion,
          quantityState: mode,
          quantity: mode === "known" ? { value: value!, unit } : null,
          storage,
          expiresOn: expiresOn || null,
          expirySource: expiresOn ? (expirySource ?? "user") : null,
          note: lot.note,
        },
      }),
    onSuccess: (data) => {
      qc.setQueryData(queryKeys.pantry(pantryId), data);
      void qc.invalidateQueries({ queryKey: queryKeys.pantryOutlook(pantryId) });
      void qc.invalidateQueries({ queryKey: queryKeys.quotes });
      onSaved(gone ? `${cap(lot.ingredient.name)}: di nuovo in dispensa.` : null);
    },
    onError: (err) => {
      if (err instanceof ApiError && err.code === "VERSION_CONFLICT") {
        setReloadAfterConflict(true);
        void qc.invalidateQueries({ queryKey: queryKeys.pantry(pantryId) });
      }
    },
  });
  const remove = useMutation({
    mutationFn: () => api<void>(`/pantries/${pantryId}/lots/${lot.id}?expectedVersion=${lot.version}`, { method: "DELETE" }),
    onSuccess: () => {
      onRemoved();
      void qc.invalidateQueries({ queryKey: queryKeys.pantry(pantryId) });
      void qc.invalidateQueries({ queryKey: queryKeys.pantryOutlook(pantryId) });
      void qc.invalidateQueries({ queryKey: queryKeys.quotes });
    },
  });

  return (
    <form
      className={styles.lotEdit}
      aria-label={`Correggi ${lot.ingredient.name}`}
      onSubmit={(e) => {
        e.preventDefault();
        if (mode === "known" && !value) return;
        save.mutate();
      }}
    >
      {gone ? <p className={f.hint}>Ce n'è ancora? Scrivi quanto ne hai e salva: torna in dispensa.</p> : null}
      <ModeToggle mode={mode} setMode={setMode} name={radioName} />
      {mode === "known" ? <QuantityFields amount={amount} setAmount={setAmount} unit={unit} setUnit={setUnit} invalid={!value} /> : null}
      <StorageToggle
        value={storage}
        onChange={(next) => {
          setStorage(next);
          // A date accepted here was proposed for the other place: back to the lot's own.
          if (expirySource === "suggested" && expiresOn !== (lot.expiresOn ?? "")) {
            setExpiresOn(lot.expiresOn ?? "");
            setExpirySource(lot.expirySource);
          }
        }}
        pending={save.isPending}
      />
      <div className={styles.expiryFieldWrap}>
        <DateField
          label="Scadenza"
          value={expiresOn}
          onChange={(v) => {
            setExpiresOn(v);
            setExpirySource(v ? "user" : null);
          }}
          clearable
        />
        {!expiresOn && !proposedOnMove ? <p className={f.hint}>Non segnata: non sappiamo quando scade.</p> : null}
        <ExpirySuggestionHint
          suggestedExpiresOn={proposedOnMove}
          currentValue={expiresOn}
          onAccept={(d) => {
            setExpiresOn(d);
            setExpirySource("suggested");
          }}
        />
      </div>
      <div className={f.actions}>
        <Button type="submit" disabled={save.isPending || (mode === "known" && !value)}>
          Salva
        </Button>
        <Button variant="secondary" onClick={onClose}>
          Annulla
        </Button>
        {/* Not «Buttato»: for something that was never there, or written twice. */}
        <Button variant="danger" className={styles.pushEnd} disabled={remove.isPending} onClick={() => remove.mutate()}>
          Togli dalla dispensa
        </Button>
      </div>
      {save.isError ? (
        <p className={f.error} role="alert">
          {save.error instanceof ApiError && save.error.code === "VERSION_CONFLICT"
            ? "Questo ingrediente è stato modificato in un'altra scheda: abbiamo ricaricato i dati, riprova."
            : (save.error as Error).message}
        </p>
      ) : null}
      {remove.isError ? (
        <p className={f.error} role="alert">
          {(remove.error as Error).message}
        </p>
      ) : null}
    </form>
  );
}
