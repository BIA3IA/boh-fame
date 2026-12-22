import { parseYield } from "@boh/domain";
import { Minus, Plus } from "lucide-react";
import { useId, useRef, useState } from "react";
import { Icon } from "../../components/ui/Icon.tsx";
import f from "../forms.module.css";
import styles from "./form.module.css";

/** How many people a written yield is for, or null when it says something else («12 biscotti», «4-6 persone»). */
export function peopleOf(text: string): number | null {
  const y = parseYield(text);
  return y.kind === "servings" && y.value !== null && Number(y.value) > 0 ? Number(y.value) : null;
}

const people = (n: number) => `${n} ${n === 1 ? "persona" : "persone"}`;
/** Where «+» starts from when nothing is written. */
const FIRST = 4;
const MAX = 999;

function explain(text: string): string {
  const y = parseYield(text);
  if (y.kind === "unknown" && !text.trim()) return "Per esempio 12 biscotti, oppure 1 kg.";
  if (y.kind === "pieces") return "Le dosi si adattano ai pezzi, non alle persone.";
  if (y.kind === "weight" || y.value !== null) return "";
  return "Resta scritto così, ma le dosi non si potranno ridimensionare.";
}

/**
 * «per − 4 + persone», in the ingredients' heading; «Pezzi o peso» turns it into words. It is one
 * field all along, and what is written in it is never lost: letters typed next to the number make
 * it words by themselves, and going back and forth keeps both.
 */
export function YieldField({ value, onChange, error }: { value: string; onChange: (v: string) => void; error?: string }) {
  const below = useId();
  const input = useRef<HTMLInputElement>(null);
  const n = peopleOf(value);
  const [words, setWords] = useState(n === null && value.trim() !== "");
  const kept = useRef({ words: "", people: "" });
  const hint = error ?? (words ? explain(value) : "");

  const write = (text: string) => {
    if (words) return onChange(text);
    if (/^\d*$/.test(text)) {
      const typed = Number(text);
      // One digit too many is not written, rather than another number.
      if (typed > MAX) return;
      return onChange(typed > 0 ? people(typed) : "");
    }
    // «4 persone» pasted is still a number of people; «4 » is the start of something else.
    if (peopleOf(text) === null || !/\p{L}/u.test(text)) setWords(true);
    onChange(text);
  };
  const step = (by: -1 | 1) => {
    const next = n === null ? (by > 0 ? FIRST : null) : n + by;
    if (next !== null && next >= 1 && next <= MAX) onChange(people(next));
  };
  const swap = () => {
    kept.current[words ? "words" : "people"] = value;
    if (!words) onChange(kept.current.words || value);
    else if (n === null) onChange(kept.current.people);
    setWords(!words);
    if (!words) input.current?.focus();
  };

  return (
    <div className={styles.yield}>
      <span aria-hidden="true">per</span>
      <div className={styles.yieldBox} data-words={words || undefined}>
        {words ? null : (
          <button key="less" type="button" aria-label="Una persona in meno" aria-disabled={n === null || n <= 1} onClick={() => step(-1)}>
            <Icon as={Minus} size={18} />
          </button>
        )}
        <input
          key="value"
          ref={input}
          aria-label={words ? "Dosi per" : "Dosi per quante persone"}
          aria-invalid={!!error || undefined}
          aria-describedby={hint ? below : undefined}
          inputMode={words ? "text" : "numeric"}
          autoComplete="off"
          enterKeyHint="next"
          placeholder={words ? "12 biscotti, 1 kg…" : "–"}
          maxLength={60}
          value={words ? value : (n ?? "")}
          onChange={(e) => write(e.target.value)}
        />
        {words ? null : (
          <button key="more" type="button" aria-label="Una persona in più" aria-disabled={n !== null && n >= MAX} onClick={() => step(1)}>
            <Icon as={Plus} size={18} />
          </button>
        )}
      </div>
      {words ? null : <span aria-hidden="true">{n === 1 ? "persona" : "persone"}</span>}
      <button type="button" className={`${styles.textButton} ${styles.quiet}`} onClick={swap}>
        {words ? "A persone" : "Pezzi o peso"}
      </button>
      {hint ? (
        <p id={below} className={error ? f.error : f.hint}>
          {hint}
        </p>
      ) : null}
    </div>
  );
}
