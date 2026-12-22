import type { AiKeyInfo, AiKeyPut, AiKeyStatus } from "@boh/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, type RefObject, useEffect, useId, useRef, useState } from "react";
import { useLocation } from "react-router";
import { Button, ButtonAnchor, ButtonLink } from "../../components/ui/Button.tsx";
import { ErrorState } from "../../components/ui/Status.tsx";
import { api, ApiError } from "../../lib/api.ts";
import { aiKeyQuery, queryKeys } from "../../lib/queries.ts";
import { GATES } from "../account/AccountGate.tsx";
import { useAccess } from "../account/account.ts";
import f from "../forms.module.css";
import { AI_KEY_HASH, type AiKeyFrom, aiKeyWorks } from "./aiKey.tsx";
import styles from "./AiKeySection.module.css";

const CONSOLE_URL = "https://platform.claude.com/settings/keys";
const longDate = (iso: string) => new Date(iso).toLocaleDateString("it-IT", { dateStyle: "long" });

/**
 * «Chiave AI» (docs/algoritmi/chiavi-ai.md): the account's own key, without which TikTok videos
 * are not imported. It is typed once and never shown again: only its last 4 characters are.
 */
export function AiKeySection() {
  const access = useAccess();
  const ref = useRef<HTMLElement>(null);
  const { hash } = useLocation();
  // The account panel and the allergies above appear once they are read: too late for the
  // router's own scroll to the hash, so it is done again when this section knows who you are.
  useEffect(() => {
    if (hash === `#${AI_KEY_HASH}` && access !== "loading") ref.current?.scrollIntoView?.({ block: "start" });
  }, [hash, access]);
  return (
    <section ref={ref} id={AI_KEY_HASH} aria-labelledby="chiave-ai-title" className={styles.section}>
      <h2 id="chiave-ai-title" className={f.sectionTitle}>
        Chiave AI
      </h2>
      {access === "loading" ? null : access === "account" ? <AiKeyPanel /> : <p className={f.hint}>{GATES.aiKey.text}</p>}
    </section>
  );
}

function AiKeyPanel() {
  const qc = useQueryClient();
  // Always read again: an import may have just found out that the key is refused.
  const status = useQuery({ ...aiKeyQuery, refetchOnMount: "always" });
  const from = (useLocation().state as AiKeyFrom | null)?.aiKeyFrom;
  const [replacing, setReplacing] = useState(false);
  const [done, setDone] = useState<"saved" | "removed" | null>(null);
  const outcome = useRef<HTMLParagraphElement>(null);
  // The button that had the focus is gone with the form: the answer takes it.
  useEffect(() => {
    if (done) outcome.current?.focus();
  }, [done]);

  const settled = (s: AiKeyStatus, what: "saved" | "removed") => {
    qc.setQueryData(queryKeys.aiKey, s);
    // An open TikTok draft says whether a video can be added: it depends on the key.
    void qc.invalidateQueries({ queryKey: ["drafts"] });
    setReplacing(false);
    setDone(what);
  };
  const remove = useMutation({
    mutationFn: () => api<AiKeyStatus>("/me/ai-key", { method: "DELETE" }),
    onSuccess: (s) => settled(s, "removed"),
  });

  if (status.isPending) return null;
  if (status.isError) return <ErrorState error={status.error} onRetry={() => void status.refetch()} />;
  const { available, key } = status.data;
  const editing = available && (!key || key.state === "unreadable" || replacing);
  return (
    <>
      <p>
        Serve per importare le ricette dai video TikTok, e per leggere le pagine di altri siti dove da soli troviamo solo titolo e foto. In questi
        casi il testo lo legge un&apos;AI, con la tua chiave. Quello che consumi lo paghi tu, sul tuo conto Anthropic.
      </p>
      {!available ? <p className={f.hint}>Per ora le chiavi non si possono usare, quindi da TikTok non si importa. Dagli altri siti sì, ma senza l&apos;AI.</p> : null}
      {key ? <KeyState info={key} focusRef={outcome} /> : null}
      {done === "removed" && !key ? (
        <p ref={outcome} tabIndex={-1} role="status">
          Chiave tolta: non la usiamo più. Se non ti serve altrove, eliminala anche dalla console di Anthropic.
        </p>
      ) : null}
      {editing ? (
        <KeyForm
          replacing={replacing}
          onSaved={(s) => settled(s, "saved")}
          onCancel={() => setReplacing(false)}
        />
      ) : null}
      {remove.isError ? <ErrorState error={remove.error} /> : null}
      {key && !replacing ? (
        <div className="fill-rows">
          {from && aiKeyWorks(status.data) ? <ButtonLink to={from}>Torna all&apos;importazione</ButtonLink> : null}
          {available && key.state !== "unreadable" ? (
            <Button
              variant="secondary"
              onClick={() => {
                setDone(null);
                setReplacing(true);
              }}
            >
              Sostituisci
            </Button>
          ) : null}
          <Button
            variant="danger"
            disabled={remove.isPending}
            onClick={() => {
              if (!window.confirm("Togliere la chiave? Per importare da TikTok dovrai scriverla di nuovo.")) return;
              setDone(null);
              remove.mutate();
            }}
          >
            {remove.isPending ? "La tolgo…" : "Togli"}
          </Button>
        </div>
      ) : null}
    </>
  );
}

