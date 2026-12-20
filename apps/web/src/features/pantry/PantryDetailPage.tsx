import type { IngredientRef, LotQuantityState, PantryDetail, PantryLot, PantrySummary, Unit } from "@boh/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { IngredientPicker } from "../../components/ingredients/IngredientPicker.tsx";
import { Button, ButtonLink } from "../../components/ui/Button.tsx";
import { DateField } from "../../components/ui/DateField.tsx";
import { Select } from "../../components/ui/Select.tsx";
import { Badge, PageHeader } from "../../components/ui/Page.tsx";
import { Empty, ErrorState, Loading } from "../../components/ui/Status.tsx";
import { api, ApiError, newIdempotencyKey } from "../../lib/api.ts";
import { basicsQuery, pantryDetailQuery, queryKeys } from "../../lib/queries.ts";
import { usePreference } from "../../lib/preferences.ts";
import f from "../forms.module.css";
import { parseAmount, qtyLabel, UNIT_OPTIONS } from "../pricing/format.ts";
import styles from "./pantry.module.css";
import { AccountOnly, GATES } from "../account/AccountGate.tsx";
import { houseKeys, housePoll, PANTRY_POLL_MS } from "../houses/data.ts";
import { CopyToMine, MoveToHouse } from "../houses/MoveCopy.tsx";

type Mode = "known" | "present_unknown";

function ModeToggle({ mode, setMode, name }: { mode: Mode; setMode: (m: Mode) => void; name: string }) {
  return (
    <fieldset className={styles.segmented}>
      <legend className="visually-hidden">Quanto ne hai?</legend>
      <label className={styles.segment}>
        <input type="radio" name={name} checked={mode === "known"} onChange={() => setMode("known")} />
        <span>So quanto</span>
      </label>
      <label className={styles.segment}>
        <input type="radio" name={name} checked={mode === "present_unknown"} onChange={() => setMode("present_unknown")} />
        <span>Ce l'ho ma non so quanto</span>
      </label>
    </fieldset>
  );
}

function QuantityFields({ amount, setAmount, unit, setUnit, invalid }: { amount: string; setAmount: (v: string) => void; unit: Unit; setUnit: (u: Unit) => void; invalid: boolean }) {
  const amountId = useId();
  return (
    <div className={styles.qtyRow}>
      <div className={f.field}>
        <label htmlFor={amountId} className={f.label}>
          Quantità
        </label>
        <input
          id={amountId}
          className={f.input}
          inputMode="decimal"
          value={amount}
          aria-invalid={invalid}
          onChange={(e) => setAmount(e.target.value)}
          placeholder="es. 500"
        />
      </div>
      <Select label="Unità" value={unit} onChange={(v) => setUnit(v as Unit)} options={UNIT_OPTIONS} className={styles.unitField} />
    </div>
  );
}

function AddLotForm({ pantry }: { pantry: PantryDetail }) {
  const qc = useQueryClient();
  const [ingredient, setIngredient] = useState<IngredientRef | null>(null);
  const [mode, setMode] = useState<Mode>("known");
  const [amount, setAmount] = useState("");
  const [unit, setUnit] = useState<Unit>("g");
  const [expiresOn, setExpiresOn] = useState("");
  const [pickerKey, setPickerKey] = useState(0);
  const formRef = useRef<HTMLFormElement>(null);
  // After an add the button that had focus is gone: the next ingredient starts from the search.
  useEffect(() => {
    if (pickerKey > 0) formRef.current?.querySelector("input")?.focus();
  }, [pickerKey]);
  const [tried, setTried] = useState(false);
  const intentKey = useRef(newIdempotencyKey());
  const radioName = useId();
  const value = parseAmount(amount);

  const add = useMutation({
    mutationFn: () =>
      api<PantryDetail>(`/pantries/${pantry.id}/lots`, {
        method: "POST",
        idempotencyKey: intentKey.current,
        body: {
          ingredientId: ingredient!.id,
          quantityState: mode,
          quantity: mode === "known" ? { value: value!, unit } : null,
          expiresOn: expiresOn || null,
        },
      }),
    onSuccess: (data) => {
      qc.setQueryData(queryKeys.pantry(pantry.id), data);
      void qc.invalidateQueries({ queryKey: queryKeys.quotes });
      intentKey.current = newIdempotencyKey();
      setIngredient(null);
      setAmount("");
      setExpiresOn("");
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
      <IngredientPicker key={pickerKey} label="Cerca un ingrediente" value={ingredient} onChange={setIngredient} required />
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
          <DateField
            label={
              <>
                Scadenza <span className={styles.optional}>(facoltativa)</span>
              </>
            }
            value={expiresOn}
            onChange={setExpiresOn}
            clearable
          />
          <Button type="submit" disabled={add.isPending}>
            {add.isPending ? "Aggiungo…" : `Aggiungi ${ingredient.name}`}
          </Button>
        </>
      ) : null}
      {add.isError ? <ErrorState error={add.error} /> : null}
    </form>
  );
}

