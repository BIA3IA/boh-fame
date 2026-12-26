import { ATTRIBUTE_LABELS, Attribute, CATEGORY_LABELS, CATEGORY_REQUIRED_MESSAGE, Category, DIFFICULTY_LABELS, OCCASION_LABELS, Occasion, type OwnRecipeVisibility, type RecipeBookmark, type RecipeDetail, type RecipeInput, type ReviewNote } from "@boh/contracts";
import { bareYield } from "@boh/domain";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, CircleAlert } from "lucide-react";
import { type FormEvent, type KeyboardEvent, type MutableRefObject, type ReactNode, useCallback, useEffect, useId, useRef, useState } from "react";
import { type Location, useBlocker, useNavigate, useParams, useSearchParams } from "react-router";
import { Button } from "../../components/ui/Button.tsx";
import { Icon } from "../../components/ui/Icon.tsx";
import { PageHeader } from "../../components/ui/Page.tsx";
import { ErrorState, Loading } from "../../components/ui/Status.tsx";
import { api, ApiError, newIdempotencyKey } from "../../lib/api.ts";
import { bookmarkQuery, ensureGuestSession, queryKeys, recipeQuery } from "../../lib/queries.ts";
import { NotFoundPage } from "../misc/NotFoundPage.tsx";
import f from "../forms.module.css";
import styles from "./form.module.css";
import { AccountOnly, GATES } from "../account/AccountGate.tsx";
import { DuplicateNotice, duplicateOf } from "./DuplicateNotice.tsx";
import { contentOf, EMPTY, type FormState, fromDetail, toInput } from "./formState.ts";
import { IngredientRows } from "./IngredientRows.tsx";
import { isBlank, lineRows, rowsFromText, rowsToText, SECTION_MAX, withFreeRow, writtenRows } from "./rows.ts";
import { StepRows } from "./StepRows.tsx";
import { DifficultyChips, hintsFor, TagChips, type TagHints } from "./TagPicker.tsx";
import { type TimeErrors, TimesFields } from "./TimesFields.tsx";
import { PHASES, totalOf } from "./times.ts";
import { YieldField } from "./YieldField.tsx";

type NoteField = ReviewNote["field"];

/** Where each field of the form is, to go there from what is to check. */
const fieldId = (field: NoteField) => `campo-${field}`;

/** Takes the page, and the focus, to what there is to fix in a field of the form: a list or a group opens at its first field to fix. */
export function goToField(field: NoteField) {
  const el = document.getElementById(fieldId(field));
  if (!el) return;
  const find = (selector: string) => el.querySelector<HTMLElement>(selector);
  const total = find('[data-time="total"]') as HTMLInputElement | null;
  const target = el.matches("input, textarea")
    ? el
    : (find('[aria-invalid="true"]') ?? find("[data-check] textarea") ?? find("[data-row] textarea") ?? (total?.value ? total : find('input:not([type="radio"]), button[aria-pressed]')) ?? el);
  el.scrollIntoView({ block: "start" });
  target.focus({ preventScroll: true });
  // Further down a long list.
  target.scrollIntoView({ block: "nearest" });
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
  /** Whether the form differs from what was last saved (or from what it opened with). */
  isDirty(): boolean;
  /** What is written is dealt with: the page may be left without asking. Right before `navigate`. */
  letGo(): void;
}

