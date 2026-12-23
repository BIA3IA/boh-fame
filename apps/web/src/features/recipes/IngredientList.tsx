import type { IngredientLine } from "@boh/contracts";
import { type D, formatNumberIt, formatQuantityIt, scaleLine } from "@boh/domain";
import { Fragment, type ReactNode, useId } from "react";
import styles from "./detail.module.css";

export interface IngredientChoices {
  /** alternative group → chosen line id */
  alternatives: Record<string, string>;
  /** optional line ids the user added */
  optionals: string[];
  /** line id → chosen rounded value for indivisible quantities */
  rounding: Record<string, string>;
}

/**
 * A line's quantity in two parts: the number for the quantity column, and what goes with
 * it («fissa», «da confermare…», the rounding choices) for the line under the name. Kept
 * apart so the names start on the same edge in every row (docs/decisions.md, 19/12/2026).
 */
function quantityParts(line: IngredientLine, factor: D, choices: IngredientChoices, onRound: (value: string) => void): { main: ReactNode; extra: ReactNode } {
  const q = scaleLine(line, factor);
  switch (q.kind) {
    case "to_taste":
      return { main: "q.b.", extra: null };
    case "unspecified":
      // A dash in the column and no line of its own: salt and parsley without a dose are ordinary.
      return {
        main: (
          <span className={styles.qtyMuted}>
            <span aria-hidden="true">–</span>
            <span className="visually-hidden">quantità non indicata</span>
          </span>
        ),
        extra: null,
      };
    case "fixed":
      return { main: formatQuantityIt(q.min, q.max, q.unit, q.unitText), extra: "dose fissa" };
    case "manual":
      return {
        main: formatQuantityIt(q.min, q.max, q.unit, q.unitText),
        extra: `da confermare: in proporzione sarebbero ${formatQuantityIt(q.theoreticalMin, q.theoreticalMax, q.unit, q.unitText)}`,
      };
    case "scaled": {
      if (!q.rounding) return { main: formatQuantityIt(q.min, q.max, q.unit, q.unitText), extra: null };
      const chosen = choices.rounding[line.id];
      const theoretical = formatNumberIt(q.rounding.theoretical, q.unit).text;
      return {
        main: chosen ? formatQuantityIt(chosen, chosen, q.unit, q.unitText) : `${theoretical}${q.unitText ? ` ${q.unitText}` : ""}`,
        extra: (
          <span className={styles.rounding} role="group" aria-label={`Arrotonda ${line.name}: in proporzione sarebbero ${theoretical}`}>
            {q.rounding.options.map((o) => (
              <button key={o} type="button" className={styles.roundBtn} aria-pressed={chosen === o} onClick={() => onRound(chosen === o ? "" : o)}>
                usa {formatNumberIt(o, q.unit).text}
              </button>
            ))}
          </span>
        ),
      };
    }
  }
}

function LineBody({
  line,
  factor,
  choices,
  onRound,
  muted,
  tag,
  control,
  toCheck,
}: {
  line: IngredientLine;
  factor: D;
  choices: IngredientChoices;
  onRound: (v: string) => void;
  muted?: boolean;
  /** A word for the line under the name: «facoltativo». */
  tag?: string;
  /** The checkbox or radio of a line to choose, in the quantity column so the names stay aligned. */
  control?: ReactNode;
  toCheck?: ReadonlySet<string>;
}) {
  const { main, extra } = quantityParts(line, factor, choices, onRound);
  const notes: ReactNode[] = [];
  if (extra) notes.push(extra);
  if (tag) notes.push(tag);
  if (line.resolutionStatus === "unresolved") notes.push(toCheck?.has(line.name) ? <span className={styles.lineToCheck}>ingrediente non riconosciuto</span> : "ingrediente non riconosciuto");
  if (line.review) notes.push("da rivedere");
  return (
    <span className={styles.lineBody} data-muted={muted || undefined}>
      <span className={styles.qty}>
        {control}
        {main}
      </span>
      <span className={styles.name}>
        {line.name}
        {line.preparationNote ? <span className={styles.note}>, {line.preparationNote}</span> : null}
        {notes.length > 0 ? (
          <span className={styles.lineExtra}>
            {notes.map((n, i) => (
              <Fragment key={i}>
                {i > 0 ? <span aria-hidden="true">·</span> : null}
                {n}
              </Fragment>
            ))}
          </span>
        ) : null}
      </span>
    </span>
  );
}

