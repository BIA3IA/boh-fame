import type { DraftTranscript, RecipeDraft, TranscriptDecisionRequest, TranscriptField } from "@boh/contracts";
import { AudioLines, Check, ChevronDown, Video } from "lucide-react";
import { type MutableRefObject, useId, useRef, useState } from "react";
import { Button } from "../../components/ui/Button.tsx";
import { AiKeyLink } from "../settings/aiKey.tsx";
import { Disclosure } from "../../components/ui/Disclosure.tsx";
import { Icon } from "../../components/ui/Icon.tsx";
import { api, ApiError } from "../../lib/api.ts";
import { uploadFile } from "../../lib/upload.ts";
import f from "../forms.module.css";
import styles from "./import.module.css";
import type { RecipeFormControl } from "./RecipeFormPage.tsx";

/**
 * «La ricetta è detta nel video?» on a TikTok draft (docs/algoritmi/import.md §7.2):
 * add the video saved from the phone, we hear it, and after «È questo video?» the
 * words fill the fields the caption left empty. Shows nothing when the server has
 * the feature off (videoUpload and transcript are null).
 */

const FIELD_LABELS: Record<TranscriptField, string> = {
  yield: "persone",
  times: "tempo totale",
  ingredients: "ingredienti",
  steps: "passaggi",
  description: "consigli",
};

const mb = (bytes: number) => Math.round(bytes / (1024 * 1024));
const minutes = (seconds: number) => Math.round(seconds / 60);

/** Best effort: the browser reads the length from the file before uploading. The server checks again. */
function videoSeconds(file: File): Promise<number | null> {
  return new Promise((resolve) => {
    if (typeof document === "undefined" || typeof URL.createObjectURL !== "function") return resolve(null);
    let url: string;
    try {
      url = URL.createObjectURL(file);
    } catch {
      return resolve(null);
    }
    const el = document.createElement("video");
    const done = (v: number | null) => {
      clearTimeout(timer);
      URL.revokeObjectURL(url);
      resolve(v);
    };
    const timer = setTimeout(() => done(null), 3_000);
    el.preload = "metadata";
    el.onloadedmetadata = () => done(Number.isFinite(el.duration) ? el.duration : null);
    el.onerror = () => done(null);
    el.src = url;
  });
}

interface Props {
  d: RecipeDraft;
  /** The review form, read as it is now when the words are merged. */
  control: MutableRefObject<RecipeFormControl | null>;
  /** The draft's version as the page knows it («Salva la bozza» moves it on). */
  version: MutableRefObject<number>;
  onDraft: (next: RecipeDraft) => void;
}

export function VideoVoice({ d, control, version, onDraft }: Props) {
  const t = d.transcript;
  const upload = d.videoUpload;
  if (!t && !upload) return null;
  return (
    <section className={styles.voice} aria-labelledby="voice-title">
      {!t || t.status === "failed" || t.status === "rejected" ? (
        <Upload d={d} t={t} onDraft={onDraft} />
      ) : t.status === "queued" || t.status === "running" ? (
        <Listening t={t} />
      ) : t.status === "ready" ? (
        <IsThisTheVideo d={d} t={t} control={control} version={version} onDraft={onDraft} />
      ) : (
        <Applied t={t} control={control} />
      )}
    </section>
  );
}