export interface RecipeFormProps {
  initial: FormState;
  submitLabel: string;
  pendingLabel?: string;
  /** Saves and returns the recipe to open next. */
  onSave: (input: RecipeInput) => Promise<{ id: string; slug: string }>;
  /** Optional second action that keeps the user on the page (e.g. "save draft"). */
  secondary?: { label: string; pendingLabel: string; doneLabel: string; onSave: (input: RecipeInput) => Promise<void> };
  /** A third, quieter action at the end of the bar; it leaves the page by itself, with `control.letGo` (import review: «Non la voglio»). */
  tertiary?: { label: string; pendingLabel: string; onRun: (input: RecipeInput) => Promise<void> };
  /** One short line above the buttons; `details` open on request. */
  notice?: { text: string; details?: string } | null;
  /** Shown above the title (e.g. «Dal segnalibro: …»): what the form starts from. */
  lead?: ReactNode;
  conflictMessage?: string;
  /** Own recipes only: «Rendila pubblica» or «Tienila per te». */
  visibility?: { value: OwnRecipeVisibility; onChange: (v: OwnRecipeVisibility) => void };
  /** What to do when the same recipe is already public (409 DUPLICATE_RECIPE). */
  duplicateHint?: string;
  /** What an import guessed about its tags, said next to them. */
  tagHints?: TagHints;
  /** Right under the title; it is told the fields whose note is dealt with (import review: what to check, the source). */
  afterTitle?: (dealtWith: NoteField[]) => ReactNode;
  /** What an import asks to check: a few words next to each field, until it changes; the whole note is for `afterTitle` to say. */
  notes?: readonly ReviewNote[];
  /** Filled by the form on every render (import review: the words heard in a video). */
  control?: MutableRefObject<RecipeFormControl | null>;
  /** Shown just above the buttons (e.g. «Ho controllato…»). */
  beforeActions?: ReactNode;
  /** Where to go once saved, instead of the recipe (import review: the next draft to check). */
  afterSave?: (saved: { id: string; slug: string }) => { to: string; state?: unknown } | null;

  /** Saving needs a category (import review, docs/algoritmi/import.md §6.2). */
  requireCategory?: boolean;
}

/**
 * The recipe as a sheet of paper (docs/design.md, «Il foglio»): title, ingredients, steps, times,
 * what kind of dish it is, then what is rarely filled in; the actions stay at the bottom.
 */
