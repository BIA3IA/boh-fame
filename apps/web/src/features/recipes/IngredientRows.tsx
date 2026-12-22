import type { IngredientLineInput, IngredientResolution, IngredientResolveResponse } from "@boh/contracts";
import { parseIngredientsText } from "@boh/domain";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { type ReactNode, useId, useMemo, useRef, useState } from "react";
import { ChoiceMenu } from "../../components/ui/Menu.tsx";
import { api } from "../../lib/api.ts";
import { useDebounced } from "../../lib/hooks.ts";
import f from "../forms.module.css";
import styles from "./form.module.css";
import { nameKey } from "./formState.ts";
import { readingToNotice, saysTheSame } from "./lineReading.ts";
import { isBlank, isSection, lineRows, type Row, rowText, SECTION_MAX } from "./rows.ts";
import { ROWS_HELP, RowField, RowMenu, RowsUndo, sheetRef, useRowsEditor } from "./RowsEditor.tsx";

type Picks = Record<string, string>;

/** What the server said about single rows, by row id. */
export type RowErrors = ReadonlyMap<number, string>;

/**
 * The ingredients, one per line as on paper. What the app read stays out of the way: a tick with
 * the food it recognised, a question when more than one fits, and the amount only when it is not
 * plainly the written one.
 */
export function IngredientRows({
  titleId,
  rows,
  setRows,
  picks,
  setPicks,
  error,
  rowErrors,
}: {
  titleId: string;
  rows: Row[];
  setRows: (r: Row[]) => void;
  picks: Picks;
  setPicks: (p: Picks) => void;
  error?: string;
  rowErrors: RowErrors;
}) {
  const ids = { help: useId(), error: useId(), how: useId() };
  const [how, setHow] = useState(false);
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
    // While a new answer comes, the old one stays: no rows turning to «…», no rows jumping.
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
    return r !== undefined && picks[nameKey(l.name)] === undefined && (r.candidates.length > 1 || !r.ingredient);
  });
  const unknown = open.some((l) => byName.get(nameKey(l.name))!.candidates.length <= 1);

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
        <ul role="list" className={styles.rows}>
          {rows.map((row, i) => {
            const section = row.section || isSection(row, SECTION_MAX.ingredients);
            const line = lineOf.get(row.id);
            const status = line ? lineStatus({ line, text: row.text, answer: byName.get(nameKey(line.name)), pick: picks[nameKey(line.name)], onPick: (v) => setPicks({ ...picks, [nameKey(line.name)]: v }) }) : null;
            return (
              <li key={row.id} data-row={row.id} data-section={section || undefined} className={styles.row}>
                <div className={styles.rowMain}>
                  <RowField
                    editor={editor}
                    index={i}
                    label={section ? `Nome della parte, riga ${i + 1}` : `Ingrediente, riga ${i + 1}`}
                    placeholder={i === rows.length - 1 ? "Aggiungi: 50 g di pecorino, sale q.b.…" : undefined}
                    invalid={!!error && lines.length === 0 && i === 0}
                    error={rowErrors.get(row.id)}
                  />
                  {status ? (
                    <div className={styles.status} data-brief={status.brief || undefined}>
                      {status.body}
                    </div>
                  ) : null}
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
          <button type="button" className={`${styles.textButton} ${styles.quiet}`} aria-expanded={how} aria-controls={ids.how} onClick={() => setHow(!how)}>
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
    </>
  );
}

/** What to say next to a line. `brief`: on a phone the tick is enough. */
function lineStatus({
  line,
  text,
  answer,
  pick,
  onPick,
}: {
  line: IngredientLineInput;
  text: string;
  answer: IngredientResolution | undefined;
  pick: string | undefined;
  onPick: (id: string) => void;
}): { body: ReactNode; brief: boolean } {
  const read = readingToNotice(line);
  const amount = read ? <span className={styles.amount}>{read}</span> : null;
  if (!answer) return { brief: !read, body: <>{amount}<span className={styles.unknown}>…</span></> };

  const found = (name: string) => (
    <>
      <span aria-hidden="true">✓</span> <span className={styles.foodName}>{name}</span>
    </>
  );
  // More than one food fits, or one was chosen: it can be changed.
  if (answer.candidates.length > 1 || pick !== undefined) {
    const chosen = pick ? (answer.candidates.find((c) => c.id === pick) ?? (answer.ingredient?.id === pick ? answer.ingredient : { name: "scelto da te" })) : null;
    const question = `Quale ${line.name}?`;
    const choice = (className: string | undefined, children: ReactNode) => (
      <ChoiceMenu
        label={question}
        value={pick}
        onChange={onPick}
        className={className}
        options={[...answer.candidates.map((c) => ({ value: c.id, label: c.name })), { value: "", label: "Nessuno di questi" }]}
      >
        {children}
      </ChoiceMenu>
    );
    return {
      brief: !read && !!chosen && saysTheSame(text, chosen.name),
      body: (
        <>
          {amount}
          {chosen
            ? choice(styles.found, <span>{found(chosen.name)}<span className="visually-hidden">, cambia</span></span>)
            : pick === undefined
              ? choice(styles.ask, <span>{question}</span>)
              : choice(styles.unknown, <span>non riconosciuto<span className="visually-hidden">: {question}</span></span>)}
        </>
      ),
    };
  }
  if (answer.ingredient) return { brief: !read && saysTheSame(text, answer.ingredient.name), body: <>{amount}<span className={styles.found}>{found(answer.ingredient.name)}</span></> };
  return { brief: false, body: <>{amount}<span className={styles.unknown}>non riconosciuto</span></> };
}
