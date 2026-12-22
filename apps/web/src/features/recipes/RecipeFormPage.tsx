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
import { deriveTotalMinutes, formatQuantityIt, ingredientsToText, minutesFromSteps, parseIngredientsText, parseStepsText, parseYield, stepsToText } from "@boh/domain";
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
import { formatMinutes } from "./format.ts";
import { isBlank, isSection, lineRows, type Row, rowsFromText, rowsToText, SECTION_MAX } from "./rows.ts";
import { listRef, RowActions, RowField, RowsFooter, useRowsEditor } from "./RowsEditor.tsx";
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
  /** One row per line, as written: ingredients, «oppure» lines and «Per il sugo:» sections. */
  ingredients: Row[];
  steps: Row[];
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
  ingredients: rowsFromText(""),
  steps: rowsFromText(""),
  picks: {},
};

const key = (name: string) => name.trim().toLowerCase();
const num = (v: string) => (v.trim() === "" ? null : Math.max(0, Math.min(10_080, Math.round(Number(v)))));

export function fromDetail(r: RecipeDetail): FormState {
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
    ingredients: rowsFromText(ingredientsToText(r.ingredients)),
    steps: rowsFromText(r.steps ? stepsToText(r.steps) : ""),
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
    ingredients: rowsFromText(ingredientsToText(r.ingredients)),
    steps: rowsFromText(stepsToText(r.steps)),
    picks,
  };
}

/** The total as it will be saved: written, or the phases summed when they are all known. */
const totalOf = (s: FormState) =>
  deriveTotalMinutes(
    { prepMinutes: num(s.minutes.prep), cookMinutes: num(s.minutes.cook), restMinutes: num(s.minutes.rest), totalMinutes: num(s.minutes.total) },
    s.sequential,
  );

function toInput(s: FormState): RecipeInput {
  const times = totalOf(s);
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
    ingredients: parseIngredientsText(rowsToText(s.ingredients)).map((l) => ({ ...l, ingredientId: s.picks[key(l.name)] || null })),
    steps: parseStepsText(rowsToText(s.steps)),
  };
}

/** What the server said about single rows, by row id. */
type RowErrors = ReadonlyMap<number, string>;