export function IngredientList({
  lines,
  factor,
  choices,
  onChange,
  toCheck,
}: {
  lines: IngredientLine[];
  factor: D;
  choices: IngredientChoices;
  onChange: (next: IngredientChoices) => void;
  /** Names the allergy notice asks to check: the same lines stand out here. */
  toCheck?: ReadonlySet<string>;
}) {
  const baseId = useId();
  const sections: Array<{ title: string | null; lines: IngredientLine[] }> = [];
  for (const l of lines) {
    const last = sections[sections.length - 1];
    if (last && last.title === l.section) last.lines.push(l);
    else sections.push({ title: l.section, lines: [l] });
  }
  const setRound = (id: string) => (value: string) => {
    const rounding = { ...choices.rounding };
    if (value) rounding[id] = value;
    else delete rounding[id];
    onChange({ ...choices, rounding });
  };

  return (
    <div className={styles.ingredients}>
      {sections.map((sec, si) => {
        const rendered = new Set<string>();
        return (
          <div key={`${sec.title ?? ""}-${si}`}>
            {sec.title ? <h3 className={styles.sectionTitle}>{sec.title}</h3> : null}
            <ul className={styles.lines}>
              {sec.lines.map((l) => {
                if (l.alternativeGroup) {
                  if (rendered.has(l.alternativeGroup)) return null;
                  rendered.add(l.alternativeGroup);
                  const group = lines.filter((x) => x.alternativeGroup === l.alternativeGroup);
                  const selected = choices.alternatives[l.alternativeGroup] ?? group[0]!.id;
                  return (
                    <li key={l.id} className={styles.line}>
                      <fieldset className={styles.altGroup}>
                        <legend className={styles.altLegend}>Scegli una delle alternative</legend>
                        {group.map((g) => (
                          <label key={g.id} className={styles.lineLabel}>
                            <LineBody
                              line={g}
                              toCheck={toCheck}
                              factor={factor}
                              choices={choices}
                              onRound={setRound(g.id)}
                              muted={selected !== g.id}
                              control={
                                <input
                                  type="radio"
                                  name={`${baseId}-${l.alternativeGroup}`}
                                  checked={selected === g.id}
                                  onChange={() => onChange({ ...choices, alternatives: { ...choices.alternatives, [l.alternativeGroup!]: g.id } })}
                                />
                              }
                            />
                          </label>
                        ))}
                      </fieldset>
                    </li>
                  );
                }
                if (l.optional) {
                  const on = choices.optionals.includes(l.id);
                  return (
                    <li key={l.id} className={styles.line}>
                      <label className={styles.lineLabel}>
                        <LineBody
                          line={l}
                          toCheck={toCheck}
                          factor={factor}
                          choices={choices}
                          onRound={setRound(l.id)}
                          muted={!on}
                          tag="facoltativo"
                          control={
                            <input
                              type="checkbox"
                              checked={on}
                              onChange={() =>
                                onChange({ ...choices, optionals: on ? choices.optionals.filter((x) => x !== l.id) : [...choices.optionals, l.id] })
                              }
                            />
                          }
                        />
                      </label>
                    </li>
                  );
                }
                return (
                  <li key={l.id} className={styles.line}>
                    <LineBody toCheck={toCheck} line={l} factor={factor} choices={choices} onRound={setRound(l.id)} />
                  </li>
                );
              })}
            </ul>
          </div>
        );
      })}
    </div>
  );
}
