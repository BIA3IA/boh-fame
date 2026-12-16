import type { IngredientLine } from "@boh/contracts";
import { type D, formatNumberIt, formatQuantityIt, scaleLine } from "@boh/domain";
import { useId } from "react";
import f from "../forms.module.css";
import styles from "./detail.module.css";

export interface IngredientChoices {
  /** alternative group → chosen line id */
  alternatives: Record<string, string>;
  /** optional line ids the user added */
  optionals: string[];
  /** line id → chosen rounded value for indivisible quantities */
  rounding: Record<string, string>;
}

function QuantityText({ line, factor, choices, onRound }: { line: IngredientLine; factor: D; choices: IngredientChoices; onRound: (value: string) => void }) {
  const q = scaleLine(line, factor);
  switch (q.kind) {
    case "to_taste":
      return <span className={styles.qty}>q.b.</span>;
    case "unspecified":
      return <span className={styles.qtyMuted}>quantità non indicata</span>;
    case "fixed":
      return (
        <span className={styles.qty}>
          {formatQuantityIt(q.min, q.max, q.unit, q.unitText)} <span className={styles.qtyNote}>(fissa)</span>
        </span>
      );
    case "manual":
      return (
        <span className={styles.qty}>
          {formatQuantityIt(q.min, q.max, q.unit, q.unitText)}{" "}
          <span className={styles.qtyNote}>da confermare: in proporzione sarebbero {formatQuantityIt(q.theoreticalMin, q.theoreticalMax, q.unit, q.unitText)}</span>
        </span>
      );
    case "scaled": {
      if (!q.rounding) return <span className={styles.qty}>{formatQuantityIt(q.min, q.max, q.unit, q.unitText)}</span>;
      const chosen = choices.rounding[line.id];
      const theoretical = formatNumberIt(q.rounding.theoretical, q.unit).text;
      return (
        <span className={styles.qty}>
          {chosen ? formatQuantityIt(chosen, chosen, q.unit, q.unitText) : `${theoretical}${q.unitText ? ` ${q.unitText}` : ""}`}
          <span className={styles.rounding} role="group" aria-label={`Arrotonda ${line.name}: in proporzione sarebbero ${theoretical}`}>
            {q.rounding.options.map((o) => (
              <button key={o} type="button" className={styles.roundBtn} aria-pressed={chosen === o} onClick={() => onRound(chosen === o ? "" : o)}>
                usa {formatNumberIt(o, q.unit).text}
              </button>
            ))}
          </span>
        </span>
      );
    }
  }
}

function LineBody({ line, factor, choices, onRound, muted }: { line: IngredientLine; factor: D; choices: IngredientChoices; onRound: (v: string) => void; muted?: boolean }) {
  return (
    <span className={muted ? styles.lineMuted : styles.lineBody}>
      <QuantityText line={line} factor={factor} choices={choices} onRound={onRound} />
      <span className={styles.name}>
        {line.name}
        {line.preparationNote ? <span className={styles.note}>, {line.preparationNote}</span> : null}
        {line.resolutionStatus === "unresolved" ? <span className={styles.note}> · ingrediente non riconosciuto</span> : null}
      </span>
    </span>
  );
}

export function IngredientList({
  lines,
  factor,
  choices,
  onChange,
}: {
  lines: IngredientLine[];
  factor: D;
  choices: IngredientChoices;
  onChange: (next: IngredientChoices) => void;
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
                          <label key={g.id} className={f.radio}>
                            <input
                              type="radio"
                              name={`${baseId}-${l.alternativeGroup}`}
                              checked={selected === g.id}
                              onChange={() => onChange({ ...choices, alternatives: { ...choices.alternatives, [l.alternativeGroup!]: g.id } })}
                            />
                            <LineBody line={g} factor={factor} choices={choices} onRound={setRound(g.id)} muted={selected !== g.id} />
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
                      <label className={f.radio}>
                        <input
                          type="checkbox"
                          checked={on}
                          onChange={() =>
                            onChange({ ...choices, optionals: on ? choices.optionals.filter((x) => x !== l.id) : [...choices.optionals, l.id] })
                          }
                        />
                        <LineBody line={l} factor={factor} choices={choices} onRound={setRound(l.id)} muted={!on} />
                        <span className={styles.note}>facoltativo</span>
                      </label>
                    </li>
                  );
                }
                return (
                  <li key={l.id} className={styles.line}>
                    <LineBody line={l} factor={factor} choices={choices} onRound={setRound(l.id)} />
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