/** The ingredients: a table with one row per line, what the app read next to what was written. */
function Ingredients({ state, setRows, setPicks, error, rowErrors }: { state: FormState; setRows: (r: Row[]) => void; setPicks: (p: Record<string, string>) => void; error?: string; rowErrors: RowErrors }) {
  const ids = { title: useId(), help: useId(), error: useId() };
  const rows = state.ingredients;
  const editor = useRowsEditor(rows, setRows, "ingredients");
  const lines = useMemo(() => parseIngredientsText(rows.map((r) => r.text)), [rows]);
  // The n-th line read is the n-th row that is neither empty nor a section.
  const lineOf = new Map(lineRows(rows, SECTION_MAX.ingredients).map((r, i) => [r.id, lines[i]]));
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
  // Counted only once every line on screen has its answer (the names are debounced).
  const settled = resolved.isSuccess && !resolved.isPlaceholderData && !resolved.isFetching && lines.every((l) => byName.has(key(l.name)));
  // Ambiguous without a choice, or not recognised.
  const toCheck = lines.filter((l) => {
    const r = byName.get(key(l.name));
    return r !== undefined && !state.picks[key(l.name)] && (r.candidates.length > 1 || !r.ingredient);
  }).length;

  const reading = (row: Row): ReactNode => {
    if (isBlank(row)) return null;
    const l = lineOf.get(row.id);
    if (!l) return <span className={f.hint}>Apre una sezione</span>;
    const r = byName.get(key(l.name));
    const pick = state.picks[key(l.name)];
    return (
      <>
        <span>
          {l.quantityKind === "to_taste"
            ? "q.b."
            : l.quantityMin && l.quantityMax
              ? formatQuantityIt(l.quantityMin, l.quantityMax, l.unit, l.unitText)
              : "senza quantità"}
        </span>
        <span className={styles.readName}>{l.name}</span>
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
        {l.optional ? <span className={f.hint}>facoltativo</span> : null}
        {l.alternativeGroup ? <span className={f.hint}>alternativa</span> : null}
      </>
    );
  };

  return (
    <div role="group" aria-labelledby={ids.title} aria-describedby={error ? `${ids.help} ${ids.error}` : ids.help} className={styles.rowsGroup}>
      <h2 id={ids.title} className={styles.rowsTitle}>
        Ingredienti
      </h2>
      <p id={ids.help} className={f.hint}>
        Uno per riga, come su un foglio: «200 g di spaghetti», «2 uova», «sale q.b.». Invio apre la riga dopo; puoi anche incollare un elenco intero.
        Una riga che finisce con i due punti apre una sezione («Per il sugo:»), «oppure» all'inizio dà un'alternativa alla riga sopra,
        «(facoltativo)» segna un ingrediente opzionale.
      </p>
      {/* One short line for screen readers, not the whole table on every change. */}
      <p className="visually-hidden" role="status">
        {lines.length ? `${lines.length === 1 ? "1 riga letta" : `${lines.length} righe lette`}${settled && toCheck > 0 ? `, ${toCheck} da controllare` : ""}` : ""}
      </p>
      {/* The roles are written out: laid out as a grid, some browsers forget it is a table. */}
      <table role="table" aria-labelledby={ids.title} className={styles.table}>
        <thead role="rowgroup">
          <tr role="row">
            <th role="columnheader" scope="col">
              Ingrediente
            </th>
            <th role="columnheader" scope="col">
              Letto come
            </th>
            <th role="columnheader" scope="col">
              <span className="visually-hidden">Azioni</span>
            </th>
          </tr>
        </thead>
        <tbody role="rowgroup" ref={listRef<HTMLTableSectionElement>(editor)}>
          {rows.map((row, i) => (
            <tr role="row" key={row.id} data-row={row.id} data-section={isSection(row.text, SECTION_MAX.ingredients) || undefined}>
              <td role="cell">
                <RowField
                  editor={editor}
                  index={i}
                  label={isSection(row.text, SECTION_MAX.ingredients) ? `Sezione, riga ${i + 1}` : `Ingrediente, riga ${i + 1}`}
                  placeholder={rows.length === 1 ? "200 g di spaghetti" : undefined}
                  invalid={!!error && lines.length === 0 && i === 0}
                  error={rowErrors.get(row.id)}
                />
              </td>
              <td role="cell" className={styles.reading}>
                {reading(row)}
              </td>
              <td role="cell">
                <RowActions editor={editor} index={i} name={`riga ${i + 1} degli ingredienti`} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {error ? (
        <p id={ids.error} className={f.error}>
          {error}
        </p>
      ) : null}
      <RowsFooter editor={editor} addLabel="Aggiungi ingrediente" />
      {lines.length ? (
        <p className={f.hint}>
          Gli ingredienti non riconosciuti restano nella ricetta così come li hai scritti; servono solo a calcolare costi e dispensa più avanti.
        </p>
      ) : null}
    </div>
  );
}

/** The steps: numbered rows. Sections («Per la crema:») take no number, as on the recipe page. */
function Steps({ rows, setRows, error, rowErrors }: { rows: Row[]; setRows: (r: Row[]) => void; error?: string; rowErrors: RowErrors }) {
  const ids = { title: useId(), help: useId(), error: useId() };
  const editor = useRowsEditor(rows, setRows, "steps");
  let count = 0;
  return (
    <div role="group" aria-labelledby={ids.title} aria-describedby={error ? `${ids.help} ${ids.error}` : ids.help} className={styles.rowsGroup}>
      <h2 id={ids.title} className={styles.rowsTitle}>
        Procedimento
      </h2>
      <p id={ids.help} className={f.hint}>
        Un passaggio per riga: i numeri li mettiamo noi. Invio apre il passaggio dopo; se incolli più righe diventano più passaggi.
      </p>
      <ol role="list" ref={listRef<HTMLOListElement>(editor)} className={styles.stepRows}>
        {rows.map((row, i) => {
          const section = isSection(row.text, SECTION_MAX.steps);
          const n = section ? null : ++count;
          return (
            <li key={row.id} data-row={row.id} className={styles.stepRow}>
              <span className={styles.stepNumber} aria-hidden="true">
                {n}
              </span>
              <RowField
                editor={editor}
                index={i}
                label={section ? `Sezione, riga ${i + 1}` : `Passaggio ${n}`}
                placeholder={rows.length === 1 ? "Portate a bollore l'acqua" : undefined}
                error={rowErrors.get(row.id)}
              />
              <RowActions editor={editor} index={i} name={section ? `sezione, riga ${i + 1}` : `passaggio ${n}`} />
            </li>
          );
        })}
      </ol>
      {error ? (
        <p id={ids.error} className={f.error}>
          {error}
        </p>
      ) : null}
      <RowsFooter editor={editor} addLabel="Aggiungi passaggio" />
    </div>
  );
}

const PHASES = [
  ["prep", "Preparazione", "la preparazione"],
  ["cook", "Cottura", "la cottura"],
  ["rest", "Riposo", "il riposo"],
] as const;

/**
 * Times written by hand or worked out: cooking and resting proposed from the steps (they enter
 * only with a tap), the total from the phases. What the app worked out says so; unknown stays
 * unknown, never zero (spec §7.5).
 */
function Times({ state, setState }: { state: FormState; setState: (change: (s: FormState) => FormState) => void }) {
  const hint = useId();
  const fields = useRef<HTMLFieldSetElement>(null);
  const read = useMemo(() => minutesFromSteps(parseStepsText(rowsToText(state.steps)).map((s) => s.text)), [state.steps]);
  const proposed = { prep: null, cook: read.cookMinutes, rest: read.restMinutes };
  // Phases taken from the steps with a tap, until the person writes over them.
  const [taken, setTaken] = useState<Partial<Record<keyof Minutes, string>>>({});
  const write = (k: keyof Minutes, v: string) => setState((s) => ({ ...s, minutes: { ...s.minutes, [k]: v } }));
  const total = totalOf(state);
  const written = state.minutes.total !== "";
  const missing = PHASES.filter(([k]) => state.minutes[k] === "").map(([, , name]) => name);
  const fromSteps = (k: keyof Minutes) => taken[k] !== undefined && taken[k] === state.minutes[k];
  const current = (k: keyof Minutes) => k !== "total" && proposed[k] !== null && String(proposed[k]) === state.minutes[k];
  // Also for a time taken before the steps changed: it stays as it is until the new one is taken.
  const offers = PHASES.filter(([k]) => proposed[k] !== null && (state.minutes[k] === "" || (fromSteps(k) && !current(k))));
  return (
    <fieldset ref={fields} className={styles.times}>
      <legend className={f.label}>Tempi in minuti</legend>
      {([...PHASES, ["total", "Totale"]] as const).map(([k, label]) => (
        <label key={k} className={styles.timeField}>
          <span>{label}</span>
          <input
            className={f.input}
            inputMode="numeric"
            data-time={k}
            value={state.minutes[k]}
            onChange={(e) => {
              setTaken((t) => ({ ...t, [k]: undefined }));
              write(k, e.target.value.replace(/\D/g, "").slice(0, 5));
            }}
          />
          {fromSteps(k) && current(k) ? <span className={f.hint}>dai passaggi</span> : null}
        </label>
      ))}
      {offers.length ? (
        <div className={styles.offers}>
          <p className={f.hint}>Letti nei passaggi, se vanno bene:</p>
          {offers.map(([k, , name]) => (
            <Button
              key={k}
              variant="secondary"
              onClick={() => {
                const v = String(proposed[k]);
                setTaken((t) => ({ ...t, [k]: v }));
                write(k, v);
                // The button goes away: the focus moves to the field it filled.
                fields.current?.querySelector<HTMLElement>(`[data-time="${k}"]`)?.focus();
              }}
            >
              Usa {formatMinutes(proposed[k]!)} per {name}
            </Button>
          ))}
        </div>
      ) : null}
      <label className={`${f.radio} ${styles.sequential}`}>
        <input
          type="checkbox"
          checked={state.sequential && !written}
          disabled={written}
          aria-describedby={hint}
          onChange={() => setState((s) => ({ ...s, sequential: !s.sequential }))}
        />
        Le fasi sono una dopo l'altra: calcola il totale sommandole
      </label>
      <p id={hint} className={f.hint} role="status">
        {written
          ? "Totale scritto da te. Svuotalo per farlo calcolare."
          : total.totalIsDerived
            ? `Totale calcolato: ${formatMinutes(total.totalMinutes!)}.`
            : state.sequential
              ? `Per calcolare il totale ${missing.length === 1 ? "manca" : "mancano"} ${missing.join(", ").replace(/, ([^,]*)$/, " e $1")}: scrivi 0 se non c'è. Finché manca, il totale resta sconosciuto.`
              : "Non sommiamo i tempi da soli, perché spesso si sovrappongono. Senza totale la ricetta non passa i filtri sul tempo."}
      </p>
    </fieldset>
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

/** The form's content to compare: an empty row more is not a change. */
const contentOf = (s: FormState) => JSON.stringify({ ...s, ingredients: rowsToText(s.ingredients), steps: rowsToText(s.steps) });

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
  /** Optional third action, after the second; it leaves the page by itself (import review: «Non la voglio»). */
  tertiary?: { label: string; pendingLabel: string; onRun: (input: RecipeInput) => Promise<void> };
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
  tertiary,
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
  const append = (field: "ingredients" | "steps", numbered: boolean, incoming: string[]) => {
    const added = newLines(rowsToText(latest.current[field]), incoming, numbered);
    if (!added.length) return 0;
    const fresh = rowsFromText(added.join("\n"));
    // After what is written: an empty row left at the end gives way.
    const put = (s: FormState): FormState => ({ ...s, [field]: [...s[field].slice(0, s[field].findLastIndex((r) => !isBlank(r)) + 1), ...fresh] });
    latest.current = put(latest.current);
    setState(put);
    return added.filter((l) => !isSectionHeader(l)).length;
  };
  useEffect(() => {
    if (!control) return;
    control.current = {
      current: () => toInput(state),
      appendIngredients: (lines) => append("ingredients", false, lines),
      appendSteps: (lines) => append("steps", true, lines),
      isDirty: () => contentOf(state) !== contentOf(initial),
    };
  });
  const navigate = useNavigate();
  const qc = useQueryClient();
  const ids = { title: useId(), desc: useId(), yieldId: useId(), tags: useId() };
  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => setState((s) => ({ ...s, [k]: v }));
  const parsedYield = parseYield(state.yieldText);

  // The rows as sent: the server names them by position, and they may move before it answers.
  const sent = useRef(state);
  const send = () => {
    sent.current = state;
    return toInput(state);
  };
  const save = useMutation({
    mutationFn: () => onSave(send()),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: queryKeys.recipes });
      void qc.invalidateQueries({ queryKey: queryKeys.me });
      const next = afterSave?.(r);
      void (next ? navigate(next.to, { state: next.state }) : navigate(`/ricette/${r.id}/${r.slug}`));
    },
  });
  const saveSecondary = useMutation({ mutationFn: () => secondary!.onSave(send()) });
  const runTertiary = useMutation({ mutationFn: () => tertiary!.onRun(send()) });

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
    runTertiary.reset();
    save.mutate();
  };
  const lastError = save.error ?? saveSecondary.error ?? runTertiary.error;
  const err = lastError instanceof ApiError ? lastError : null;
  const fieldErrors = err?.fieldErrors ?? {};
  // Draft endpoints nest the recipe under "recipe.": the form shows the same fields.
  const fieldError = (prefix: string) =>
    Object.entries(fieldErrors)
      .map(([k, v]) => [k.replace(/^recipe\./, ""), v] as const)
      .filter(([k]) => k === prefix || k.startsWith(`${prefix}.`))
      .flatMap(([, v]) => v)[0];
  // «ingredients.3.name» goes to its row, until that row changes; the rest to the whole group.
  const rowErrorsOf = (field: "ingredients" | "steps") => {
    const lines = lineRows(sent.current[field], SECTION_MAX[field]);
    const rows = new Map<number, string>();
    let group: string | undefined;
    for (const [path, messages] of Object.entries(fieldErrors)) {
      const [name, index] = path.replace(/^recipe\./, "").split(".");
      if (name !== field) continue;
      const line = index === undefined ? undefined : lines[Number(index)];
      if (!line) group ??= messages[0];
      else if (messages[0] && !rows.has(line.id) && state[field].some((r) => r.id === line.id && r.text === line.text)) rows.set(line.id, messages[0]);
    }
    return { rowErrors: rows, error: group };
  };
  const busy = save.isPending || saveSecondary.isPending || runTertiary.isPending;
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
      <Times state={state} setState={setState} />

      <Ingredients state={state} setRows={(r) => set("ingredients", r)} setPicks={(p) => set("picks", p)} {...rowErrorsOf("ingredients")} />
      <Steps rows={state.steps} setRows={(r) => set("steps", r)} {...rowErrorsOf("steps")} />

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
          <Button variant="secondary" disabled={busy} onClick={() => { runTertiary.reset(); saveSecondary.mutate(); }}>
            {saveSecondary.isPending ? secondary.pendingLabel : secondary.label}
          </Button>
        ) : null}
        {secondary && saveSecondary.isSuccess && !saveSecondary.isPending ? (
          <p className={f.hint} role="status">
            {secondary.doneLabel}
          </p>
        ) : null}
        {tertiary ? (
          <div className={styles.apart}>
            <Button variant="quiet" disabled={busy} onClick={() => { save.reset(); saveSecondary.reset(); runTertiary.mutate(); }}>
              {runTertiary.isPending ? tertiary.pendingLabel : tertiary.label}
            </Button>
          </div>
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