function Basics({ pantry }: { pantry: PantryDetail }) {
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
        Oppure tocca le basi che hai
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
                <span aria-hidden="true">{on ? "✓" : "+"}</span> {b.name}
              </button>
            </li>
          );
        })}
      </ul>
      {add.isError ? <p className={f.error} role="alert">{(add.error as Error).message}</p> : null}
    </section>
  );
}

const STATE_LABEL: Record<LotQuantityState, string> = {
  known: "",
  present_unknown: "Quantità ignota",
  absent: "Finito",
  check_expiry: "Da verificare",
};

/**
 * One row. The edit form starts from the lot as it is when opened and keeps what you type while
 * the house pantry refreshes every 15 s; it saves against the version it opened with, so a
 * change made meanwhile by someone else is a conflict, not overwritten. After a conflict the
 * form shows the lot as it is now, ready to try again.
 */
function LotRow({ pantryId, lot, onRemoved }: { pantryId: string; lot: PantryLot; onRemoved: () => void }) {
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [mode, setMode] = useState<Mode>("known");
  const [amount, setAmount] = useState("");
  const [unit, setUnit] = useState<Unit>("g");
  const [expiresOn, setExpiresOn] = useState("");
  const [baseVersion, setBaseVersion] = useState(lot.version);
  const [reloadAfterConflict, setReloadAfterConflict] = useState(false);
  const fillFrom = (l: PantryLot) => {
    setMode(l.quantityState === "known" ? "known" : "present_unknown");
    setAmount(l.quantity ? l.quantity.value.replace(".", ",") : "");
    setUnit(l.quantity?.unit ?? "g");
    setExpiresOn(l.expiresOn ?? "");
    setBaseVersion(l.version);
  };
  const startEditing = () => {
    fillFrom(lot);
    setEditing(true);
  };
  // The reload after a conflict brought a newer version: the form starts again from it.
  useEffect(() => {
    if (!reloadAfterConflict || lot.version === baseVersion) return;
    setReloadAfterConflict(false);
    fillFrom(lot);
  }, [reloadAfterConflict, lot, baseVersion]);
  const radioName = useId();
  const value = parseAmount(amount);
  const done = (data: PantryDetail) => {
    qc.setQueryData(queryKeys.pantry(pantryId), data);
    void qc.invalidateQueries({ queryKey: queryKeys.quotes });
  };

  const save = useMutation({
    mutationFn: () =>
      api<PantryDetail>(`/pantries/${pantryId}/lots/${lot.id}`, {
        method: "PATCH",
        body: { expectedVersion: baseVersion, quantityState: mode, quantity: mode === "known" ? { value: value!, unit } : null, expiresOn: expiresOn || null, note: lot.note },
      }),
    onSuccess: (data) => {
      done(data);
      setEditing(false);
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
      void qc.invalidateQueries({ queryKey: queryKeys.quotes });
    },
  });

  return (
    <li className={styles.lot} data-lot={lot.id}>
      <div className={styles.lotMain}>
        <span className={styles.lotName}>{lot.ingredient.name}</span>
        <span className={styles.lotQty}>
          {lot.quantity ? qtyLabel(lot.quantity) : <Badge tone={lot.quantityState === "present_unknown" ? "warning" : "muted"}>{STATE_LABEL[lot.quantityState]}</Badge>}
        </span>
        {lot.expiresOn ? (
          lot.expired ? (
            <Badge tone="warning">Scadenza passata: controlla</Badge>
          ) : (
            <span className={styles.lotMeta}>scade il {new Date(lot.expiresOn).toLocaleDateString("it-IT", { day: "numeric", month: "short" })}</span>
          )
        ) : null}
        <span className={styles.lotActions}>
          <Button
            variant="secondary"
            className={styles.iconButton}
            aria-expanded={editing}
            onClick={() => (editing ? setEditing(false) : startEditing())}
            aria-label={`Modifica ${lot.ingredient.name}`}
            title="Modifica"
          >
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M4 20h4l10.5-10.5a2.1 2.1 0 0 0-4-4L4 16z" />
              <path d="M13.5 6.5l4 4" />
            </svg>
          </Button>
          <Button
            variant="danger"
            className={styles.iconButton}
            // aria-disabled, not disabled: the button keeps focus while the removal is saved.
            aria-disabled={remove.isPending || undefined}
            onClick={() => {
              if (!remove.isPending) remove.mutate();
            }}
            aria-label={`Rimuovi ${lot.ingredient.name}`}
            title="Rimuovi"
          >
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 12.5h9l1-12.5M10 11v5M14 11v5" />
            </svg>
          </Button>
        </span>
      </div>
      {remove.isError ? (
        <p className={f.error} role="alert">
          {(remove.error as Error).message}
        </p>
      ) : null}
      {editing ? (
        <form
          className={styles.lotEdit}
          onSubmit={(e) => {
            e.preventDefault();
            if (mode === "known" && !value) return;
            save.mutate();
          }}
        >
          <ModeToggle mode={mode} setMode={setMode} name={radioName} />
          {mode === "known" ? <QuantityFields amount={amount} setAmount={setAmount} unit={unit} setUnit={setUnit} invalid={!value} /> : null}
          <DateField label="Scadenza" value={expiresOn} onChange={setExpiresOn} clearable />
          <div className={f.actions}>
            <Button type="submit" disabled={save.isPending || (mode === "known" && !value)}>
              Salva
            </Button>
            <Button variant="secondary" onClick={() => setEditing(false)}>
              Annulla
            </Button>
          </div>
          {save.isError ? (
            <p className={f.error} role="alert">
              {save.error instanceof ApiError && save.error.code === "VERSION_CONFLICT"
                ? "Questo ingrediente è stato modificato in un'altra scheda: abbiamo ricaricato i dati, riprova."
                : (save.error as Error).message}
            </p>
          ) : null}
        </form>
      ) : null}
    </li>
  );
}