export function RecipeForm({
  initial: opening,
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
  notes = NO_NOTES,
  afterTitle,
  control,
  beforeActions,
  afterSave,

  requireCategory = false,
}: RecipeFormProps) {
  // What the form opened with: a draft saved for later comes back from the server as new props.
  const [initial] = useState(opening);
  const [state, setState] = useState(initial);
  const contentNow = (s: FormState) => `${visibility?.value ?? ""}${contentOf(s)}`;
  const [lastSaved, setLastSaved] = useState(() => contentNow(initial));
  const dirty = contentNow(state) !== lastSaved;
  const letGo = useLeaveGuard(dirty);
  // What the form holds right now, also between a change and its render: two appends in one
  // handler must each see the lines the other added.
  const latest = useRef(state);
  latest.current = state;
  const append = (field: "ingredients" | "steps", numbered: boolean, incoming: string[]) => {
    const added = newLines(rowsToText(latest.current[field]), incoming, numbered);
    if (!added.length) return 0;
    const fresh = writtenRows(rowsFromText(added.join("\n"), SECTION_MAX[field]));
    const put = (s: FormState): FormState => ({ ...s, [field]: withFreeRow([...writtenRows(s[field]), ...fresh]) });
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
      isDirty: () => dirty,
      letGo,
    };
  });
  const navigate = useNavigate();
  const qc = useQueryClient();
  const ids = { title: useId(), ingredients: useId(), steps: useId(), times: useId(), category: useId() };
  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => setState((s) => ({ ...s, [k]: v }));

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
      letGo();
      void (next ? navigate(next.to, { state: next.state }) : navigate(`/ricette/${r.id}/${r.slug}`));
    },
  });
  const saveSecondary = useMutation({
    mutationFn: () => secondary!.onSave(send()),
    // What was sent, not what has been written meanwhile.
    onSuccess: () => setLastSaved(contentNow(sent.current)),
  });
  const runTertiary = useMutation({ mutationFn: () => tertiary!.onRun(send()) });

  const formRef = useRef<HTMLFormElement>(null);
  // Saving without a required category: say it next to the choices and go there.
  const [askedCategory, setAskedCategory] = useState(0);
  const missingCategory = requireCategory && state.categories.length === 0;
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (missingCategory) {
      // One reason at a time: an older error from the server would contradict this one.
      save.reset();
      saveSecondary.reset();
      runTertiary.reset();
      setAskedCategory((n) => n + 1);
      // No scroll `behavior`: the CSS decides, and stays still for reduced motion (docs/design.md 19).
      requestAnimationFrame(() => goToField("categories"));
      return;
    }
    runTertiary.reset();
    save.mutate();
  };
  const lastError = save.error ?? saveSecondary.error ?? runTertiary.error;
  const err = lastError instanceof ApiError ? lastError : null;
  const fieldErrors = err?.fieldErrors ?? {};
  // An error is about what was sent: once its field changes, it is gone.
  const asSent = (...keys: (keyof FormState)[]) => keys.every((k) => JSON.stringify(state[k]) === JSON.stringify(sent.current[k]));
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
      if (!line) {
        if (rowsToText(state[field]) === rowsToText(sent.current[field])) group ??= messages[0];
      }
      else if (messages[0] && !rows.has(line.id) && state[field].some((r) => r.id === line.id && r.text === line.text)) rows.set(line.id, messages[0]);
    }
    return { rowErrors: rows, error: group };
  };
  const titleError = asSent("title") ? fieldError("title") : undefined;
  const yieldError = asSent("yieldText") ? fieldError("yield") : undefined;
  const descriptionError = asSent("description") ? fieldError("description") : undefined;
  // «times.totalMinutes» goes to its box; what names no box is about the total.
  const timeErrors: TimeErrors = {};
  for (const [path, messages] of Object.entries(fieldErrors)) {
    const [name, key] = path.replace(/^recipe\./, "").split(".");
    if (name !== "times") continue;
    const box = PHASES.find((p) => key === `${p}Minutes`) ?? "total";
    const same = box === "total" ? totalOf(state).totalMinutes === totalOf(sent.current).totalMinutes : state.minutes[box] === sent.current.minutes[box];
    if (same) timeErrors[box] ??= messages[0];
  }
  const ingredientErrors = rowErrorsOf("ingredients");
  const stepErrors = rowErrorsOf("steps");
  const busy = save.isPending || saveSecondary.isPending || runTertiary.isPending;
  const categoryError = missingCategory && (askedCategory > 0 || fieldError("categories")) ? (fieldError("categories") ?? CATEGORY_REQUIRED_MESSAGE) : null;
  const detailsError = descriptionError ?? (["difficulty", "occasions", "attributes"] as const).map((k) => (asSent(k) ? fieldError(k) : undefined)).find(Boolean);
  // «Alcuni campi non sono validi» is over once each of those fields has been changed.
  const named = Object.keys(fieldErrors).map((path) => path.replace(/^recipe\./, "").split(".")[0]!);
  const leftToFix =
    titleError ||
    yieldError ||
    detailsError ||
    Object.keys(timeErrors).length ||
    ingredientErrors.error ||
    ingredientErrors.rowErrors.size ||
    stepErrors.error ||
    stepErrors.rowErrors.size ||
    (named.includes("categories") && asSent("categories"));
  const allFixed = err?.code === "VALIDATION_FAILED" && named.length > 0 && named.every((n) => SHOWN_FIELDS.has(n)) && !leftToFix;
  const duplicate = duplicateOf(lastError);

  // The buttons are always at hand, the reason for a refusal may be far up: go to the first field
  // to fix, else to the message.
  const goToError = useRef(() => {});
  goToError.current = () => {
    const field = formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"], [data-error]');
    if (field?.dataset.error) goToField(field.dataset.error as NoteField);
    else if (field) field.focus();
    else if (categoryError) goToField("categories");
    else formRef.current?.querySelector("[data-alert]")?.scrollIntoView({ block: "nearest" });
  };
  useEffect(() => {
    if (!lastError) return;
    const frame = requestAnimationFrame(() => goToError.current());
    return () => cancelAnimationFrame(frame);
  }, [lastError]);

  // A note is about what the import read: once its field has been dealt with, it is gone.
  const dealtWith = (field: NoteField) => {
    if (field === "title") return state.title !== initial.title;
    if (field === "yield") return state.yieldText !== initial.yieldText;
    if (field === "times") return JSON.stringify([state.minutes, state.summed]) !== JSON.stringify([initial.minutes, initial.summed]);
    if (field === "categories") return state.categories.length > 0;
    // A list that was missing is there; one that was read stays to be compared.
    if (field === "ingredients" || field === "steps") return initial[field].every(isBlank) && !state[field].every(isBlank);
    return false;
  };
  const toCheck = (field: NoteField) => notes.filter((n) => n.field === field && n.level === "warning" && !dealtWith(field));
  const noted = (field: keyof typeof TO_CHECK) => (toCheck(field).length ? <FieldNote text={TO_CHECK[field](state)} /> : null);
  const hints = hintsFor(tagHints, state);

  return (
    <form ref={formRef} onSubmit={onSubmit} onKeyDown={enterGoesOn} noValidate className={styles.form}>
      {lead ? <div className={styles.lead}>{lead}</div> : null}
      <div>
        <label htmlFor={fieldId("title")} className={`${f.label} ${styles.titleLabel}`}>
          Titolo
        </label>
        <div className={`${styles.grow} ${styles.boxed} ${styles.title}`} data-value={state.title || "Come si chiama?"}>
          <textarea
            id={fieldId("title")}
            className={f.input}
            placeholder="Come si chiama?"
            rows={1}
            value={state.title}
            maxLength={160}
            required
            enterKeyHint="next"
            aria-invalid={!!titleError || undefined}
            aria-describedby={titleError ? ids.title : undefined}
            // One line of text on as many rows as it takes; Enter goes on to the ingredients.
            onChange={(e) => set("title", e.target.value.replace(/\s*\n\s*/g, " "))}
            onKeyDown={(e) => {
              if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
              e.preventDefault();
              document.getElementById(fieldId("ingredients"))?.querySelector("textarea")?.focus();
            }}
          />
        </div>
        {titleError ? (
          <p id={ids.title} className={f.error}>
            {titleError}
          </p>
        ) : null}
        {noted("title")}
      </div>
      {afterTitle?.([...new Set(notes.map((n) => n.field))].filter(dealtWith))}

      <div id={fieldId("ingredients")} data-error={ingredientErrors.error ? "ingredients" : undefined} className={styles.section}>
        <div className={styles.head}>
          <h2 id={ids.ingredients}>Ingredienti</h2>
        </div>
        <div id={fieldId("yield")}>
          <YieldField value={state.yieldText} onChange={(v) => set("yieldText", v)} error={yieldError} />
        </div>
        {noted("yield")}
        {noted("ingredients")}
        <IngredientRows titleId={ids.ingredients} rows={state.ingredients} setRows={(r) => set("ingredients", r)} picks={state.picks} setPicks={(p) => set("picks", p)} canAdd={visibility?.value === "private"} {...ingredientErrors} />
      </div>

      <div id={fieldId("steps")} data-error={stepErrors.error ? "steps" : undefined} className={styles.section}>
        <div className={styles.head}>
          <h2 id={ids.steps}>Procedimento</h2>
        </div>
        {noted("steps")}
        <StepRows titleId={ids.steps} rows={state.steps} setRows={(r) => set("steps", r)} {...stepErrors} />
      </div>

      <div id={fieldId("times")} className={styles.section}>
        <div className={styles.head}>
          <h2 id={ids.times}>Quanto ci vuole</h2>
        </div>
        {noted("times")}
        <TimesFields titleId={ids.times} state={state} setState={setState} errors={timeErrors} />
      </div>

      <div id={fieldId("categories")} role="group" aria-labelledby={ids.category} aria-describedby={`${ids.category}-below`} className={styles.section}>
        <div className={styles.head}>
          <h2 id={ids.category}>Che piatto è?</h2>
        </div>
        <div className={styles.categories}>
          <TagChips options={Category.options} labels={CATEGORY_LABELS} chosen={state.categories} onChange={(v) => set("categories", v)} />
        </div>
        <div id={`${ids.category}-below`}>
          {categoryError ? (
            // A new element at each save without a category, so it is announced again.
            <p key={askedCategory} className={f.error} role="alert">
              {categoryError}
            </p>
          ) : toCheck("categories").length ? (
            noted("categories")
          ) : hints.categories ? (
            <p className={f.hint}>{hints.categories}</p>
          ) : missingCategory ? (
            <p className={f.hint}>Serve per salvarla: scegline una.</p>
          ) : null}
        </div>
      </div>

      <MoreDetails state={state} set={set} difficultyHint={hints.difficulty} notes={notes.filter((n) => n.field === "attributes")} error={detailsError} attention={lastError} descriptionError={descriptionError} />

      {visibility ? <VisibilityChoice value={visibility.value} onChange={visibility.onChange} /> : null}
      {notice ? <Notice {...notice} /> : null}
      {beforeActions}

      {duplicate ? (
        <div data-alert className={styles.alert}>
          <DuplicateNotice duplicate={duplicate} />
          {duplicateHint ? <p className={f.hint}>{duplicateHint}</p> : null}
        </div>
      ) : allFixed ? null : err ? (
        <div data-alert role="alert" className={styles.alert}>
          <p className={f.error}>
            {err.code === "VERSION_CONFLICT"
              ? (conflictMessage ?? "La ricetta è stata modificata altrove. Ricarica la pagina per vedere l'ultima versione; il testo qui sopra resta finché non ricarichi.")
              : err.message}
          </p>
        </div>
      ) : lastError ? (
        <div data-alert role="alert" className={styles.alert}>
          <p className={f.error}>Qualcosa è andato storto. Riprova: il testo che hai scritto resta qui.</p>
        </div>
      ) : null}

      <div className={styles.bar}>
        <Button type="submit" variant="accent" disabled={busy}>
          {save.isPending ? pendingLabel : submitLabel}
        </Button>
        {secondary ? (
          <Button variant="secondary" disabled={busy} onClick={() => { runTertiary.reset(); saveSecondary.mutate(); }}>
            {saveSecondary.isPending ? secondary.pendingLabel : secondary.label}
          </Button>
        ) : null}
        {/* Only while it is true: with something changed since, it is not saved any more. */}
        {secondary && saveSecondary.isSuccess && !dirty ? (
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
    </form>
  );
}

/** The fields that say their own error, and take it away once changed. */
const SHOWN_FIELDS: ReadonlySet<string> = new Set(["title", "description", "yield", "times", "difficulty", "categories", "occasions", "attributes", "ingredients", "steps"]);
const NO_NOTES: readonly ReviewNote[] = [];

/** Enter in a one-line field (doses, minutes) goes on to the next one, as in the title: it never saves by surprise. */
function enterGoesOn(e: KeyboardEvent<HTMLFormElement>) {
  const el = e.target;
  if (e.key !== "Enter" || e.defaultPrevented || e.nativeEvent.isComposing || !(el instanceof HTMLInputElement)) return;
  e.preventDefault();
  if (el.type !== "text") return;
  const fields = [...e.currentTarget.querySelectorAll<HTMLElement>('input[type="text"], input:not([type]), textarea, button[aria-pressed]')];
  fields[fields.indexOf(el) + 1]?.focus();
}

const LEAVING = "Le modifiche non sono salvate e si perdono. Uscire lo stesso?";

/**
 * Asks before leaving with changes not saved: another page of the site, «back», a closed tab.
 * Returns what to call once they are saved, before going on.
 */
function useLeaveGuard(dirty: boolean) {
  const holding = useRef(dirty);
  const saved = useRef(false);
  holding.current = dirty && !saved.current;
  const blocker = useBlocker(
    useCallback(
      ({ currentLocation: from, nextLocation: to }: { currentLocation: Location; nextLocation: Location }) =>
        holding.current && (from.pathname !== to.pathname || from.search !== to.search) && !window.confirm(LEAVING),
      [],
    ),
  );
  // Already answered in the question: nothing is left waiting.
  useEffect(() => {
    if (blocker.state === "blocked") blocker.reset();
  }, [blocker]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      if (holding.current) e.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  return () => {
    saved.current = true;
    holding.current = false;
  };
}

/** A few words by the field; why is said once, with the other things to check. */
const TO_CHECK = {
  title: () => "Dagli un titolo tuo.",
  yield: (s: FormState) => (bareYield(s.yieldText) ? "Sono persone o pezzi?" : "Per quante persone è?"),
  ingredients: (s: FormState) => (s.ingredients.every(isBlank) ? "Mancano gli ingredienti." : "Confrontali con l'originale."),
  steps: (s: FormState) => (s.steps.every(isBlank) ? "Manca il procedimento." : "Confrontalo con l'originale."),
  times: (s: FormState) => (totalOf(s).totalMinutes === null ? "Mancano i tempi." : "Il totale non torna con le fasi."),
  categories: () => "Scegline una: serve per salvarla.",
} satisfies Partial<Record<NoteField, (s: FormState) => string>>;

function FieldNote({ text }: { text: string }) {
  return (
    <p className={styles.note}>
      <Icon as={CircleAlert} size={18} />
      <span>
        <span className="visually-hidden">Da controllare: </span>
        {text}
      </span>
    </p>
  );
}

/** One line, and the rest for who wants it. */
function Notice({ text, details }: { text: string; details?: string }) {
  if (!details) return <p className={f.hint}>{text}</p>;
  return (
    <details className={styles.notice}>
      <summary>
        {text}
        <Icon as={ChevronDown} size={18} className="disclosure-chevron" />
      </summary>
      <p>{details}</p>
    </details>
  );
}

const DESCRIPTION_EXAMPLE = "Cremosa, pronta mentre cuoce la pasta.";

/** What is rarely filled in, closed behind one line that says what is already chosen. */
function MoreDetails({
  state,
  set,
  difficultyHint,
  notes,
  error,
  descriptionError,
  attention,
}: {
  state: FormState;
  set: <K extends keyof FormState>(k: K, v: FormState[K]) => void;
  difficultyHint: string | null;
  notes: readonly ReviewNote[];
  error?: string;
  descriptionError?: string;
  /** Changes at each refusal: with an error in here, it opens. */
  attention: unknown;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (attention && error) setOpen(true);
  }, [attention, error]);
  const chosen = [
    state.description.trim() ? "con descrizione" : "",
    state.difficulty === "unknown" ? "" : `${DIFFICULTY_LABELS[state.difficulty]}${difficultyHint ? " (stimata)" : ""}`,
    ...state.occasions.map((o) => OCCASION_LABELS[o]),
    ...state.attributes.map((a) => ATTRIBUTE_LABELS[a]),
  ].filter(Boolean);
  return (
    <details className={styles.more} open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        <span>Altri dettagli</span>
        <small>{chosen.length ? chosen.join(" · ") : "descrizione, difficoltà, occasioni"}</small>
        <Icon as={ChevronDown} size={18} className="disclosure-chevron" />
      </summary>
      <div className={styles.moreBody}>
        {error && !descriptionError ? <p className={f.error}>{error}</p> : null}
        <div>
          <label htmlFor={`${id}-desc`} className={f.label}>
            Descrizione
          </label>
          <div className={`${styles.grow} ${styles.boxed}`} data-value={state.description || DESCRIPTION_EXAMPLE}>
            <textarea
              id={`${id}-desc`}
              className={f.input}
              rows={1}
              maxLength={500}
              placeholder={DESCRIPTION_EXAMPLE}
              aria-invalid={!!descriptionError || undefined}
              aria-describedby={descriptionError ? `${id}-desc-error` : undefined}
              value={state.description}
              // One paragraph: a pasted line break becomes a space.
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) e.preventDefault();
              }}
              onChange={(e) => set("description", e.target.value.replace(/\s*\n\s*/g, " "))}
            />
          </div>
          {descriptionError ? (
            <p id={`${id}-desc-error`} className={f.error}>
              {descriptionError}
            </p>
          ) : null}
        </div>
        <fieldset className={styles.choices}>
          <legend className={f.label}>Difficoltà</legend>
          {difficultyHint ? <p className={f.hint}>{difficultyHint}</p> : null}
          <DifficultyChips value={state.difficulty} onChange={(v) => set("difficulty", v)} />
        </fieldset>
        <fieldset className={styles.choices}>
          <legend className={f.label}>Occasioni</legend>
          <TagChips options={Occasion.options} labels={OCCASION_LABELS} chosen={state.occasions} onChange={(v) => set("occasions", v)} />
        </fieldset>
        <fieldset className={styles.choices}>
          <legend className={f.label}>Caratteristiche</legend>
          {notes.map((n, i) => (
            <p key={i} className={f.hint}>
              {n.message}
            </p>
          ))}
          <TagChips options={Attribute.options} labels={ATTRIBUTE_LABELS} chosen={state.attributes} onChange={(v) => set("attributes", v)} />
        </fieldset>
      </div>
    </details>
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
            ? null
            : { text: "Nel catalogo la leggono tutti", details: "Le ricette importate sono di tutti, con il link all'originale." }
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
      <PageHeader title="Nuova ricetta" lead="La vedi solo tu, finché non decidi di renderla pubblica." />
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
      <PageHeader title="Modifica la ricetta" lead="Salvando crei una nuova versione: quella di adesso resta consultabile." />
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
