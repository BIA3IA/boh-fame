import type { IngredientLineInput, IngredientRef, IngredientResolution, IngredientResolveResponse } from "@boh/contracts";
import { parseIngredientsText } from "@boh/domain";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import { NewFoodWindow } from "../../components/ingredients/NewFoodWindow.tsx";
import { ChoiceMenu } from "../../components/ui/Menu.tsx";
import { api } from "../../lib/api.ts";
import { useDebounced } from "../../lib/hooks.ts";
import { quoted } from "../foods/copy.ts";
import f from "../forms.module.css";
import styles from "./form.module.css";
import { nameKey } from "./formState.ts";
import { readingToNotice, saysTheSame } from "./lineReading.ts";
import { isBlank, isSection, lineRows, type Row, rowText, SECTION_MAX } from "./rows.ts";
import { ROWS_HELP, RowField, RowMenu, RowsUndo, sheetRef, useRowsEditor } from "./RowsEditor.tsx";

type Picks = Record<string, string>;
/** Among the choices of a line, what is not a food: «» is none of them, this opens the window. */
const NEW = "new";

/** What the server said about single rows, by row id. */
export type RowErrors = ReadonlyMap<number, string>;

/**
 * The ingredients, one per line as on paper. What the app read stays out of the way, and shows
 * only when there is something to look at: a food that is not plainly the written one, a question
 * when more than one fits, a food not recognised, an amount read differently.
 */
export function IngredientRows({
  titleId,
  rows,
  setRows,
  picks,
  setPicks,
  error,
  rowErrors,
  canAdd = false,
}: {
  titleId: string;
  rows: Row[];
  setRows: (r: Row[]) => void;
  picks: Picks;
  setPicks: (p: Picks) => void;
  error?: string;
  rowErrors: RowErrors;
  /** A food we don't know can be added: only in a private recipe, a public one never uses private foods (alimenti.md §3.4). */
  canAdd?: boolean;
}) {
  const ids = { help: useId(), error: useId(), how: useId() };
  const [how, setHow] = useState(false);
  // Chosen on this page: shown even when it is the written food, to change one's mind.
  const [chosenHere, setChosenHere] = useState<ReadonlySet<string>>(new Set());
  const [adding, setAdding] = useState<{ name: string; row: number } | null>(null);
  // The names of the foods taken from the window, which the answers for the lines may not have.
  const [taken, setTaken] = useState<ReadonlyMap<string, string>>(new Map());
  // Those just created are private: a recipe made public meanwhile doesn't keep them, and must not look as if it did.
  const [created, setCreated] = useState<ReadonlySet<string>>(new Set());
  const pickOf = (key: string) => (!canAdd && created.has(picks[key] ?? "") ? undefined : picks[key]);
  const editor = useRowsEditor(rows, setRows, "ingredients");
  const lines = useMemo(() => parseIngredientsText(rows.filter((r) => !isBlank(r)).map(rowText)), [rows]);
  // The n-th line read is the n-th row that is neither empty nor a section.
  const lineOf = new Map(lineRows(rows, SECTION_MAX.ingredients).map((r, i) => [r.id, lines[i]]));
  const names = useDebounced(useMemo(() => [...new Set(lines.map((l) => l.name))].slice(0, 80), [lines]), 500);
  const resolved = useQuery({
    queryKey: ["ingredients", "resolve", names],
    queryFn: ({ signal }) => api<IngredientResolveResponse>("/ingredients/resolve", { method: "POST", body: { names }, signal }),
    enabled: names.length > 0,
    staleTime: 5 * 60_000,
    // While a new answer comes, the old one stays: no rows jumping.
    placeholderData: keepPreviousData,
  });
  // Every name read so far keeps its last answer, so a line already resolved (and an open
  // «Quale …?») stays put while lines typed after it are being resolved.
  const known = useRef(new Map<string, IngredientResolution>());
  for (const r of resolved.data?.items ?? []) known.current.set(nameKey(r.name), r);
  const byName = known.current;
  // Counted only once every line on screen has its answer (the names are debounced).
  const settled = resolved.isSuccess && !resolved.isPlaceholderData && !resolved.isFetching && lines.every((l) => byName.has(nameKey(l.name)));
  const open = lines.filter((l) => {
    const r = byName.get(nameKey(l.name));
    return r !== undefined && pickOf(nameKey(l.name)) === undefined && (r.candidates.length > 1 || !r.ingredient);
  });
  const unknown = open.some((l) => byName.get(nameKey(l.name))!.candidates.length <= 1);

  const pick = (key: string, id: string) => {
    setChosenHere((c) => new Set(c).add(key));
    setPicks({ ...picks, [key]: id });
  };
  const take = (food: IngredientRef) => {
    setTaken((t) => new Map(t).set(food.id, food.name));
    pick(nameKey(adding!.name), food.id);
    setBackTo(adding!.row);
    setAdding(null);
  };
  // The button that opened the window goes away with the answer: what took its place on the line has the focus.
  const [backTo, setBackTo] = useState<number | null>(null);
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    if (backTo === null) return;
    list.current?.querySelector<HTMLElement>(`[data-row="${backTo}"] [data-status] button`)?.focus();
    setBackTo(null);
  }, [backTo]);

  return (
    <>
      <div ref={sheetRef(editor)} role="group" aria-labelledby={titleId} aria-describedby={error ? `${ids.help} ${ids.error}` : ids.help} className={styles.sheet}>
        <p id={ids.help} hidden>
          {ROWS_HELP}
        </p>
        {/* One short line for screen readers, not every row on every change. */}
        <p className="visually-hidden" role="status">
          {lines.length ? `${lines.length === 1 ? "1 riga letta" : `${lines.length} righe lette`}${settled && open.length > 0 ? `, ${open.length} da controllare` : ""}` : ""}
        </p>
        <ul ref={list} role="list" className={styles.rows}>
          {rows.map((row, i) => {
            const section = row.section || isSection(row, SECTION_MAX.ingredients);
            const line = lineOf.get(row.id);
            const key = line ? nameKey(line.name) : "";
            const status = line
              ? lineStatus({
                  line,
                  text: row.text,
                  answer: byName.get(key),
                  pick: pickOf(key),
                  chosenHere: chosenHere.has(key),
                  taken,
                  onPick: (id) => pick(key, id),
                  onAdd: canAdd ? () => setAdding({ name: line.name, row: row.id }) : undefined,
                })
              : null;
            return (
              <li key={row.id} data-row={row.id} data-section={section || undefined} data-check={status?.check || undefined} className={styles.row}>
                <div className={styles.rowMain}>
                  <RowField
                    editor={editor}
                    index={i}
                    label={section ? `Nome della parte, riga ${i + 1}` : `Ingrediente, riga ${i + 1}`}
                    placeholder={i === rows.length - 1 ? "Aggiungi: 50 g di pecorino, sale q.b.…" : undefined}
                    invalid={!!error && lines.length === 0 && i === 0}
                    error={rowErrors.get(row.id)}
                  />
                  {status ? <div data-status className={styles.status}>{status.body}</div> : null}
                </div>
                <RowMenu editor={editor} index={i} name={`riga ${i + 1} degli ingredienti`} />
              </li>
            );
          })}
        </ul>
        <RowsUndo editor={editor} />
        <div className={styles.sheetFoot}>
          <button type="button" className={styles.textButton} onClick={() => editor.addSection()}>
            Dividi in parti
          </button>
          <button type="button" className={styles.textButton} aria-expanded={how} aria-controls={ids.how} onClick={() => setHow(!how)}>
            Come si scrive?
          </button>
        </div>
        <div id={ids.how} hidden={!how} className={styles.how}>
          <p>
            <b>Hai già l'elenco?</b> Incollalo: ogni riga diventa un ingrediente.
          </p>
          <p>
            <b>oppure 100 g di pancetta</b>, su una riga sua, vale al posto di quella sopra.
          </p>
          <p>
            <b>prezzemolo (facoltativo)</b> si può saltare.
          </p>
        </div>
      </div>
      {error ? (
        <p id={ids.error} className={f.error}>
          {error}
        </p>
      ) : null}
      {settled && unknown ? <p className={f.hint}>«Non riconosciuto» va bene lo stesso: resta come l'hai scritto, solo che non entra nei costi e nella dispensa.</p> : null}
      {adding !== null ? (
        <NewFoodWindow
          name={adding.name}
          onAdded={(food) => {
            setCreated((ids) => new Set(ids).add(food.id));
            take(food);
          }}
          onUse={take}
          onClose={() => setAdding(null)}
        />
      ) : null}
    </>
  );
}