function Upload({ d, t, onDraft }: { d: RecipeDraft; t: DraftTranscript | null; onDraft: Props["onDraft"] }) {
  const upload = d.videoUpload;
  const input = useRef<HTMLInputElement>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const hintId = useId();

  const pick = async (file: File | undefined) => {
    if (!file || !upload) return;
    setError(null);
    if (file.size > upload.maxBytes) {
      setError(`Il video è più grande di ${mb(upload.maxBytes)} MB: salvalo in una qualità più bassa, o accorcialo, e riprova.`);
      return;
    }
    const seconds = await videoSeconds(file);
    if (seconds !== null && seconds > upload.maxSeconds + 0.5) {
      setError(`Il video dura più di ${minutes(upload.maxSeconds)} minuti: non lo ascoltiamo. La bozza resta con la sola didascalia.`);
      return;
    }
    setProgress(0);
    try {
      onDraft(await uploadFile<RecipeDraft>(`/recipe-drafts/${d.id}/video`, file, setProgress));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Il caricamento non è andato a buon fine. Riprova tra poco.");
    } finally {
      setProgress(null);
      if (input.current) input.current.value = "";
    }
  };

  const busy = progress !== null;
  return (
    <>
      <div className={styles.voiceHead}>
        <Icon as={Video} />
        <h2 id="voice-title" className={styles.voiceTitle}>
          La ricetta è detta nel video?
        </h2>
      </div>
      {t?.status === "failed" && t.message ? (
        <p className={f.error} role="alert">
          {t.message}
        </p>
      ) : null}
      {t?.status === "rejected" ? <p className={f.hint}>Non abbiamo usato le parole di quel video. Se vuoi, aggiungi quello giusto.</p> : null}
      <p id={hintId} className={styles.voiceText}>
        Salvalo dal telefono e aggiungilo qui: lo ascoltiamo e riempiamo solo i campi vuoti.
      </p>
      {upload ? (
        <details className={styles.howRead}>
          <summary>
            Che fine fa il video?
            <Icon as={ChevronDown} size={18} className="disclosure-chevron" />
          </summary>
          <p>
            Al massimo {minutes(upload.maxSeconds)} minuti e {mb(upload.maxBytes)} MB. Il video si cancella appena ne abbiamo tolto l'audio, l'audio
            appena l'abbiamo ascoltato; le parole restano solo in questa bozza.
          </p>
        </details>
      ) : null}
      {busy ? (
        <div role="status" className={styles.voiceProgress}>
          <p className={f.hint}>{progress < 1 ? `Carico il video… ${Math.round(progress * 100)}%` : "Tolgo l'audio dal video…"}</p>
          <div className={styles.progress}>
            <span className={styles.progressBar} style={{ transform: `scaleX(${progress})` }} />
          </div>
        </div>
      ) : upload?.allowed ? (
        <div className={styles.voiceActions}>
          <Button variant="secondary" onClick={() => input.current?.click()} aria-describedby={hintId}>
            Aggiungi il video
          </Button>
          <input
            ref={input}
            type="file"
            accept="video/mp4,video/quicktime,video/webm,.mp4,.mov,.webm"
            className="visually-hidden"
            tabIndex={-1}
            aria-hidden="true"
            onChange={(e) => void pick(e.target.files?.[0])}
          />
        </div>
      ) : upload?.reason ? (
        <>
          <p className={f.hint}>{upload.reason}</p>
          {upload.needsKey ? (
            <div className={styles.voiceActions}>
              <AiKeyLink />
            </div>
          ) : null}
        </>
      ) : null}
      {error ? (
        <p className={f.error} role="alert">
          {error}
        </p>
      ) : null}
    </>
  );
}

function Listening({ t }: { t: DraftTranscript }) {
  return (
    <div role="status">
      <div className={styles.voiceHead}>
        <Icon as={AudioLines} />
        <h2 id="voice-title" className={styles.voiceTitle}>
          Sto ascoltando il video…
        </h2>
      </div>
      <p className={styles.voiceText}>
        {t.videoSeconds
          ? `Per ${Math.max(1, minutes(t.videoSeconds))} ${minutes(t.videoSeconds) > 1 ? "minuti" : "minuto"} di video servono di solito un paio di minuti.`
          : "Di solito servono un paio di minuti."}{" "}
        Intanto puoi correggere la ricetta qui sotto: quello che scrivi resta.
      </p>
    </div>
  );
}

