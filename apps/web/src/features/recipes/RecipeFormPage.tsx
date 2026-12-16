import {
  ATTRIBUTE_LABELS,
  Attribute,
  CATEGORY_LABELS,
  Category,
  DIFFICULTY_LABELS,
  Difficulty,
  type IngredientResolution,
  type IngredientResolveResponse,
  OCCASION_LABELS,
  Occasion,
  type RecipeDetail,
  type RecipeInput,
} from "@boh/contracts";
import { deriveTotalMinutes, formatQuantityIt, ingredientsToText, parseIngredientsText, parseStepsText, parseYield, stepsToText } from "@boh/domain";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useId, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router";
import { Button } from "../../components/ui/Button.tsx";
import { Badge, PageHeader } from "../../components/ui/Page.tsx";
import { ErrorState, Loading } from "../../components/ui/Status.tsx";
import { api, ApiError, newIdempotencyKey } from "../../lib/api.ts";
import { useDebounced } from "../../lib/hooks.ts";
import { ensureGuestSession, queryKeys, recipeQuery } from "../../lib/queries.ts";
import { NotFoundPage } from "../misc/NotFoundPage.tsx";
import f from "../forms.module.css";
import styles from "./form.module.css";

type Minutes = { prep: string; cook: string; rest: string; total: string };

interface FormState {
  title: string;
  description: string;
  yieldText: string;
  minutes: Minutes;
  sequential: boolean;
  difficulty: Difficulty;
  categories: Category[];
  occasions: Occasion[];
  attributes: Attribute[];
  ingredientsText: string;
  stepsText: string;
  /** normalized name → chosen canonical ingredient id ("" = none of the candidates) */
  picks: Record<string, string>;
}

const EMPTY: FormState = {
  title: "",
  description: "",
  yieldText: "",
  minutes: { prep: "", cook: "", rest: "", total: "" },
  sequential: false,
  difficulty: "unknown",
  categories: [],
  occasions: [],
  attributes: [],
  ingredientsText: "",
  stepsText: "",
  picks: {},
};

const key = (name: string) => name.trim().toLowerCase();
const num = (v: string) => (v.trim() === "" ? null : Math.max(0, Math.min(10_080, Math.round(Number(v)))));

function fromDetail(r: RecipeDetail): FormState {
  const picks: Record<string, string> = {};
  for (const l of r.ingredients) if (l.resolutionStatus === "confirmed" && l.ingredient) picks[key(l.name)] = l.ingredient.id;
  const m = (v: number | null) => (v === null ? "" : String(v));
  return {
    title: r.title,
    description: r.description ?? "",
    yieldText: r.yield.raw ?? (r.yield.value ? `${r.yield.value} persone` : ""),
    minutes: { prep: m(r.times.prepMinutes), cook: m(r.times.cookMinutes), rest: m(r.times.restMinutes), total: m(r.times.totalIsDerived ? null : r.times.totalMinutes) },
    sequential: r.times.totalIsDerived,
    difficulty: r.difficulty,
    categories: r.categories,
    occasions: r.occasions,
    attributes: r.attributes,
    ingredientsText: ingredientsToText(r.ingredients),
    stepsText: r.steps ? stepsToText(r.steps) : "",
    picks,
  };
}

function toInput(s: FormState): RecipeInput {
  const times = deriveTotalMinutes(
    { prepMinutes: num(s.minutes.prep), cookMinutes: num(s.minutes.cook), restMinutes: num(s.minutes.rest), totalMinutes: num(s.minutes.total) },
    s.sequential,
  );
  return {
    title: s.title.trim(),
    description: s.description.trim() || null,
    yield: parseYield(s.yieldText),
    times: {
      prepMinutes: num(s.minutes.prep),
      cookMinutes: num(s.minutes.cook),
      restMinutes: num(s.minutes.rest),
      activeMinutes: null,
      totalMinutes: times.totalMinutes,
      totalIsDerived: times.totalIsDerived,
    },
    difficulty: s.difficulty,
    categories: s.categories,
    occasions: s.occasions,
    attributes: s.attributes,
    ingredients: parseIngredientsText(s.ingredientsText).map((l) => ({ ...l, ingredientId: s.picks[key(l.name)] || null })),
    steps: parseStepsText(s.stepsText),
  };
}

