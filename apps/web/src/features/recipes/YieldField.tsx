import { bareYield, parseYield } from "@boh/domain";
import { Minus, Plus } from "lucide-react";
import { type ClipboardEvent, useId, useState } from "react";
import { Icon } from "../../components/ui/Icon.tsx";
import { Segmented } from "../../components/ui/Segmented.tsx";
import f from "../forms.module.css";
import styles from "./form.module.css";
import { type Kind, MAX, type Parts, peopleText, piecesText, readYield, WEIGHT_DRAFT, type WeightUnit, weightText } from "./yieldParts.ts";

const KINDS: ReadonlyArray<{ value: Kind; label: string }> = [
  { value: "people", label: "Persone" },
  { value: "pieces", label: "Pezzi" },
  { value: "weight", label: "Peso" },
  { value: "words", label: "Altro" },
];
const UNITS: ReadonlyArray<{ value: WeightUnit; label: string }> = [
  { value: "g", label: "g" },
  { value: "kg", label: "kg" },
];
/** Where «+» starts from when nothing is written. */
const FIRST = { people: 4, pieces: 1 };
const NAMES: Record<Kind, string> = { people: "Quante persone", pieces: "Quanti pezzi", weight: "Quanto pesa", words: "Dosi a parole" };
const STEPS = { people: ["Una persona in meno", "Una persona in più"], pieces: ["Un pezzo in meno", "Un pezzo in più"] } as const;
const LONGEST = 60;

function explain(kind: Kind, parts: Parts): string {
  if (kind === "people") return "";
  const { text } = parts[kind];
  if (kind === "words" && !text.trim()) return "Per esempio una teglia, oppure 4-6 persone.";
  if (!text.trim()) return "";
  const bare = kind === "words" ? bareYield(text) : null;
  if (bare && !bare.people) return `${bare.text} cosa? Scegli Persone, Pezzi o Peso.`;
  if (kind === "pieces" && !parts.pieces.number) return "Scrivi anche quanti: senza numero le dosi non si potranno ridimensionare.";
  // «1.500» is one thousand five hundred, as Italians write it.
  if (kind === "weight" && /^\d{1,3}\.\d{3}$/.test(parts.weight.number)) {
    return `Vale ${Number(parts.weight.number.replace(".", ""))} ${parts.weight.unit}. Per i decimali usa la virgola.`;
  }
  return parseYield(text).value === null ? "Resta scritto così, ma le dosi non si potranno ridimensionare." : "";
}

/**
 * «Dosi per»: persone, pezzi, peso or something else, and what goes with the choice. The recipe
 * keeps one text all along: it changes only when something is touched, and each choice keeps what
 * was written in it while one goes back and forth.
 */