function IsThisTheVideo({ d, t, control, version, onDraft }: { d: RecipeDraft; t: DraftTranscript } & Pick<Props, "control" | "version" | "onDraft">) {
  const [pending, setPending] = useState<"confirm" | "reject" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [thumbOk, setThumbOk] = useState(true);
  const decide = async (decision: TranscriptDecisionRequest["decision"]) => {
    setPending(decision);
    setError(null);
    try {
      const body: TranscriptDecisionRequest = { expectedVersion: version.current, decision };
      if (decision === "confirm" && control.current) body.recipe = control.current.current();
      const next = await api<RecipeDraft>(`/recipe-drafts/${d.id}/transcript`, { method: "POST", body });
      version.current = next.version;
      onDraft(next);
    } catch (err) {
      setError(
        err instanceof ApiError && err.code === "VALIDATION_FAILED" && Object.keys(err.fieldErrors).some((k) => k.startsWith("recipe"))
          ? "Alcuni campi qui sotto non vanno ancora bene: correggili, poi riprova."
          : err instanceof ApiError && err.code === "VERSION_CONFLICT"
            ? "La bozza è stata modificata in un'altra scheda: ricarica la pagina, poi riprova."
            : err instanceof ApiError
              ? err.message
              : "Qualcosa è andato storto. Riprova.",
      );
    } finally {
      setPending(null);
    }
  };
  return (
    <>
      <div className={styles.voiceHead}>
        <Icon as={AudioLines} />
        <h2 id="voice-title" className={styles.voiceTitle}>
          È questo video?
        </h2>
      </div>
      <div className={styles.voiceCompare}>
        {d.video?.thumbnailUrl && thumbOk ? (
          <img className={styles.videoThumb} src={d.video.thumbnailUrl} alt="Il video del link" referrerPolicy="no-referrer" onError={() => setThumbOk(false)} />
        ) : null}
        <figure className={styles.voiceFigure}>
          <figcaption className={f.hint}>Le prime parole che abbiamo sentito</figcaption>
          <blockquote className={styles.voiceQuote}>{t.preview}</blockquote>
        </figure>
      </div>
      <p className={styles.voiceText}>
        Se è lui, le parole vanno nei campi ancora vuoti. Se è un altro non le usiamo: la ricetta porta il nome di chi ha fatto il video del link.
      </p>
      <div className={styles.voiceActions}>
        <Button variant="secondary" disabled={pending !== null} onClick={() => void decide("confirm")}>
          {pending === "confirm" ? "Uso le parole…" : "Sì, usa le parole del video"}
        </Button>
        <Button variant="secondary" disabled={pending !== null} onClick={() => void decide("reject")}>
          No, non è questo
        </Button>
      </div>
      {error ? (
        <p className={f.error} role="alert">
          {error}
        </p>
      ) : null}
    </>
  );
}

function Applied({ t, control }: { t: DraftTranscript; control: Props["control"] }) {
  const [added, setAdded] = useState<string[]>([]);
  return (
    <>
      <div className={styles.voiceHead}>
        <Icon as={Check} />
        <h2 id="voice-title" className={styles.voiceTitle}>
          Parole del video usate
        </h2>
      </div>
      <p className={styles.voiceText}>
        {t.filled.length
          ? `Dal video: ${t.filled.map((x) => FIELD_LABELS[x]).join(", ")}. Il resto viene dalla didascalia.`
          : "La didascalia aveva già tutto: non abbiamo cambiato niente."}
        {t.needsCheck ? " Controlla ogni dose e ogni tempo: l'ascolto può sbagliare un numero." : ""}
      </p>
      {t.conflicts.length ? (
        <ul className={styles.voiceList} aria-label="Dosi diverse">
          {t.conflicts.map((c) => (
            <li key={c.name}>
              <strong>{c.name}</strong>: nella didascalia «{c.caption}», nel video dice «{c.heard}».
            </li>
          ))}
        </ul>
      ) : null}
      {t.missing.length ? (
        <div>
          <p className={f.label}>Forse manca</p>
          <ul className={styles.voiceList}>
            {t.missing.map((line) => (
              <li key={line} className={styles.voiceMissing}>
                <span>{line}</span>
                <Button
                  variant="secondary"
                  disabled={added.includes(line)}
                  onClick={() => {
                    control.current?.appendIngredients([line]);
                    setAdded((a) => [...a, line]);
                  }}
                  aria-label={`Aggiungi ${line}`}
                >
                  {added.includes(line) ? "Aggiunto" : "Aggiungi"}
                </Button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {t.text ? (
        <Disclosure title="Cosa abbiamo sentito">
          <p className={styles.captionText}>{t.text}</p>
        </Disclosure>
      ) : null}
    </>
  );
}

/** «Ho controllato…», just above the save buttons, when numbers heard went into the recipe. */
export function HeardCheck({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) {
  const id = useId();
  return (
    <div className={styles.heardCheck}>
      <input id={id} type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <label htmlFor={id}>Ho controllato dosi e tempi sentiti nel video</label>
    </div>
  );
}
