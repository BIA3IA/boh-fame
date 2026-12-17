import type { QuoteRecipeInput, Recalculation, RecalculationChange, ShoppingList } from "@boh/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router";
import { Button } from "../../components/ui/Button.tsx";
import { Stepper } from "../../components/ui/Controls.tsx";
import { api, ApiError, newIdempotencyKey } from "../../lib/api.ts";
import { queryKeys } from "../../lib/queries.ts";
import { useResolvedPlaces } from "../decide/resolved.ts";
import { cap } from "../../lib/text.ts";
import f from "../forms.module.css";
import { qtyLabel } from "../pricing/format.ts";
import { contextName } from "../pricing/labels.ts";
import styles from "./lists.module.css";

export interface DraftSelection {
  key: string;
  title: string;
  recipeId: string | null;
  yieldKind: "servings" | "pieces" | "weight" | "unknown";
  originalYield: string | null;
  input: QuoteRecipeInput;
}

interface Draft {
  selections: DraftSelection[];
  salesContextId: string | null;
  pantryId: string | null;
}

/** A recipe to add, handed over by the recipe page through navigation state (never the URL). */
export type PendingAdd = Omit<DraftSelection, "key">;

const fromList = (list: ShoppingList): Draft => ({
  selections: list.selections.map((s, i) => ({
    key: `${i}:${s.recipeVersionId ?? s.title}`,
    title: s.title,
    recipeId: s.recipeId,
    yieldKind: s.yieldKind,
    originalYield: s.originalYield,
    input: s.input,
  })),
  salesContextId: list.context.salesContextId,
  pantryId: list.context.pantryId,
});

const sameDraft = (a: Draft, b: Draft) =>
  JSON.stringify([a.selections.map((s) => s.input), a.salesContextId, a.pantryId]) ===
  JSON.stringify([b.selections.map((s) => s.input), b.salesContextId, b.pantryId]);

const CHANGE_GROUPS: Array<{ kinds: RecalculationChange["kind"][]; title: string }> = [
  { kinds: ["add"], title: "Da aggiungere" },
  { kinds: ["update"], title: "Quantità cambiate" },
  { kinds: ["top_up"], title: "Già presi, ma ne serve di più" },
  { kinds: ["not_needed"], title: "Già presi, non più necessari" },
  { kinds: ["remove"], title: "Da togliere" },
];

function changeText(c: RecalculationChange): string {
  const b = c.before ? qtyLabel(c.before) : null;
  const a = c.after ? qtyLabel(c.after) : null;
  const name = cap(c.name);
  if (c.kind === "update" && b && a) return `${name}: ${b} → ${a}`;
  if (c.kind === "top_up" && a) return `${name}: +${a}`;
  if (c.kind === "add" && a) return `${name} · ${a}`;
  return name;
}

function Preview({
  preview,
  onApply,
  onCancel,
  applying,
}: {
  preview: Recalculation;
  onApply: () => void;
  onCancel: () => void;
  applying: boolean;
}) {
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => ref.current?.focus(), [preview.recalculationId]);
  const kept = preview.changes.filter((c) => c.kind === "unchanged_checked").length;
  const real = preview.changes.filter((c) => c.kind !== "unchanged_checked");
  return (
    <section className={styles.preview} aria-labelledby="preview-title">
      <h3 id="preview-title" ref={ref} tabIndex={-1} className={styles.previewTitle}>
        Ecco cosa cambia
      </h3>
      <p className={f.hint}>
        {preview.selections.map((s) => `${s.title}${s.targetYield ? ` (${s.targetYield})` : ""}`).join(" · ")}
      </p>
      {real.length === 0 ? <p>Nessuna riga cambia.</p> : null}
      {CHANGE_GROUPS.map((g) => {
        const items = real.filter((c) => g.kinds.includes(c.kind));
        if (items.length === 0) return null;
        return (
          <div key={g.title} className={styles.changeGroup} data-kind={g.kinds[0]}>
            <p className={styles.changeTitle}>{g.title}</p>
            <ul>
              {items.map((c, i) => (
                <li key={`${c.itemId ?? c.name}-${i}`}>{changeText(c)}</li>
              ))}
            </ul>
          </div>
        );
      })}
      <p className={f.hint}>
        {kept > 0 ? `${kept === 1 ? "1 riga già presa resta" : `${kept} righe già prese restano`} com'è. ` : ""}
        {preview.manualKept > 0 ? `${preview.manualKept === 1 ? "La riga aggiunta a mano resta" : `Le ${preview.manualKept} righe aggiunte a mano restano`}.` : ""}
      </p>
      <div className={f.actions}>
        <Button onClick={onApply} disabled={applying}>
          {applying ? "Aggiorno…" : "Aggiorna la lista"}
        </Button>
        <Button variant="secondary" onClick={onCancel} disabled={applying}>
          Annulla
        </Button>
      </div>
    </section>
  );
}

