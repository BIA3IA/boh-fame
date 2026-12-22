import {
  type ConsumptionPreview,
  type CookFeedback,
  type CookingRecordCreate,
  type CookingRecordResult,
  FEEDBACK_LABELS,
  type QuoteRecipeInput,
} from "@boh/contracts";
import { D } from "@boh/domain";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router";
import { Button } from "../../components/ui/Button.tsx";
import { Chip } from "../../components/ui/Controls.tsx";
import { Phrase } from "../../components/ui/Logo.tsx";
import { api, ApiError } from "../../lib/api.ts";
import { finishOperation, operationId } from "../../lib/operation.ts";
import { ensureGuestSession, queryKeys } from "../../lib/queries.ts";
import { SignInHint } from "../account/AccountGate.tsx";
import { useAccess } from "../account/account.ts";
import { useResolvedPlaces } from "../decide/resolved.ts";
import { cap } from "../../lib/text.ts";
import f from "../forms.module.css";
import { parseAmount, qtyLabel } from "../pricing/format.ts";
import styles from "./cook.module.css";

const unitLabel = (u: string) => (u === "piece" ? "pz" : u);
const decimalIt = (v: string) => new D(v).toDecimalPlaces(2).toString().replace(".", ",");

interface Row {
  use: boolean;
  amount: string;
}

type Props = {
  recipeVersionId: string;
  title: string;
  input: QuoteRecipeInput;
  servings: number | null;
  /** Shown now: the card stays mounted while the cook goes back to the steps, and takes focus when it comes back. */
  active: boolean;
  /** The record is saved: the cooking is over (no way back to the steps, no second record). */
  onSaved?: () => void;
};

/** Focus on the card's heading whenever it is shown, and when its content changes (`key`). */
function useHeadingFocus(active: boolean, key: unknown) {
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (active) ref.current?.focus();
  }, [active, key]);
  return ref;
}

/** The chips' words: «così così» reads «Kind of» here (the owner, 18/12/2026); the history keeps FEEDBACK_LABELS. */
const CHIP_LABELS: Record<CookFeedback, string> = { again: FEEDBACK_LABELS.again, meh: "Kind of", never: FEEDBACK_LABELS.never };

/**
 * End of cooking: one card in place of the steps. With an account: «Com'è andata?» and the history record.
 * Guests just finish: the history and the pantry need an account
 * (docs/decisions.md, «Cosa serve l'account»), so nothing is saved.
 */
export function CookedPanel(props: Props) {
  const access = useAccess();
  if (access === "loading") return null;
  if (access === "visitor") return <GuestFinish active={props.active} />;
  return <AccountCookedPanel {...props} />;
}

function GuestFinish({ active }: { active: boolean }) {
  const headingRef = useHeadingFocus(active, null);
  return (
    <section className={styles.cooked} aria-labelledby="cooked-done">
      <h2 id="cooked-done" ref={headingRef} tabIndex={-1} className={styles.cookedTitle}>
        Buon appetito!
      </h2>
      <p>Ricetta finita: da ospite non salviamo niente.</p>
      <SignInHint>Per segnarla nello storico con il tuo giudizio, e togliere gli ingredienti dalla dispensa, serve un account.</SignInHint>
      <div className={f.actions}>
        <Link to="/scegli" className={styles.linkButton}>
          Cosa cucino la prossima volta?
        </Link>
      </div>
    </section>
  );
}

/**
 * «Com'è andata?» (spec §16.1 «Hai cucinato?», renamed by the owner): a private record,
 * and only if asked an explicit pantry update. Finishing the steps never consumes anything (AC-46).
 */