export function YieldField({ value, onChange, error }: { value: string; onChange: (v: string) => void; error?: string }) {
  const id = useId();
  const [state, setState] = useState(() => ({ ...readYield(value), value }));
  // A text that did not come from here is read again.
  if (state.value !== value) setState({ ...readYield(value), value });
  const { kind, parts } = state;

  const put = (nextKind: Kind, nextParts: Parts) => {
    const text = nextParts[nextKind].text;
    setState({ kind: nextKind, parts: nextParts, value: text });
    if (text !== value) onChange(text);
  };
  // A number written without saying of what is carried to the choice that says it, whichever is tapped.
  const choose = (next: Kind) => {
    const n = next === "words" || parts[next].text ? null : bareYield(parts.words.text)?.text;
    if (!n || !/^\d+$/.test(n)) return put(next, parts);
    if (next === "weight") return WEIGHT_DRAFT.test(n) ? setWeight(n, parts.weight.unit) : put(next, parts);
    if (Number(n) < 1 || Number(n) > MAX) return put(next, parts);
    return next === "people" ? setPeople(String(Number(n))) : setPieces(String(Number(n)), parts.pieces.name);
  };
  const setPeople = (number: string) => put("people", { ...parts, people: { number, text: peopleText(number) } });
  const setPieces = (number: string, name: string) => put("pieces", { ...parts, pieces: { number, name, text: piecesText(number, name) } });
  const setWeight = (number: string, unit: WeightUnit) => put("weight", { ...parts, weight: { number, unit, text: weightText(number, unit) } });
  const setCount = (number: string) => (kind === "pieces" ? setPieces(number, parts.pieces.name) : setPeople(number));

  const shown = kind === "words" ? parts.words.text : parts[kind].number;
  const write = (text: string) => {
    if (kind === "words") return put("words", { ...parts, words: { text } });
    if (kind === "weight") return WEIGHT_DRAFT.test(text) ? setWeight(text, parts.weight.unit) : undefined;
    // One digit too many is not written, rather than another number.
    if (/^\d*$/.test(text) && Number(text) <= MAX) setCount(Number(text) > 0 ? String(Number(text)) : "");
  };
  // «12 biscotti» pasted in the number goes where it belongs, with its choice.
  const paste = (e: ClipboardEvent<HTMLInputElement>) => {
    const text = e.clipboardData.getData("text").replace(/\s+/g, " ").trim();
    if (kind === "words" || !/\p{L}/u.test(text) || text.length > LONGEST) return;
    e.preventDefault();
    const read = readYield(text);
    put(read.kind, { ...parts, [read.kind]: read.parts[read.kind] });
  };

  const counted = kind === "people" || kind === "pieces" ? kind : null;
  const n = Number(shown);
  const step = (by: -1 | 1) => {
    if (!counted) return;
    const next = shown ? n + by : by > 0 ? FIRST[counted] : 0;
    if (next >= 1 && next <= MAX) setCount(String(next));
  };
  const hint = error ?? explain(kind, parts);

  return (
    <div className={styles.yield}>
      <span aria-hidden="true">Dosi per</span>
      <Segmented fill="words" label="Dosi per" name={`${id}-kind`} options={KINDS} value={kind} onChange={choose} />
      <div className={styles.yieldValue}>
        <div className={styles.yieldBox} data-kind={kind}>
          {counted ? (
            <button key="less" type="button" aria-label={STEPS[counted][0]} aria-disabled={n <= 1} onClick={() => step(-1)}>
              <Icon as={Minus} size={18} />
            </button>
          ) : null}
          {/* One input for all: a paste that changes the choice does not lose the focus. */}
          <input
            key="value"
            aria-label={NAMES[kind]}
            aria-invalid={!!error || undefined}
            aria-describedby={hint ? `${id}-below` : undefined}
            inputMode={kind === "words" ? "text" : kind === "weight" ? "decimal" : "numeric"}
            autoComplete="off"
            enterKeyHint="next"
            placeholder={kind === "words" ? "una teglia" : undefined}
            maxLength={kind === "words" ? LONGEST : undefined}
            value={shown}
            onChange={(e) => write(e.target.value)}
            onPaste={paste}
          />
          {counted ? (
            <button key="more" type="button" aria-label={STEPS[counted][1]} aria-disabled={n >= MAX} onClick={() => step(1)}>
              <Icon as={Plus} size={18} />
            </button>
          ) : null}
        </div>
        {kind === "pieces" ? (
          <input
            className={`${f.input} ${styles.yieldName}`}
            aria-label="Che pezzi sono"
            autoComplete="off"
            enterKeyHint="next"
            placeholder="biscotti"
            maxLength={LONGEST - 4}
            value={parts.pieces.name}
            onChange={(e) => setPieces(parts.pieces.number, e.target.value)}
          />
        ) : null}
        {kind === "weight" ? (
          <Segmented label="Unità di peso" name={`${id}-unit`} options={UNITS} value={parts.weight.unit} onChange={(unit) => setWeight(parts.weight.number, unit)} />
        ) : null}
      </div>
      {hint ? (
        <p id={`${id}-below`} className={error ? f.error : f.hint}>
          {hint}
        </p>
      ) : null}
    </div>
  );
}
