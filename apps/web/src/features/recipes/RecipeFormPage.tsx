import {
  type Attribute,
  CATEGORY_REQUIRED_MESSAGE,
  type Category,
  type Difficulty,
  type IngredientResolution,
  type IngredientResolveResponse,
  type Occasion,
  type OwnRecipeVisibility,
  type RecipeBookmark,
  type RecipeDetail,
  type RecipeInput,
} from "@boh/contracts";
import { deriveTotalMinutes, formatQuantityIt, ingredientsToText, parseIngredientsText, parseStepsText, parseYield, stepsToText } from "@boh/domain";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, type MutableRefObject, type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router";
import { Button } from "../../components/ui/Button.tsx";
import { Select } from "../../components/ui/Select.tsx";
import { Badge, PageHeader } from "../../components/ui/Page.tsx";
import { ErrorState, Loading } from "../../components/ui/Status.tsx";
import { api, ApiError, newIdempotencyKey } from "../../lib/api.ts";
import { useDebounced } from "../../lib/hooks.ts";
import { bookmarkQuery, ensureGuestSession, queryKeys, recipeQuery } from "../../lib/queries.ts";
import { NotFoundPage } from "../misc/NotFoundPage.tsx";
import f from "../forms.module.css";
import styles from "./form.module.css";
import { AccountOnly, GATES } from "../account/AccountGate.tsx";
import { DuplicateNotice, duplicateOf } from "./DuplicateNotice.tsx";
import { type TagHints, TagPicker } from "./TagPicker.tsx";

export type Minutes = { prep: string; cook: string; rest: string; total: string };