/** What to say next to a line, or nothing when it was read as written. `check`: it is for the person to look at. */
function lineStatus({
  line,
  text,
  answer,
  pick,
  chosenHere,
  taken,
  onPick,
  onAdd,
}: {
  line: IngredientLineInput;
  text: string;
  answer: IngredientResolution | undefined;
  pick: string | undefined;
  chosenHere: boolean;
  taken: ReadonlyMap<string, string>;
  onPick: (id: string) => void;
  onAdd: (() => void) | undefined;
}): { body: ReactNode; check: boolean } | null {
  const read = readingToNotice(line);
  const amount = read ? <span className={styles.amount}>{read}</span> : null;
  const onlyAmount = amount ? { check: true, body: amount } : null;
  if (!answer) return onlyAmount;

  // More than one food fits, or one was chosen: it can be changed.
  if (answer.candidates.length > 1 || pick !== undefined) {
    const chosen = pick ? (answer.candidates.find((c) => c.id === pick) ?? (answer.ingredient?.id === pick ? answer.ingredient : { name: taken.get(pick) ?? "scelto da te" })) : null;
    if (chosen && !chosenHere && saysTheSame(text, chosen.name)) return onlyAmount;
    const question = `Quale ${line.name}?`;
    const choice = (className: string | undefined, children: ReactNode) => (
      <ChoiceMenu
        label={question}
        value={pick}
        onChange={(v) => (v === NEW ? onAdd?.() : onPick(v))}
        className={className}
        options={[...answer.candidates.map((c) => ({ value: c.id, label: c.name })), { value: "", label: "Nessuno di questi" }, ...(onAdd ? [{ value: NEW, label: "Aggiungi un alimento" }] : [])]}
      >
        {children}
      </ChoiceMenu>
    );
    return {
      check: !!read || pick === undefined,
      body: (
        <>
          {amount}
          {chosen
            ? choice(undefined, <span>{chosen.name}<span className="visually-hidden">, cambia</span></span>)
            : pick === undefined
              ? choice(styles.ask, <span>{question}</span>)
              : choice(undefined, <span>non riconosciuto<span className="visually-hidden">: {question}</span></span>)}
        </>
      ),
    };
  }
  if (!answer.ingredient) {
    return {
      check: true,
      body: (
        <>
          {amount}
          <span>non riconosciuto</span>
          {onAdd ? (
            <button type="button" className={styles.textButton} aria-label={`Aggiungi ${quoted(line)} agli alimenti`} onClick={onAdd}>
              Aggiungi
            </button>
          ) : null}
        </>
      ),
    };
  }
  if (saysTheSame(text, answer.ingredient.name)) return onlyAmount;
  return { check: !!read, body: <>{amount}<span>letto come {answer.ingredient.name}</span></> };
}
