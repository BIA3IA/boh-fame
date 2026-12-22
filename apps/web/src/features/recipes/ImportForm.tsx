import { type AiKeyStatus, ANY_SITE_SOURCE_KEY, type ImportBatch, ImportLimits } from "@boh/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ClipboardEvent, type KeyboardEvent, useId, useRef, useState } from "react";
import { Button } from "../../components/ui/Button.tsx";
import { ErrorState } from "../../components/ui/Status.tsx";
import { api, ApiError, newIdempotencyKey } from "../../lib/api.ts";
import { aiKeyQuery, ensureGuestSession, queryKeys, sourcesQuery } from "../../lib/queries.ts";
import f from "../forms.module.css";
import { AiKeyLink, aiKeyWorks, needsAiKey } from "../settings/aiKey.tsx";
import { DuplicateNotice, duplicateOf } from "./DuplicateNotice.tsx";
import styles from "./import.module.css";
import { linesToPaste, pastedLines } from "./importReport.ts";

/** «Il link della ricetta» (docs/algoritmi/import.md §4.1): one field for one link or many. */

const MAX = ImportLimits.urlsPerBatch;
/** The field grows with its lines up to here, then it scrolls. */
const MAX_ROWS = 12;

/**
 * Puts `text` where the caret is. Through the browser's own command when it has it, so that Ctrl+Z
 * still works; else by hand, with the caret after what was put in.
 */
function insertAtCaret(field: HTMLTextAreaElement, text: string, onText: (t: string) => void) {
  if (document.execCommand?.("insertText", false, text)) return;
  const { selectionStart: from, selectionEnd: to, value } = field;
  onText(value.slice(0, from) + text + value.slice(to));
  requestAnimationFrame(() => field.setSelectionRange(from + text.length, from + text.length));
}

export function ImportForm({ text, onText, onStarted }: { text: string; onText: (t: string) => void; onStarted: (b: ImportBatch) => void }) {
  const qc = useQueryClient();
  const ids = { input: useId(), help: useId(), problem: useId() };
  const field = useRef<HTMLTextAreaElement>(null);
  const intentKey = useRef(newIdempotencyKey());
  const [askedEmpty, setAskedEmpty] = useState(false);
  const lines = pastedLines(text);
  const tooMany = lines.length > MAX;
  const start = useMutation({
    mutationFn: async () => {
      await ensureGuestSession();
      return api<ImportBatch>("/recipe-imports", { method: "POST", body: { urls: lines }, idempotencyKey: intentKey.current });
    },
    onSuccess: (b) => {
      intentKey.current = newIdempotencyKey();
      onText("");
      onStarted(b);
    },
    onError: (e) => {
      // The key was refused or taken away meanwhile: the line about TikTok says how it is now.
      if (e instanceof ApiError && needsAiKey(e.code)) void qc.invalidateQueries({ queryKey: queryKeys.aiKey });
    },
  });
  const submit = () => {
    if (start.isPending || tooMany) return;
    if (lines.length) start.mutate();
    else {
      setAskedEmpty(true);
      field.current?.focus();
    }
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
    // With one link Enter sends it, as in any single-line field; with more it goes to a new line.
    if (e.ctrlKey || e.metaKey || (!e.shiftKey && lines.length <= 1 && !text.includes("\n"))) {
      e.preventDefault();
      submit();
    }
  };

  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const pasted = e.clipboardData.getData("text");
    if (!/https?:\/\//i.test(pasted)) return;
    const { selectionStart, selectionEnd, value } = e.currentTarget;
    // Links one after the other, each on its own line, without having to press Enter in between.
    const before = /\S[^\n]*$/.test(value.slice(0, selectionStart)) ? "\n" : "";
    const after = /^[^\n]*\S/.test(value.slice(selectionEnd)) ? "\n" : "";
    const clean = before + linesToPaste(pasted).join("\n") + after;
    if (clean === pasted) return;
    e.preventDefault();
    insertAtCaret(e.currentTarget, clean, onText);
  };

  const problem = tooMany ? `${lines.length} righe: al massimo ${MAX} per volta. Togline ${lines.length - MAX}.` : askedEmpty && !lines.length ? "Incolla prima il link." : null;
  const duplicate = duplicateOf(start.error);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      noValidate
    >
      <h2 className={styles.heroTitle}>
        <label htmlFor={ids.input}>Il link della ricetta</label>
      </h2>
      <div className={styles.linkRow}>
        <textarea
          ref={field}
          id={ids.input}
          className={`${f.input} ${styles.links}`}
          rows={Math.min(MAX_ROWS, text.split("\n").length)}
          wrap="off"
          inputMode="url"
          enterKeyHint={lines.length > 1 ? "enter" : "go"}
          value={text}
          autoComplete="off"
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          placeholder="https://…"
          aria-describedby={problem ? `${ids.problem} ${ids.help}` : ids.help}
          aria-invalid={!!problem}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
          // A long link leaves the field scrolled to its end: once left, each line reads from its start.
          onBlur={(e) => {
            e.currentTarget.scrollLeft = 0;
          }}
          onChange={(e) => {
            setAskedEmpty(false);
            onText(e.target.value);
          }}
        />
        <Button type="submit" variant="accent" size="large" disabled={start.isPending || tooMany}>
          {start.isPending ? "Avvio…" : lines.length > 1 ? `Importa tutte (${lines.length})` : "Importa"}
        </Button>
      </div>
      <div id={ids.problem} aria-live="polite">
        {problem ? <p className={f.error}>{problem}</p> : null}
      </div>
      <p id={ids.help} className={f.hint}>
        Ne hai tanti? Incollali tutti insieme, uno per riga: fino a {MAX}.
      </p>
      {duplicate ? (
        <DuplicateNotice duplicate={duplicate}>Qualcuno l'ha importata prima di te: è nel catalogo per tutti.</DuplicateNotice>
      ) : start.error ? (
        <p className={f.error} role="alert">
          {start.error.message}
        </p>
      ) : null}
    </form>
  );
}