function AccountCookedPanel({ recipeVersionId, title, input, servings, active, onSaved }: Props) {
  const places = useResolvedPlaces();
  const [usePantry, setUsePantry] = useState(false);
  const [saved, setSaved] = useState<CookingRecordResult | null>(null);
  const headingRef = useHeadingFocus(active, saved !== null);

  if (saved) {
    const r = saved.record;
    return (
      <section className={styles.cooked} aria-labelledby="cooked-done">
        <h2 id="cooked-done" ref={headingRef} tabIndex={-1} className={styles.cookedTitle}>
          Buon appetito!
        </h2>
        <p>
          «{title}» è nello storico{r.feedback ? ` come «${FEEDBACK_LABELS[r.feedback]}»` : ""}.
          {r.consumption && r.consumption.adjustments.length > 0
            ? ` Dalla dispensa «${r.consumption.pantryName ?? ""}» abbiamo tolto ${r.consumption.adjustments.length === 1 ? "1 ingrediente" : `${r.consumption.adjustments.length} ingredienti`}.`
            : " La dispensa non è cambiata."}
        </p>
        {r.consumption && r.consumption.notSubtracted.length > 0 ? (
          <p className={f.hint}>Per alcuni ingredienti in dispensa ce n'era meno di quanto indicato: abbiamo tolto quello che c'era.</p>
        ) : null}
        <div className={f.actions}>
          <Link to="/storico" className={styles.linkButton}>
            Vai allo storico
          </Link>
          {r.consumption?.pantryId ? (
            <Link to={`/dispense/${r.consumption.pantryId}`} className={styles.linkButton}>
              Vedi la dispensa
            </Link>
          ) : null}
          <Link to="/scegli" className={styles.linkButton}>
            Cosa cucino la prossima volta?
          </Link>
        </div>
      </section>
    );
  }

  return (
    <section className={styles.cooked} aria-labelledby="cooked-title" aria-describedby="cooked-lead">
      <h2 id="cooked-title" ref={headingRef} tabIndex={-1} className={styles.cookedTitle}>
        Com'è andata?
      </h2>
      <p id="cooked-lead" className={styles.cookedLead}>
        <Phrase text="I mean, dicci tu." /> Lo segniamo nello storico, solo per te{servings ? `: ${servings} ${servings === 1 ? "persona" : "persone"}` : ""}.
      </p>
      <CookedForm
        recipeVersionId={recipeVersionId}
        input={input}
        servings={servings}
        scope={`cook:${recipeVersionId}`}
        pantryId={usePantry ? places.pantryId : null}
        pantryField={
          places.pantryId ? (
            <label className={styles.check}>
              <input type="checkbox" checked={usePantry} onChange={(e) => setUsePantry(e.target.checked)} />
              <span>Togli gli ingredienti usati dalla dispensa «{places.pantryName}»</span>
            </label>
          ) : places.ready ? (
            <p className={f.hint}>Nessuna dispensa attiva: lo storico si salva lo stesso.</p>
          ) : null
        }
        hint="La dispensa cambia solo se l'hai chiesto qui sopra."
        onSaved={(res) => {
          setSaved(res);
          onSaved?.();
        }}
      />
    </section>
  );
}

/**
 * How it went, what to take from the pantry and «Salva»: the end of cook mode and «Ho cucinato» on a
 * calendar meal (docs/algoritmi/calendario.md §9.1) are this same form. The operation id makes a
 * retry record and subtract once (AC-34).
 */
