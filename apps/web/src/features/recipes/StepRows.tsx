import { useId } from "react";
import f from "../forms.module.css";
import styles from "./form.module.css";
import type { RowErrors } from "./IngredientRows.tsx";
import { isSection, type Row, SECTION_MAX } from "./rows.ts";
import { ROWS_HELP, RowField, RowMenu, RowsUndo, sheetRef, useRowsEditor } from "./RowsEditor.tsx";

/** The steps: numbered rows. The name of a part takes no number, as on the recipe page. */
export function StepRows({ titleId, rows, setRows, error, rowErrors }: { titleId: string; rows: Row[]; setRows: (r: Row[]) => void; error?: string; rowErrors: RowErrors }) {
  const ids = { help: useId(), error: useId() };
  const editor = useRowsEditor(rows, setRows, "steps");
  let count = 0;
  return (
    <>
      <div ref={sheetRef(editor)} role="group" aria-labelledby={titleId} aria-describedby={error ? `${ids.help} ${ids.error}` : ids.help} className={styles.sheet}>
        <p id={ids.help} hidden>
          {ROWS_HELP}
        </p>
        <ol role="list" className={styles.rows}>
          {rows.map((row, i) => {
            const section = row.section || isSection(row, SECTION_MAX.steps);
            const n = section ? null : ++count;
            return (
              <li key={row.id} data-row={row.id} data-section={section || undefined} className={styles.row}>
                {n === null ? null : (
                  <span className={styles.stepNumber} aria-hidden="true">
                    {n}
                  </span>
                )}
                <RowField
                  editor={editor}
                  index={i}
                  label={section ? `Nome della parte, riga ${i + 1}` : `Passaggio ${n}`}
                  placeholder={i < rows.length - 1 ? undefined : i === 0 ? "Portate a bollore l'acqua…" : "Poi cosa si fa?"}
                  error={rowErrors.get(row.id)}
                />
                <RowMenu editor={editor} index={i} name={section ? `parte, riga ${i + 1} del procedimento` : `passaggio ${n}`} />
              </li>
            );
          })}
        </ol>
        <RowsUndo editor={editor} />
      </div>
      {error ? (
        <p id={ids.error} className={f.error}>
          {error}
        </p>
      ) : null}
    </>
  );
}