/**
 * Recipes, portions, store and pantry of a list. A change is a server preview
 * first, then an explicit apply of that preview id (spec §15.3).
 */
export function RecipesEditor({ list, pendingAdd, onAddConsumed }: { list: ShoppingList; pendingAdd: PendingAdd | null; onAddConsumed: () => void }) {
  const qc = useQueryClient();
  const places = useResolvedPlaces();
  const base = fromList(list);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [preview, setPreview] = useState<Recalculation | null>(null);
  const ids = { store: useId(), pantry: useId() };
  const current = draft ?? base;
  const dirty = draft !== null && !sameDraft(draft, base);

  const recalc = useMutation({
    mutationFn: (d: Draft) =>
      api<Recalculation>(`/shopping-lists/${list.id}/recalculate`, {
        method: "POST",
        body: { recipes: d.selections.map((s) => s.input), pantryId: d.pantryId, salesContextId: d.salesContextId, loyaltyEligibility: places.loyalty },
      }),
    onSuccess: setPreview,
  });
  const apply = useMutation({
    mutationFn: (p: Recalculation) =>
      api<ShoppingList>(`/shopping-lists/${list.id}/apply-recalculation`, {
        method: "POST",
        body: { recalculationId: p.recalculationId, expectedVersion: p.baseListVersion },
        idempotencyKey: `apply-${p.recalculationId}`,
      }),
    onSuccess: (next) => {
      qc.setQueryData(queryKeys.list(list.id), next);
      void qc.invalidateQueries({ queryKey: queryKeys.lists, exact: true });
      setPreview(null);
      setDraft(null);
    },
  });

  // A recipe handed over from its page: add it and preview at once.
  const consumed = useRef(false);
  useEffect(() => {
    if (!pendingAdd || consumed.current) return;
    consumed.current = true;
    const next: Draft = { ...base, selections: [...base.selections, { ...pendingAdd, key: `new:${newIdempotencyKey()}` }] };
    setDraft(next);
    recalc.mutate(next);
    onAddConsumed();
  }, [pendingAdd]); // eslint-disable-line react-hooks/exhaustive-deps

  const edit = (fn: (d: Draft) => Draft) => {
    setPreview(null);
    apply.reset();
    setDraft(fn(current));
  };
  const setYield = (key: string, v: number) =>
    edit((d) => ({
      ...d,
      selections: d.selections.map((s) =>
        s.key !== key || s.yieldKind === "unknown"
          ? s
          : { ...s, input: { ...s.input, targetYield: String(v) === s.originalYield ? null : { kind: s.yieldKind, value: String(v) } } },
      ),
    }));

  const error = (recalc.error ?? apply.error) as Error | null;
  const stale = apply.error instanceof ApiError && (apply.error.status === 409 || apply.error.status === 410);

  return (
    <section className={styles.recipes} aria-labelledby="recipes-title">
      <h2 id="recipes-title" className={styles.sectionTitle}>
        Ricette e dosi
      </h2>
      <ul className={styles.selections}>
        {current.selections.map((s) => {
          const value = Number(s.input.targetYield?.value ?? s.originalYield ?? "1");
          return (
            <li key={s.key} className={styles.selection}>
              <div className={styles.selectionHead}>
                {s.recipeId ? (
                  <Link to={`/ricette/${s.recipeId}`} className={styles.selectionTitle}>
                    {s.title}
                  </Link>
                ) : (
                  <span className={styles.selectionTitle}>{s.title}</span>
                )}
                <Button
                  variant="secondary"
                  disabled={current.selections.length <= 1}
                  title={current.selections.length <= 1 ? "Una lista ha almeno una ricetta: per togliere tutto elimina la lista" : undefined}
                  onClick={() => edit((d) => ({ ...d, selections: d.selections.filter((x) => x.key !== s.key) }))}
                >
                  Togli<span className="visually-hidden"> {s.title}</span>
                </Button>
              </div>
              {s.yieldKind === "servings" || s.yieldKind === "pieces" ? (
                <Stepper
                  label={s.yieldKind === "servings" ? `Persone per ${s.title}` : `Pezzi per ${s.title}`}
                  value={Number.isFinite(value) && value > 0 ? value : 1}
                  min={1}
                  max={100}
                  onChange={(v) => setYield(s.key, v)}
                  unit={(n) => (s.yieldKind === "servings" ? (n === 1 ? "persona" : "persone") : "pezzi")}
                />
              ) : (
                <p className={f.hint}>{s.yieldKind === "weight" ? "Resa in grammi: dosi originali." : "Resa non indicata: dosi originali."}</p>
              )}
            </li>
          );
        })}
      </ul>

      <div className={styles.places}>
        <div className={f.field}>
          <label htmlFor={ids.store} className={f.label}>
            Negozio
          </label>
          <select id={ids.store} className={f.input} value={current.salesContextId ?? ""} onChange={(e) => edit((d) => ({ ...d, salesContextId: e.target.value || null }))}>
            <option value="">Nessuno: niente prezzi</option>
            {places.contexts.map((c) => (
              <option key={c.id} value={c.id}>
                {contextName(c)}
                {c.dataMode === "demo" ? " (demo)" : ""}
              </option>
            ))}
          </select>
        </div>
        <div className={f.field}>
          <label htmlFor={ids.pantry} className={f.label}>
            Dispensa
          </label>
          <select id={ids.pantry} className={f.input} value={current.pantryId ?? ""} onChange={(e) => edit((d) => ({ ...d, pantryId: e.target.value || null }))}>
            <option value="">Nessuna: compro tutto</option>
            {places.pantries.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      {dirty && !preview ? (
        <div className={styles.dirtyBar} role="status">
          <span>Hai cambiato ricette o dosi: prima vedi cosa cambia nella lista.</span>
          <div className={f.actions}>
            <Button onClick={() => recalc.mutate(current)} disabled={recalc.isPending}>
              {recalc.isPending ? "Calcolo…" : "Vedi cosa cambia"}
            </Button>
            <Button variant="secondary" onClick={() => setDraft(null)}>
              Lascia com'era
            </Button>
          </div>
        </div>
      ) : null}
      {recalc.isPending && !dirty ? <p role="status">Calcolo…</p> : null}

      {preview ? (
        <Preview
          preview={preview}
          applying={apply.isPending}
          onApply={() => apply.mutate(preview)}
          onCancel={() => {
            setPreview(null);
            setDraft(null);
            apply.reset();
          }}
        />
      ) : null}
      {error ? (
        <div className={styles.errorBox} role="alert">
          <p>{error.message}</p>
          {stale ? (
            <Button
              variant="secondary"
              onClick={() => {
                apply.reset();
                setPreview(null);
                void qc.invalidateQueries({ queryKey: queryKeys.list(list.id) });
                recalc.mutate(current);
              }}
            >
              Rifai l'anteprima
            </Button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