function Checks<T extends string>({ legend, options, labels, value, onChange }: { legend: string; options: readonly T[]; labels: Record<T, string>; value: T[]; onChange: (v: T[]) => void }) {
  return (
    <fieldset className={styles.checks}>
      <legend className={f.label}>{legend}</legend>
      {options.map((o) => (
        <label key={o} className={f.radio}>
          <input type="checkbox" checked={value.includes(o)} onChange={() => onChange(value.includes(o) ? value.filter((x) => x !== o) : [...value, o])} />
          {labels[o]}
        </label>
      ))}
    </fieldset>
  );
}

function Preview({ state, setPicks }: { state: FormState; setPicks: (p: Record<string, string>) => void }) {
  const lines = useMemo(() => parseIngredientsText(state.ingredientsText), [state.ingredientsText]);
  const names = useDebounced(useMemo(() => [...new Set(lines.map((l) => l.name))].slice(0, 80), [lines]), 500);
  const resolved = useQuery({
    queryKey: ["ingredients", "resolve", names],
    queryFn: ({ signal }) => api<IngredientResolveResponse>("/ingredients/resolve", { method: "POST", body: { names }, signal }),
    enabled: names.length > 0,
    staleTime: 5 * 60_000,
  });
  const byName = new Map<string, IngredientResolution>((resolved.data?.items ?? []).map((r) => [key(r.name), r]));
  if (lines.length === 0) return null;
  return (
    <div className={styles.preview} aria-live="polite">
      <p className={f.label}>Come l'abbiamo letto</p>
      <table className={styles.table}>
        <thead>
          <tr>
            <th scope="col">Quantità</th>
            <th scope="col">Ingrediente</th>
            <th scope="col">Riconosciuto come</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((l, i) => {
            const r = byName.get(key(l.name));
            const pick = state.picks[key(l.name)];
            return (
              <tr key={`${i}-${l.rawText}`}>
                <td>
                  {l.quantityKind === "to_taste"
                    ? "q.b."
                    : l.quantityMin && l.quantityMax
                      ? formatQuantityIt(l.quantityMin, l.quantityMax, l.unit, l.unitText)
                      : "non indicata"}
                </td>
                <td>
                  {l.name}
                  {l.section ? <span className={f.hint}> · {l.section}</span> : null}
                  {l.optional ? <span className={f.hint}> · facoltativo</span> : null}
                  {l.alternativeGroup ? <span className={f.hint}> · alternativa</span> : null}
                </td>
                <td>
                  {!r ? (
                    <span className={f.hint}>…</span>
                  ) : r.candidates.length > 1 || pick !== undefined ? (
                    <select
                      className={f.input}
                      aria-label={`Quale ${l.name} intendi?`}
                      value={pick ?? ""}
                      onChange={(e) => setPicks({ ...state.picks, [key(l.name)]: e.target.value })}
                    >
                      <option value="">{r.candidates.length > 1 ? "Ambiguo: scegli…" : "Nessuno"}</option>
                      {r.candidates.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  ) : r.ingredient ? (
                    <Badge tone="success">{r.ingredient.name}</Badge>
                  ) : (
                    <Badge tone="warning">Non riconosciuto</Badge>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className={f.hint}>
        Gli ingredienti non riconosciuti restano nella ricetta così come li hai scritti; servono solo a calcolare costi e dispensa più avanti.
      </p>
    </div>
  );
}

function RecipeForm({ initial, existing }: { initial: FormState; existing?: RecipeDetail }) {
  const [state, setState] = useState(initial);
  const navigate = useNavigate();
  const qc = useQueryClient();
  const intentKey = useRef(newIdempotencyKey());
  const ids = { title: useId(), desc: useId(), yieldId: useId(), ingredients: useId(), steps: useId(), help: useId() };
  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => setState((s) => ({ ...s, [k]: v }));
  const parsedYield = parseYield(state.yieldText);

  const save = useMutation({
    mutationFn: async () => {
      const input = toInput(state);
      await ensureGuestSession();
      if (existing) {
        return api<RecipeDetail>(`/recipes/${existing.id}/versions`, { method: "POST", body: { expectedVersion: existing.version, recipe: input } });
      }
      return api<RecipeDetail>("/recipes", { method: "POST", body: input, idempotencyKey: intentKey.current });
    },
    onSuccess: (r) => {
      intentKey.current = newIdempotencyKey();
      void qc.invalidateQueries({ queryKey: queryKeys.recipes });
      void qc.invalidateQueries({ queryKey: queryKeys.me });
      void navigate(`/ricette/${r.id}/${r.slug}`);
    },
  });

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate();
  };
  const err = save.error instanceof ApiError ? save.error : null;
  const fieldErrors = err?.fieldErrors ?? {};
  const fieldError = (prefix: string) =>
    Object.entries(fieldErrors)
      .filter(([k]) => k === prefix || k.startsWith(`${prefix}.`))
      .flatMap(([, v]) => v)[0];

  return (
    <form onSubmit={onSubmit} noValidate className={styles.form}>
      <div className={f.field}>
        <label htmlFor={ids.title} className={f.label}>
          Titolo
        </label>
        <input id={ids.title} className={f.input} value={state.title} maxLength={160} required aria-invalid={!!fieldError("title")} onChange={(e) => set("title", e.target.value)} />
        {fieldError("title") ? <p className={f.error}>{fieldError("title")}</p> : null}
      </div>
      <div className={f.field}>
        <label htmlFor={ids.desc} className={f.label}>
          Descrizione breve <span className={f.hint}>(facoltativa)</span>
        </label>
        <input id={ids.desc} className={f.input} value={state.description} maxLength={500} onChange={(e) => set("description", e.target.value)} />
      </div>

      <div className={styles.twoCols}>
        <div className={f.field}>
          <label htmlFor={ids.yieldId} className={f.label}>
            Dosi per
          </label>
          <input id={ids.yieldId} className={f.input} placeholder="4 persone, 12 biscotti, 1 kg…" value={state.yieldText} maxLength={60} onChange={(e) => set("yieldText", e.target.value)} />
          <p className={f.hint}>
            {parsedYield.kind === "servings" && parsedYield.value
              ? `Letto come ${parsedYield.value} persone: potrai ridimensionare le dosi.`
              : parsedYield.kind === "pieces"
                ? `Letto come ${parsedYield.value} pezzi: le dosi si adattano ai pezzi, non alle persone.`
                : parsedYield.kind === "weight"
                  ? `Letto come ${parsedYield.value} g.`
                  : state.yieldText.trim()
                    ? "Non riconosciuto: la ricetta si salva, ma le dosi non si potranno ridimensionare."
                    : "Se non lo indichi, le dosi non si potranno ridimensionare."}
          </p>
        </div>
        <fieldset className={styles.checks}>
          <legend className={f.label}>Difficoltà</legend>
          {Difficulty.options.map((d) => (
            <label key={d} className={f.radio}>
              <input type="radio" name="difficulty" checked={state.difficulty === d} onChange={() => set("difficulty", d)} />
              {DIFFICULTY_LABELS[d]}
            </label>
          ))}
        </fieldset>
      </div>

      <fieldset className={styles.times}>
        <legend className={f.label}>Tempi in minuti</legend>
        {(
          [
            ["prep", "Preparazione"],
            ["cook", "Cottura"],
            ["rest", "Riposo"],
            ["total", "Totale"],
          ] as const
        ).map(([k, label]) => (
          <label key={k} className={styles.timeField}>
            <span>{label}</span>
            <input
              className={f.input}
              inputMode="numeric"
              value={state.minutes[k]}
              onChange={(e) => set("minutes", { ...state.minutes, [k]: e.target.value.replace(/\D/g, "").slice(0, 5) })}
            />
          </label>
        ))}
        <label className={f.radio}>
          <input type="checkbox" checked={state.sequential} disabled={state.minutes.total !== ""} onChange={() => set("sequential", !state.sequential)} />
          Le fasi sono una dopo l'altra: calcola il totale sommandole
        </label>
        <p className={f.hint}>Non sommiamo i tempi da soli, perché spesso si sovrappongono. Senza totale la ricetta non passa i filtri sul tempo.</p>
      </fieldset>

      <Checks legend="Categorie" options={Category.options} labels={CATEGORY_LABELS} value={state.categories} onChange={(v) => set("categories", v)} />
      <Checks legend="Occasioni" options={Occasion.options} labels={OCCASION_LABELS} value={state.occasions} onChange={(v) => set("occasions", v)} />
      <Checks legend="Caratteristiche" options={Attribute.options} labels={ATTRIBUTE_LABELS} value={state.attributes} onChange={(v) => set("attributes", v)} />

      <div className={f.field}>
        <label htmlFor={ids.ingredients} className={f.label}>
          Ingredienti, uno per riga
        </label>
        <p id={ids.help} className={f.hint}>
          Scrivi come faresti su un foglio: «200 g di spaghetti», «2 uova», «sale q.b.». Una riga che finisce con i due punti apre una sezione
          («Per il sugo:»). Inizia con «oppure» per un'alternativa alla riga sopra. Aggiungi «(facoltativo)» agli ingredienti opzionali.
        </p>
        <textarea
          id={ids.ingredients}
          aria-describedby={ids.help}
          className={`${f.input} ${styles.textarea}`}
          rows={10}
          value={state.ingredientsText}
          aria-invalid={!!fieldError("ingredients")}
          onChange={(e) => set("ingredientsText", e.target.value)}
        />
        {fieldError("ingredients") ? <p className={f.error}>{fieldError("ingredients")}</p> : null}
      </div>
      <Preview state={state} setPicks={(p) => set("picks", p)} />

      <div className={f.field}>
        <label htmlFor={ids.steps} className={f.label}>
          Procedimento, un passaggio per riga
        </label>
        <textarea id={ids.steps} className={`${f.input} ${styles.textarea}`} rows={8} value={state.stepsText} onChange={(e) => set("stepsText", e.target.value)} />
      </div>

      {err ? (
        <div role="alert" className={styles.alert}>
          <p className={f.error}>{err.code === "VERSION_CONFLICT" ? "La ricetta è stata modificata altrove. Ricarica la pagina per vedere l'ultima versione; il testo qui sopra resta finché non ricarichi." : err.message}</p>
        </div>
      ) : null}
      <div className={f.actions}>
        <Button type="submit" disabled={save.isPending}>
          {save.isPending ? "Salvo…" : existing ? "Salva nuova versione" : "Salva ricetta"}
        </Button>
      </div>
      <p className={f.notice}>
        {existing
          ? "Le versioni precedenti restano consultabili."
          : "La ricetta è privata: la vedi solo tu da questo browser. I tuoi dati sono salvati sul servizio e accessibili da questo browser. Se cancelli i cookie, potresti perdere l'accesso."}
      </p>
    </form>
  );
}

export function NewRecipePage() {
  return (
    <>
      <PageHeader title="Nuova ricetta" lead="Inserisci una tua ricetta. La vedi solo tu." />
      <RecipeForm initial={EMPTY} />
    </>
  );
}

export function EditRecipePage() {
  const { recipeId = "" } = useParams();
  const recipe = useQuery(recipeQuery(recipeId));
  if (recipe.isPending) return <Loading />;
  if (recipe.isError) {
    if (recipe.error instanceof ApiError && recipe.error.status === 404) return <NotFoundPage />;
    return <ErrorState error={recipe.error} onRetry={() => void recipe.refetch()} />;
  }
  if (!recipe.data.capabilities.canEdit) return <NotFoundPage />;
  return (
    <>
      <PageHeader title={`Modifica: ${recipe.data.title}`} lead="Salvando crei una nuova versione; quella attuale resta consultabile." />
      <RecipeForm key={recipe.data.currentVersion.id} initial={fromDetail(recipe.data)} existing={recipe.data} />
    </>
  );
}