export function CookedForm({
  recipeVersionId,
  input,
  servings,
  scope,
  mealId,
  pantryId,
  pantryField,
  saveLabel = "Salva",
  hint,
  inRow = false,
  onDraft,
  onSaved,
}: {
  recipeVersionId: string;
  input: QuoteRecipeInput;
  servings: number | null;
  /** Of the operation id: one per thing being cooked. */
  scope: string;
  /** The calendar meal it marks as cooked. */
  mealId?: string;
  /** Where to take the ingredients from; null: nowhere. */
  pantryId: string | null;
  /** How `pantryId` is chosen. */
  pantryField: ReactNode;
  saveLabel?: string;
  hint?: string;
  /** Inside a row of a meal: the button is one of the row's, not the page's. */
  inRow?: boolean;
  /** Whether there is something written and not saved. */
  onDraft?: (unsaved: boolean) => void;
  /** While what it gives back runs, the form still says «Salvo…». */
  onSaved: (res: CookingRecordResult) => unknown;
}) {
  const qc = useQueryClient();
  const [feedback, setFeedback] = useState<CookFeedback | null>(null);
  const [note, setNote] = useState("");
  const [rows, setRows] = useState<Record<string, Row>>({});
  const ids = { note: useId() };

  const preview = useQuery({
    queryKey: [...queryKeys.cookPreview, recipeVersionId, pantryId, JSON.stringify(input), mealId ?? null],
    queryFn: ({ signal }) => api<ConsumptionPreview>("/cooking-records/preview", { method: "POST", body: { recipe: input, pantryId, ...(mealId ? { mealId } : {}) }, signal }),
    enabled: pantryId !== null,
    // Not under the amounts one is writing, but every time the form opens: meanwhile the pantry may
    // have been put right by hand.
    staleTime: Infinity,
    refetchOnMount: "always",
  });
  const usePantry = pantryId !== null;
  // Also while old amounts are read again: what they propose may no longer be there.
  const checking = preview.isPending || preview.isFetching;
  const draft = feedback !== null || note.trim() !== "";
  useEffect(() => {
    onDraft?.(draft);
    return () => onDraft?.(false);
  }, [draft]); // eslint-disable-line react-hooks/exhaustive-deps
  // Ticked off and on again, the amounts written stay; another pantry has its own.
  const rowsOf = useRef<ConsumptionPreview | null>(null);
  useEffect(() => {
    if (!preview.data || rowsOf.current === preview.data) return;
    rowsOf.current = preview.data;
    setRows(
      Object.fromEntries(
        preview.data.items.map((i) => [i.ingredientId, { use: i.fromPantry !== null, amount: i.fromPantry ? decimalIt(i.fromPantry.value) : "" }]),
      ),
    );
  }, [preview.data]);

  const items = (usePantry && preview.data?.items) || [];
  const invalid = usePantry && items.some((i) => rows[i.ingredientId]?.use && parseAmount(rows[i.ingredientId]!.amount) === null);

  const save = useMutation({
    mutationFn: async () => {
      await ensureGuestSession();
      const adjustments =
        usePantry && preview.data
          ? items
              .filter((i) => rows[i.ingredientId]?.use)
              .map((i) => {
                const unit = (i.fromPantry ?? i.required)?.unit ?? "g";
                return { ingredientId: i.ingredientId, quantity: { value: parseAmount(rows[i.ingredientId]!.amount)!, unit } };
              })
          : [];
      const body: CookingRecordCreate = {
        operationId: operationId(scope),
        recipeVersionId,
        servings,
        feedback,
        note: note.trim() || null,
        consumption: usePantry && preview.data && adjustments.length > 0 ? { pantryId: preview.data.pantryId, adjustments } : null,
        ...(mealId ? { mealId } : {}),
      };
      return api<CookingRecordResult>("/cooking-records", { method: "POST", body });
    },
    onSuccess: async (res) => {
      finishOperation(scope);
      void qc.invalidateQueries({ queryKey: queryKeys.cookingRecords });
      // What you cooked and how it went change the home's personal picks.
      void qc.invalidateQueries({ queryKey: queryKeys.today });
      void qc.invalidateQueries({ queryKey: queryKeys.pantries });
      if (res.pantry) qc.setQueryData(queryKeys.pantry(res.pantry.id), res.pantry);
      void qc.invalidateQueries({ queryKey: queryKeys.search });
      // What is left to take is another amount now, for every form.
      void qc.invalidateQueries({ queryKey: queryKeys.cookPreview });
      await onSaved(res);
    },
    onError: (err) => {
      // On a meal the server knows the cooking by itself: a new id cannot take twice, while the old
      // one, of a cooking taken back since, would be refused for ever.
      if (mealId && err instanceof ApiError && err.code === "IDEMPOTENCY_CONFLICT") finishOperation(scope);
    },
  });

  return (
    <div className={styles.cookedForm}>
      <fieldset className={styles.fieldset}>
        <legend className="visually-hidden">La rifaresti?</legend>
        <div className={styles.chips}>
          {(Object.keys(CHIP_LABELS) as CookFeedback[]).map((k) => (
            <Chip key={k} pressed={feedback === k} onClick={() => setFeedback(feedback === k ? null : k)}>
              <Phrase text={CHIP_LABELS[k]} />
            </Chip>
          ))}
        </div>
      </fieldset>

      <div className={f.field}>
        <label htmlFor={ids.note} className={f.label}>
          Nota privata (facoltativa)
        </label>
        <textarea id={ids.note} className={`${f.input} ${styles.textarea}`} value={note} maxLength={2000} rows={2} onChange={(e) => setNote(e.target.value)} placeholder="es. meno sale la prossima volta" />
      </div>

      {pantryField}

      {usePantry ? (
        checking ? (
          <p role="status">Controllo la dispensa…</p>
        ) : preview.isError ? (
          <div>
            <p className={f.error} role="alert">
              {(preview.error as Error).message}
            </p>
            <Button variant="secondary" className="fill-narrow" onClick={() => void preview.refetch()}>
              Ricontrolla la dispensa
            </Button>
          </div>
        ) : items.length === 0 ? (
          <p className={f.hint}>Nessun ingrediente di questa ricetta è nella dispensa.</p>
        ) : (
          <ul className={styles.consume} aria-label="Da togliere dalla dispensa">
            {items.map((i) => {
              const row = rows[i.ingredientId] ?? { use: false, amount: "" };
              const unit = (i.fromPantry ?? i.required)?.unit ?? "g";
              const bad = row.use && parseAmount(row.amount) === null;
              return (
                <li key={i.ingredientId} className={styles.consumeRow}>
                  <label className={styles.check}>
                    <input
                      type="checkbox"
                      checked={row.use}
                      onChange={(e) => setRows((r) => ({ ...r, [i.ingredientId]: { ...row, use: e.target.checked } }))}
                    />
                    <span>
                      {cap(i.name)}
                      <span className={styles.muted}>
                        {i.required ? ` · ricetta: ${qtyLabel(i.required)}` : " · q.b."}
                        {i.presenceUnknown ? " · in dispensa senza quantità" : ""}
                      </span>
                    </span>
                  </label>
                  <span className={styles.amount}>
                    <input
                      className={f.input}
                      inputMode="decimal"
                      aria-label={`Quanto togli di ${i.name} (${unitLabel(unit)})`}
                      value={row.amount}
                      disabled={!row.use}
                      aria-invalid={bad}
                      placeholder="quanto?"
                      onChange={(e) => setRows((r) => ({ ...r, [i.ingredientId]: { ...row, amount: e.target.value } }))}
                    />
                    <span aria-hidden="true">{unitLabel(unit)}</span>
                  </span>
                </li>
              );
            })}
          </ul>
        )
      ) : null}

      <div className={styles.cookedSave}>
        <Button
          size={inRow ? "normal" : "large"}
          variant={inRow ? "secondary" : "primary"}
          className={inRow ? "fill-narrow" : undefined}
          onClick={() => save.mutate()}
          disabled={save.isPending || invalid || (usePantry && (checking || preview.isError))}
        >
          {save.isPending ? "Salvo…" : saveLabel}
        </Button>
        {hint ? <p className={f.hint}>{hint}</p> : null}
      </div>
      {invalid ? <p className={f.error}>Scrivi una quantità valida per le righe selezionate, oppure deselezionale.</p> : null}
      {save.isError ? (
        <p className={f.error} role="alert">
          {(save.error as Error).message}
          {save.error instanceof ApiError && save.error.code === "NETWORK" ? " Riprova: non lo registriamo due volte." : ""}
        </p>
      ) : null}
    </div>
  );
}