export interface FormState {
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

export const EMPTY: FormState = {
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

/** Editable state from a recipe body (e.g. an import draft). */
export function fromInput(r: RecipeInput): FormState {
  const picks: Record<string, string> = {};
  for (const l of r.ingredients) if (l.ingredientId) picks[key(l.name)] = l.ingredientId;
  const m = (v: number | null | undefined) => (v === null || v === undefined ? "" : String(v));
  return {
    title: r.title,
    description: r.description ?? "",
    yieldText: r.yield.raw ?? (r.yield.value ? `${r.yield.value} persone` : ""),
    minutes: { prep: m(r.times.prepMinutes), cook: m(r.times.cookMinutes), rest: m(r.times.restMinutes), total: m(r.times.totalIsDerived ? null : r.times.totalMinutes) },
    sequential: r.times.totalIsDerived,
    difficulty: r.difficulty,
    categories: [...r.categories],
    occasions: [...r.occasions],
    attributes: [...r.attributes],
    ingredientsText: ingredientsToText(r.ingredients),
    stepsText: stepsToText(r.steps),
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

function Preview({ state, setPicks }: { state: FormState; setPicks: (p: Record<string, string>) => void }) {
  const lines = useMemo(() => parseIngredientsText(state.ingredientsText), [state.ingredientsText]);
  const names = useDebounced(useMemo(() => [...new Set(lines.map((l) => l.name))].slice(0, 80), [lines]), 500);
  const resolved = useQuery({
    queryKey: ["ingredients", "resolve", names],
    queryFn: ({ signal }) => api<IngredientResolveResponse>("/ingredients/resolve", { method: "POST", body: { names }, signal }),
    enabled: names.length > 0,
    staleTime: 5 * 60_000,
    // While a new answer comes, the old one stays: no cells turning to «…», no rows jumping.
    placeholderData: keepPreviousData,
  });
  // Every name read so far keeps its last answer, so a line already resolved (and an open
  // «Quale … intendi?») stays put while lines typed after it are being resolved.
  const known = useRef(new Map<string, IngredientResolution>());
  for (const r of resolved.data?.items ?? []) known.current.set(key(r.name), r);
  const byName = known.current;
  if (lines.length === 0) return null;
  // Counted only once every line on screen has its answer (the names are debounced).
  const settled = resolved.isSuccess && !resolved.isPlaceholderData && !resolved.isFetching && lines.every((l) => byName.has(key(l.name)));
  // Ambiguous without a choice, or not recognised.
  const toCheck = lines.filter((l) => {
    const r = byName.get(key(l.name));
    return r !== undefined && !state.picks[key(l.name)] && (r.candidates.length > 1 || !r.ingredient);
  }).length;
  return (
    <div className={styles.preview}>
      {/* One short line for screen readers, not the whole table on every change. */}
      <p className="visually-hidden" role="status">
        {`${lines.length === 1 ? "1 riga letta" : `${lines.length} righe lette`}${settled && toCheck > 0 ? `, ${toCheck} da controllare` : ""}`}
      </p>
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
                    <Select
                      label={`Quale ${l.name} intendi?`}
                      labelHidden
                      value={pick ?? ""}
                      onChange={(v) => setPicks({ ...state.picks, [key(l.name)]: v })}
                      options={[
                        { value: "", label: r.candidates.length > 1 ? "Ambiguo: scegli…" : "Nessuno" },
                        ...r.candidates.map((c) => ({ value: c.id, label: c.name })),
                      ]}
                    />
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

/**
 * A line as compared for «already there»: case and spaces do not count, nor punctuation
 * except between digits («1,5 l» is not «15 l», «1/2» is not «12»); accents count.
 * Steps also lose their numbering («2. Cuoci» is «Cuoci»); ingredients keep it.
 */
const lineKey = (l: string, numbered: boolean) =>
  (numbered ? l.replace(/^\s*\d+[.)]\s+/, "") : l)
    .normalize("NFC")
    .toLowerCase()
    .replace(/(\d)\s*[.,/\-–]\s*(?=\d)/g, "$1#")
    .replace(/[^\p{L}\p{M}\p{N}#]/gu, "");

/** «Per la crema:» and the like: kept even when repeated, they say where the lines after them go. */
const isSectionHeader = (l: string) => /^.{1,80}:$/.test(l.trim()) && l.trim().length <= 60;

/**
 * The lines of `incoming` that `text` does not have yet. Only what is already in the field
 * is skipped: two equal lines in what comes in (the same 100 g of sugar in two sections,
 * the same «Mescola bene.» twice) both go in, and section headers always do.
 */
export function newLines(text: string, incoming: readonly string[], numbered = false): string[] {
  const have = new Set(
    text
      .split("\n")
      .filter((l) => !isSectionHeader(l))
      .map((l) => lineKey(l, numbered))
      .filter(Boolean),
  );
  const added = incoming.filter((l) => l.trim() && (isSectionHeader(l) || !have.has(lineKey(l, numbered))));
  return added.some((l) => !isSectionHeader(l)) ? added : [];
}

/** What a page around the form may do with it: read it as it is now, add ingredient lines. */
export interface RecipeFormControl {
  current(): RecipeInput;
  /** Adds the lines the ingredients do not have yet; returns how many it added. */
  appendIngredients(lines: string[]): number;
  /** One step per line, after the ones written (import review: the caption copied in); skips steps already there, returns how many it added. */
  appendSteps(lines: string[]): number;
  /** Whether the form differs from what it opened with. */
  isDirty(): boolean;
}

export interface RecipeFormProps {
  initial: FormState;
  submitLabel: string;
  pendingLabel?: string;
  /** Saves and returns the recipe to open next. */
  onSave: (input: RecipeInput) => Promise<{ id: string; slug: string }>;
  /** Optional second action that keeps the user on the page (e.g. "save draft"). */
  secondary?: { label: string; pendingLabel: string; doneLabel: string; onSave: (input: RecipeInput) => Promise<void> };
  notice?: ReactNode;
  /** Shown above the title (e.g. «Dal segnalibro: …»): what the form starts from. */
  lead?: ReactNode;
  conflictMessage?: string;
  /** Own recipes only: «Rendila pubblica» or «Tienila per te». */
  visibility?: { value: OwnRecipeVisibility; onChange: (v: OwnRecipeVisibility) => void };
  /** What to do when the same recipe is already public (409 DUPLICATE_RECIPE). */
  duplicateHint?: string;
  /** What an import guessed about its tags, said next to them. */
  tagHints?: TagHints;
  /** Filled by the form on every render (import review: the words heard in a video). */
  control?: MutableRefObject<RecipeFormControl | null>;
  /** Shown just above the buttons (e.g. «Ho controllato…»). */
  beforeActions?: ReactNode;
  /** Where to go once saved, instead of the recipe (import review: the next draft to check). */
  afterSave?: (saved: { id: string; slug: string }) => { to: string; state?: unknown } | null;

  /** Saving needs a category (import review, docs/algoritmi/import.md §6.2). */
  requireCategory?: boolean;
}

export function RecipeForm({
  initial,
  submitLabel,
  pendingLabel = "Salvo…",
  onSave,
  secondary,
  notice,
  lead,
  conflictMessage,
  visibility,
  duplicateHint,
  tagHints,
  control,
  beforeActions,
  afterSave,

  requireCategory = false,
}: RecipeFormProps) {
  const [state, setState] = useState(initial);
  // What the form holds right now, also between a change and its render: two appends in one
  // handler must each see the lines the other added.
  const latest = useRef(state);
  latest.current = state;
  const append = (field: "ingredientsText" | "stepsText", added: string[]) => {
    if (!added.length) return 0;
    const next = [latest.current[field].trimEnd(), ...added].filter(Boolean).join("\n");
    latest.current = { ...latest.current, [field]: next };
    setState((s) => ({ ...s, [field]: [s[field].trimEnd(), ...added].filter(Boolean).join("\n") }));
    return added.filter((l) => !isSectionHeader(l)).length;
  };
  useEffect(() => {
    if (!control) return;
    control.current = {
      current: () => toInput(state),
      appendIngredients: (lines) => append("ingredientsText", newLines(latest.current.ingredientsText, lines)),
      appendSteps: (lines) => append("stepsText", newLines(latest.current.stepsText, lines, true)),
      isDirty: () => JSON.stringify(state) !== JSON.stringify(initial),
    };
  });
  const navigate = useNavigate();
  const qc = useQueryClient();
  const ids = { title: useId(), desc: useId(), yieldId: useId(), ingredients: useId(), steps: useId(), help: useId(), tags: useId() };
  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => setState((s) => ({ ...s, [k]: v }));
  const parsedYield = parseYield(state.yieldText);

  const save = useMutation({
    mutationFn: () => onSave(toInput(state)),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: queryKeys.recipes });
      void qc.invalidateQueries({ queryKey: queryKeys.me });
      const next = afterSave?.(r);
      void (next ? navigate(next.to, { state: next.state }) : navigate(`/ricette/${r.id}/${r.slug}`));
    },
  });
  const saveSecondary = useMutation({ mutationFn: () => secondary!.onSave(toInput(state)) });

  // Saving without a required category: say it next to «Categoria», open it and go there.
  const [askedCategory, setAskedCategory] = useState(0);
  const tagsRef = useRef<HTMLElement>(null);
  const missingCategory = requireCategory && state.categories.length === 0;
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (missingCategory) {
      // One reason at a time: an older error from the server would contradict this one.
      save.reset();
      saveSecondary.reset();
      setAskedCategory((n) => n + 1);
      requestAnimationFrame(() => {
        // No `behavior`: the CSS decides, and stays still for reduced motion (docs/design.md 19).
        tagsRef.current?.scrollIntoView({ block: "start" });
        tagsRef.current?.querySelector<HTMLElement>('[data-section="categoria"] button')?.focus({ preventScroll: true });
      });
      return;
    }
    save.mutate();
  };
  const lastError = save.error ?? saveSecondary.error;
  const err = lastError instanceof ApiError ? lastError : null;
  const fieldErrors = err?.fieldErrors ?? {};
  // Draft endpoints nest the recipe under "recipe.": the form shows the same fields.
  const fieldError = (prefix: string) =>
    Object.entries(fieldErrors)
      .map(([k, v]) => [k.replace(/^recipe\./, ""), v] as const)
      .filter(([k]) => k === prefix || k.startsWith(`${prefix}.`))
      .flatMap(([, v]) => v)[0];
  const busy = save.isPending || saveSecondary.isPending;
  const categoryError = missingCategory && (askedCategory > 0 || fieldError("categories")) ? (fieldError("categories") ?? CATEGORY_REQUIRED_MESSAGE) : null;
  const duplicate = duplicateOf(lastError);

  return (
    <form onSubmit={onSubmit} noValidate className={styles.form}>
      {lead ? <p className={styles.lead}>{lead}</p> : null}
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

      <section ref={tagsRef} className={styles.tags} aria-labelledby={ids.tags}>
        <h2 id={ids.tags} className={styles.tagsTitle}>
          Tag
        </h2>
        <p className={f.hint}>Servono ai filtri e alle proposte: senza categoria o difficoltà la ricetta si trova meno.</p>
        <TagPicker
          value={{ difficulty: state.difficulty, categories: state.categories, occasions: state.occasions, attributes: state.attributes }}
          onChange={(t) => setState((s) => ({ ...s, ...t }))}
          hints={tagHints}
          category={requireCategory ? { required: true, error: categoryError, attention: askedCategory } : undefined}
        />
      </section>

      <div className={f.field}>
        <label htmlFor={ids.yieldId} className={f.label}>
          Dosi per
        </label>
        <input id={ids.yieldId} className={`${f.input} ${styles.yieldInput}`} placeholder="4 persone, 12 biscotti, 1 kg…" value={state.yieldText} maxLength={60} onChange={(e) => set("yieldText", e.target.value)} />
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

      {visibility ? <VisibilityChoice value={visibility.value} onChange={visibility.onChange} /> : null}

      {duplicate ? (
        <div className={styles.alert}>
          <DuplicateNotice duplicate={duplicate} />
          {duplicateHint ? <p className={f.hint}>{duplicateHint}</p> : null}
        </div>
      ) : err ? (
        <div role="alert" className={styles.alert}>
          <p className={f.error}>
            {err.code === "VERSION_CONFLICT"
              ? (conflictMessage ?? "La ricetta è stata modificata altrove. Ricarica la pagina per vedere l'ultima versione; il testo qui sopra resta finché non ricarichi.")
              : err.message}
          </p>
        </div>
      ) : lastError ? (
        <div role="alert" className={styles.alert}>
          <p className={f.error}>Qualcosa è andato storto. Riprova: il testo che hai scritto resta qui.</p>
        </div>
      ) : null}
      {beforeActions}
      <div className={f.actions}>
        <Button type="submit" disabled={busy}>
          {save.isPending ? pendingLabel : submitLabel}
        </Button>
        {secondary ? (
          <Button variant="secondary" disabled={busy} onClick={() => saveSecondary.mutate()}>
            {saveSecondary.isPending ? secondary.pendingLabel : secondary.label}
          </Button>
        ) : null}
        {secondary && saveSecondary.isSuccess && !saveSecondary.isPending ? (
          <p className={f.hint} role="status">
            {secondary.doneLabel}
          </p>
        ) : null}
      </div>
      {notice ? <p className={f.notice}>{notice}</p> : null}
    </form>
  );
}

/**
 * Who reads an own recipe (docs/decisions.md, 18/12/2026): one «Privata» switch, on by
 * default. Off = public, readable by everyone.
 */
function VisibilityChoice({ value, onChange }: { value: OwnRecipeVisibility; onChange: (v: OwnRecipeVisibility) => void }) {
  const hint = useId();
  const isPrivate = value === "private";
  return (
    <div className={styles.visibility}>
      <label className={styles.switch}>
        <input type="checkbox" role="switch" checked={isPrivate} aria-describedby={hint} onChange={() => onChange(isPrivate ? "public" : "private")} />
        <span className={styles.track} aria-hidden="true" />
        <span className={f.label}>Privata</span>
      </label>
      <p id={hint} className={f.hint}>
        {isPrivate
          ? "La vedi solo tu, da ogni dispositivo in cui accedi. Spegnila per renderla pubblica."
          : "Pubblica: la leggono tutti, anche chi non ha un account. Solo tu puoi modificarla."}
      </p>
    </div>
  );
}

function OwnRecipeForm({ initial, existing, bookmark }: { initial: FormState; existing?: RecipeDetail; bookmark?: RecipeBookmark }) {
  const intentKey = useRef(newIdempotencyKey());
  // Imports are always public (they keep their visibility): the choice is for one's own recipes.
  const choosable = !existing || existing.attribution.sourceKey === "own";
  const [visibility, setVisibility] = useState<OwnRecipeVisibility>(existing?.visibility === "public" ? "public" : "private");
  return (
    <RecipeForm
      initial={initial}
      submitLabel={existing ? "Salva nuova versione" : "Salva ricetta"}
      visibility={choosable ? { value: visibility, onChange: setVisibility } : undefined}
      // An import keeps its category in every revision (docs/algoritmi/import.md §6.2).
      requireCategory={!choosable}
      duplicateHint="Cambia il titolo, oppure lasciala privata: in privato i doppioni vanno bene."
      onSave={async (input) => {
        await ensureGuestSession();
        const r = existing
          ? await api<RecipeDetail>(`/recipes/${existing.id}/versions`, {
              method: "POST",
              body: { expectedVersion: existing.version, recipe: input, ...(choosable ? { visibility } : {}) },
            })
          : await api<RecipeDetail>("/recipes", {
              method: "POST",
              // From a bookmark: the recipe cites its link, and the bookmark leaves «Da completare».
              body: { ...input, visibility, ...(bookmark ? { bookmarkId: bookmark.id } : {}) },
              idempotencyKey: intentKey.current,
            });
        intentKey.current = newIdempotencyKey();
        return r;
      }}
      lead={
        bookmark ? (
          <>
            Dal segnalibro:{" "}
            <a href={bookmark.url} target="_blank" rel="noopener noreferrer">
              {bookmark.siteName}
            </a>
            . Salvata, la ricetta cita questo link e il segnalibro esce da «Da completare».
          </>
        ) : null
      }
      notice={
        existing
          ? choosable
            ? "Le versioni precedenti restano consultabili."
            : "Le versioni precedenti restano consultabili. Le ricette importate sono di tutti, con il link all'originale."
          : null
      }
    />
  );
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** «Scrivila tu» from a bookmark (?segnalibro=): title and link already there (docs/algoritmi/import.md §3.3). */
function FromBookmark({ id }: { id: string }) {
  const bookmark = useQuery(bookmarkQuery(id));
  if (bookmark.isPending) return <Loading />;
  if (bookmark.isError) {
    if (bookmark.error instanceof ApiError && bookmark.error.status === 404) {
      return (
        <>
          <p className={f.hint}>Questo segnalibro non c'è più: forse ne hai già scritto la ricetta.</p>
          <OwnRecipeForm initial={EMPTY} />
        </>
      );
    }
    return <ErrorState error={bookmark.error} onRetry={() => void bookmark.refetch()} />;
  }
  return <OwnRecipeForm key={bookmark.data.id} initial={{ ...EMPTY, title: bookmark.data.title }} bookmark={bookmark.data} />;
}

function NewRecipePageContent() {
  const [params] = useSearchParams();
  const bookmarkId = params.get("segnalibro");
  // «Scrivila tu» from a report row: the title found on the page, if any.
  const title = (params.get("titolo") ?? "").trim().slice(0, 160);
  return (
    <div className={styles.formPage}>
      <PageHeader title="Nuova ricetta" lead="Inserisci una tua ricetta. È privata finché non decidi di renderla pubblica." />
      {bookmarkId && UUID.test(bookmarkId) ? <FromBookmark id={bookmarkId} /> : <OwnRecipeForm initial={{ ...EMPTY, title }} />}
    </div>
  );
}

function EditRecipePageContent() {
  const { recipeId = "" } = useParams();
  const recipe = useQuery(recipeQuery(recipeId));
  if (recipe.isPending) return <Loading />;
  if (recipe.isError) {
    if (recipe.error instanceof ApiError && recipe.error.status === 404) return <NotFoundPage />;
    return <ErrorState error={recipe.error} onRetry={() => void recipe.refetch()} />;
  }
  if (!recipe.data.capabilities.canEdit) return <NotFoundPage />;
  return (
    <div className={styles.formPage}>
      <PageHeader title={`Modifica: ${recipe.data.title}`} lead="Salvando crei una nuova versione; quella attuale resta consultabile." />
      <OwnRecipeForm key={recipe.data.currentVersion.id} initial={fromDetail(recipe.data)} existing={recipe.data} />
    </div>
  );
}

/** Needs an account (docs/decisions.md, «Cosa serve l'account»); guests see the sign-in panel. */
export function NewRecipePage() {
  return (
    <AccountOnly title="Nuova ricetta" gate={GATES.recipes}>
      <NewRecipePageContent />
    </AccountOnly>
  );
}

/** Needs an account (docs/decisions.md, «Cosa serve l'account»); guests see the sign-in panel. */
export function EditRecipePage() {
  return (
    <AccountOnly title="Modifica la ricetta" gate={GATES.recipes}>
      <EditRecipePageContent />
    </AccountOnly>
  );
}