/** What each source reads, and what TikTok still needs (docs/algoritmi/chiavi-ai.md §4). */
function tiktokLine(key: AiKeyStatus | undefined): { text: string; action: string | null } {
  if (!key) return { text: "Il video, con la tua chiave AI", action: null };
  if (!key.available) return { text: "Per ora non si può importare", action: null };
  if (aiKeyWorks(key)) return { text: "Il video, con la tua chiave AI", action: null };
  if (!key.key) return { text: "Il video. Serve la tua chiave AI", action: "Aggiungi la chiave" };
  return key.key.state === "refused"
    ? { text: "Il video. La tua chiave AI è stata rifiutata", action: "Sostituisci la chiave" }
    : { text: "Il video. La tua chiave AI va scritta di nuovo", action: "Riscrivi la chiave" };
}

/** Where links come from, at the bottom of the same block: what can be pasted above. */
export function ImportSources() {
  const sources = useQuery(sourcesQuery);
  const supported = (sources.data?.recipeSources ?? []).filter((src) => src.status === "enabled" && src.permissions.fetchAllowed);
  const aiKey = useQuery({ ...aiKeyQuery, enabled: supported.some((src) => src.key === "tiktok") });
  if (sources.isError) return <ErrorState error={sources.error} onRetry={() => void sources.refetch()} />;
  if (!sources.data) return null;
  const tiktok = tiktokLine(aiKey.data);
  return (
    <section className={styles.sources} aria-label="Da dove si importa">
      {supported.length ? (
        <ul>
          {supported.map((src) => (
            <li key={src.key}>
              <h3 className={styles.sourceName}>{src.name}</h3>
              <p className={f.hint}>{src.key === "tiktok" ? tiktok.text : src.key === ANY_SITE_SOURCE_KEY ? "La pagina della ricetta, se il sito la fa leggere" : "La pagina della ricetta"}</p>
            </li>
          ))}
        </ul>
      ) : (
        <p className={f.hint}>Al momento nessun sito è importabile: la ricetta puoi scriverla tu.</p>
      )}
      {tiktok.action && supported.some((src) => src.key === "tiktok") ? <AiKeyLink>{tiktok.action}</AiKeyLink> : null}
    </section>
  );
}