function KeyState({ info, focusRef }: { info: AiKeyInfo; focusRef: RefObject<HTMLParagraphElement | null> }) {
  return (
    <div>
      <p ref={focusRef} tabIndex={-1} role="status" className={styles.saved}>
        Chiave salvata, finisce con …{info.last4}
      </p>
      {info.state === "ok" ? (
        <p className={f.hint}>Salvata il {longDate(info.savedAt)}.</p>
      ) : (
        <p className={f.error}>
          {info.state === "refused"
            ? "Anthropic l'ha rifiutata l'ultima volta che è servita: sostituiscila con una nuova."
            : "Non riusciamo più a leggerla: scrivila di nuovo qui sotto."}
        </p>
      )}
    </div>
  );
}

function KeyForm({ replacing, onSaved, onCancel }: { replacing: boolean; onSaved: (s: AiKeyStatus) => void; onCancel: () => void }) {
  const [value, setValue] = useState("");
  const field = useRef<HTMLInputElement>(null);
  const ids = { input: useId(), help: useId(), error: useId() };
  const typed = value.trim();
  const save = useMutation({
    mutationFn: (key: string) => api<AiKeyStatus>("/me/ai-key", { method: "PUT", body: { provider: "anthropic", key } satisfies AiKeyPut }),
    // The key was this mutation's variable: nothing keeps it once the form is gone.
    gcTime: 0,
    onSuccess: (s) => {
      setValue("");
      onSaved(s);
    },
    onError: () => field.current?.focus(),
  });
  useEffect(() => {
    if (replacing) field.current?.focus();
  }, [replacing]);
  const error = save.error ? ((save.error instanceof ApiError ? save.error.fieldErrors.key?.[0] : undefined) ?? save.error.message) : null;
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (typed && !save.isPending) save.mutate(typed);
  };
  return (
    <form className={styles.form} noValidate autoComplete="off" onSubmit={onSubmit}>
      <p id={ids.help} className={f.hint}>
        La crei nella console di Anthropic e la incolli qui. Prima di salvarla controlliamo che funzioni; poi non la mostriamo più a nessuno, nemmeno a te.
      </p>
      <div className="fill-rows">
        <ButtonAnchor variant="secondary" href={CONSOLE_URL} target="_blank" rel="noopener noreferrer">
          Apri la console di Anthropic
        </ButtonAnchor>
      </div>
      <label htmlFor={ids.input} className={f.label}>
        {replacing ? "La chiave nuova" : "La tua chiave"}
      </label>
      <input
        ref={field}
        id={ids.input}
        type="password"
        className={f.input}
        value={value}
        placeholder="sk-ant-…"
        autoComplete="off"
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        aria-describedby={error ? `${ids.help} ${ids.error}` : ids.help}
        aria-invalid={error !== null}
        onChange={(e) => {
          setValue(e.target.value);
          if (save.isError) save.reset();
        }}
      />
      {error ? (
        <p id={ids.error} className={f.error} role="alert">
          {error}
        </p>
      ) : null}
      <div className="fill-rows">
        <Button type="submit" disabled={save.isPending || !typed} aria-label={save.isPending ? undefined : "Salva la chiave"}>
          {save.isPending ? "La provo…" : "Salva"}
        </Button>
        {replacing ? (
          <Button variant="secondary" disabled={save.isPending} onClick={onCancel}>
            Annulla
          </Button>
        ) : null}
      </div>
    </form>
  );
}