function PantrySettings({ pantry }: { pantry: PantryDetail }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const nameId = useId();
  // What you're typing; null shows the pantry's name, so a refresh never overwrites your typing.
  const [draft, setDraft] = useState<string | null>(null);
  const name = draft ?? pantry.name;
  const [activePantry, setActivePantry] = usePreference("pantryId");
  const rename = useMutation({
    mutationFn: (vars: { name: string; expectedVersion: number }) => api<PantrySummary>(`/pantries/${pantry.id}`, { method: "PATCH", body: vars }),
    onSuccess: () => {
      setDraft(null);
      void qc.invalidateQueries({ queryKey: queryKeys.pantry(pantry.id) });
      void qc.invalidateQueries({ queryKey: queryKeys.pantries });
      if (pantry.owner.kind === "house") void qc.invalidateQueries({ queryKey: houseKeys.pantries(pantry.owner.houseId) });
    },
  });
  const remove = useMutation({
    mutationFn: () => api<void>(`/pantries/${pantry.id}`, { method: "DELETE" }),
    onSuccess: async () => {
      if (activePantry === pantry.id) setActivePantry(null);
      qc.removeQueries({ queryKey: queryKeys.pantry(pantry.id) });
      await qc.invalidateQueries({ queryKey: queryKeys.pantries });
      if (pantry.owner.kind === "house") void qc.invalidateQueries({ queryKey: houseKeys.pantries(pantry.owner.houseId) });
      void navigate("/dispense");
    },
  });
  const conflict = rename.error instanceof ApiError && rename.error.code === "VERSION_CONFLICT";
  return (
    <details className={styles.settings}>
      <summary>Nome e altre azioni</summary>
      <form
        className={f.form}
        onSubmit={(e) => {
          e.preventDefault();
          if (!rename.isPending && name.trim() && name.trim() !== pantry.name) rename.mutate({ name: name.trim(), expectedVersion: pantry.version });
        }}
      >
        <div className={f.field}>
          <label htmlFor={nameId} className={f.label}>
            Nome
          </label>
          <input id={nameId} className={f.input} value={name} maxLength={80} onChange={(e) => setDraft(e.target.value)} />
        </div>
        {/* aria-disabled, not disabled: the button keeps focus while the new name is saved. */}
        <Button type="submit" variant="secondary" aria-disabled={rename.isPending || undefined}>
          Rinomina
        </Button>
      </form>
      {conflict ? (
        <div role="alert">
          <p className={f.error}>La dispensa è stata modificata da un'altra scheda. Ricarica i dati e riprova.</p>
          <Button variant="secondary" onClick={() => void qc.invalidateQueries({ queryKey: queryKeys.pantry(pantry.id) }).then(() => rename.reset())}>
            Ricarica
          </Button>
        </div>
      ) : rename.isError ? (
        <ErrorState error={rename.error} />
      ) : null}
      {pantry.canDelete ? (
        <Button
          variant="danger"
          disabled={remove.isPending}
          onClick={() => {
            const whose = pantry.owner.kind === "house" ? ` per tutta ${pantry.owner.houseName}` : "";
            if (window.confirm(`Eliminare la dispensa “${pantry.name}”${whose}? Non si può annullare.`)) remove.mutate();
          }}
        >
          Elimina dispensa
        </Button>
      ) : (
        <p className={f.hint}>Una dispensa di casa la elimina chi gestisce la casa o chi l'ha creata.</p>
      )}
      {remove.isError ? <ErrorState error={remove.error} /> : null}
      {pantry.owner.kind === "house" ? (
        <CopyToMine kind="pantry" id={pantry.id} name={pantry.name} />
      ) : (
        <MoveToHouse kind="pantry" id={pantry.id} name={pantry.name} />
      )}
    </details>
  );
}

function PantryDetailPageContent() {
  const { pantryId = "" } = useParams();
  // A house pantry follows the others every 15 s while the tab is visible (§10.2).
  const pantry = useQuery({ ...pantryDetailQuery(pantryId), refetchInterval: housePoll(PANTRY_POLL_MS), refetchIntervalInBackground: false });
  const [activePantry, setActivePantry] = usePreference("pantryId");
  // After «Rimuovi» the row (and its focused button) goes away: focus moves to the next row,
  // or to the list's heading when it was the last one.
  const [afterRemove, setAfterRemove] = useState<{ removed: string; next: string | null } | null>(null);
  const lotIds = pantry.data?.lots.map((l) => l.id).join(",");
  useEffect(() => {
    if (!afterRemove || lotIds === undefined || lotIds.split(",").includes(afterRemove.removed)) return;
    setAfterRemove(null);
    // Only when the focus went down with the row: if you moved on meanwhile, it stays with you.
    const active = document.activeElement;
    if (active && active !== document.body) return;
    const next = afterRemove.next ? document.querySelector<HTMLElement>(`[data-lot="${afterRemove.next}"] button`) : null;
    (next ?? document.getElementById("lots-title"))?.focus();
  }, [afterRemove, lotIds]);
  const removedFrom = (list: PantryLot[], i: number) => () => setAfterRemove({ removed: list[i]!.id, next: (list[i + 1] ?? list[i - 1])?.id ?? null });

  if (pantry.isPending) return <Loading />;
  // A 404 wins even over data on screen: left the house while the pantry was open (§6.2).
  if (pantry.isError && (!pantry.data || (pantry.error instanceof ApiError && pantry.error.status === 404))) {
    if (pantry.error instanceof ApiError && (pantry.error.status === 404 || pantry.error.status === 401)) {
      return (
        <>
          <PageHeader title="Dispensa non trovata" lead="Non esiste, è stata eliminata, oppure è di un'altra persona o di una casa in cui non sei." />
          <ButtonLink to="/dispense">Le tue dispense</ButtonLink>
        </>
      );
    }
    return <ErrorState error={pantry.error} onRetry={() => void pantry.refetch()} />;
  }
  const p = pantry.data;
  const active = activePantry === p.id;
  const lots = p.lots.filter((l) => l.quantityState !== "absent");
  const finished = p.lots.filter((l) => l.quantityState === "absent");

  return (
    <>
      <PageHeader
        title={p.name}
        lead={
          p.owner.kind === "house" ? (
            <>
              Dispensa di <Link to={`/casa/${p.owner.houseId}`}>{p.owner.houseName}</Link>: chi è in casa la vede e la aggiorna. Si aggiorna da sola mentre è aperta.
            </>
          ) : (
            "Segna cosa hai in casa: quando ti facciamo la lista della spesa, non te lo facciamo ricomprare."
          )
        }
      >
        <div className={styles.headerActions}>
          {active ? (
            <Badge tone="success">In uso per la spesa</Badge>
          ) : (
            <Button variant="secondary" onClick={() => setActivePantry(p.id)}>
              Usala per la spesa
            </Button>
          )}
        </div>
      </PageHeader>

      {/* Top to bottom, the order you use it in: add (search, or tap a basic), then what's there. */}
      <section className={styles.addCard} aria-labelledby="add-title">
        <h2 id="add-title" className={styles.cardTitle}>
          Cosa hai in casa?
        </h2>
        <div className={styles.addGrid}>
          <AddLotForm pantry={p} />
          <Basics pantry={p} />
        </div>
      </section>

      <div className={styles.layout}>
        <section aria-labelledby="lots-title" className={styles.mainCol}>
          <h2 id="lots-title" className={styles.cardTitle} tabIndex={-1}>
            In dispensa <span className={styles.count}>{lots.length}</span>
          </h2>
          {lots.length === 0 ? (
            <Empty title="Qui è ancora vuoto" art="pantry">
              Cerca un ingrediente qui sopra o tocca una delle basi: anche solo «ce l'ho», senza quantità.
            </Empty>
          ) : (
            <ul className={styles.lots}>
              {lots.map((l, i) => (
                <LotRow key={l.id} pantryId={p.id} lot={l} onRemoved={removedFrom(lots, i)} />
              ))}
            </ul>
          )}
          {finished.length > 0 ? (
            <details className={styles.settings}>
              <summary>Finiti ({finished.length})</summary>
              <ul className={styles.lots}>
                {finished.map((l, i) => (
                  <LotRow key={l.id} pantryId={p.id} lot={l} onRemoved={removedFrom(finished, i)} />
                ))}
              </ul>
            </details>
          ) : null}
          <PantrySettings pantry={p} />
        </section>
      </div>
    </>
  );
}

/** Needs an account (docs/decisions.md, «Cosa serve l'account»); guests see the sign-in panel. */
export function PantryDetailPage() {
  return (
    <AccountOnly title="Dispensa" gate={GATES.pantries}>
      <PantryDetailPageContent />
    </AccountOnly>
  );
}
