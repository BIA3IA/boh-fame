import type { CommitDraftResponse, ImportBatch, ImportItem, RecipeDraft, RecipeInput, ReviewNote } from "@boh/contracts";
import { captionLines, localizeIngredientLine, parseRecipeCaption, stepsToText } from "@boh/domain";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, Play } from "lucide-react";
import { type MutableRefObject, type ReactNode, useRef, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router";
import { Button, ButtonAnchor, ButtonLink } from "../../components/ui/Button.tsx";
import { Disclosure } from "../../components/ui/Disclosure.tsx";
import { Icon } from "../../components/ui/Icon.tsx";
import { PageHeader } from "../../components/ui/Page.tsx";
import { ErrorState, Loading } from "../../components/ui/Status.tsx";
import { api, ApiError } from "../../lib/api.ts";
import { draftQuery, importBatchQuery, queryKeys } from "../../lib/queries.ts";
import { DOT } from "../../lib/text.ts";
import { NotFoundPage } from "../misc/NotFoundPage.tsx";
import f from "../forms.module.css";
import { DISCARD_LABEL, type DiscardedState, DiscardNotice, AlreadyThere, Outcome, restorableDay, restoreDraft } from "./Discard.tsx";
import styles from "./import.module.css";
import fm from "./form.module.css";
import { authorBeside } from "./attribution.ts";
import { fromInput } from "./formState.ts";
import { goToField, RecipeForm, type RecipeFormControl } from "./RecipeFormPage.tsx";
import { HeardCheck, VideoVoice } from "./VideoVoice.tsx";
import type { TagHints } from "./TagPicker.tsx";
import { AccountOnly, GATES } from "../account/AccountGate.tsx";

type Control = MutableRefObject<RecipeFormControl | null>;

/**
 * Where the recipe comes from, in one row that opens: the original, a video's caption with its
 * two ways into the form, and the video's voice. What is inside keeps working while it is closed.
 */
function SourceRow({ d, control, open, onToggle, children }: { d: RecipeDraft; control: Control; open: boolean; onToggle: (open: boolean) => void; children: ReactNode }) {
  const author = authorBeside(d.sourceName, d.video?.authorName ?? d.author);
  const empty = !(d.recipe as RecipeInput).ingredients.length;
  return (
    <Disclosure
      look="box"
      open={open}
      onOpenChange={onToggle}
      title={
        <span role="heading" aria-level={2}>
          Da {d.sourceName}
          {author ? `${DOT}${author}` : ""}
        </span>
      }
      hint={!d.video ? "originale" : d.videoUpload?.allowed && empty ? "è detta nel video? aggiungilo" : "video e didascalia"}
    >
      <div className={styles.sourceBody}>
        {d.video ? (
          <VideoSource video={d.video} control={control} />
        ) : (
          <div className={styles.sourceHead}>
            {d.imageUrl ? <img className={styles.sourceImage} src={d.imageUrl} alt="" referrerPolicy="no-referrer" loading="lazy" /> : null}
            <div className={styles.sourceText}>
              <p>
                <ButtonAnchor variant="secondary" href={d.canonicalUrl} target="_blank" rel="noopener noreferrer">
                  Apri la ricetta originale
                </ButtonAnchor>
              </p>
              <p className={f.hint}>Importata il {new Date(d.importedAt).toLocaleDateString("it-IT", { dateStyle: "long" })}</p>
            </div>
          </div>
        )}
        {children}
      </div>
    </Disclosure>
  );
}

/**
 * A recipe read from a video's caption: the video stays on its platform, we
 * link it and show the caption so the user can compare while correcting.
 * The thumbnail is the platform's own (short-lived) link, never a copy.
 */
function VideoSource({ video, control }: { video: NonNullable<RecipeDraft["video"]>; control: Control }) {
  const [thumbOk, setThumbOk] = useState(true);
  return (
    <>
      <div className={styles.sourceHead}>
        {video.thumbnailUrl && thumbOk ? (
          <a href={video.url} target="_blank" rel="noopener noreferrer" className={styles.videoThumbLink} tabIndex={-1} aria-hidden="true">
            <img
              className={styles.videoThumb}
              src={video.thumbnailUrl}
              alt=""
              referrerPolicy="no-referrer"
              loading="lazy"
              onError={() => setThumbOk(false)}
            />
            <span className={styles.play}>
              <Icon as={Play} size={14} filled />
            </span>
          </a>
        ) : (
          <span className={styles.videoPlaceholder} aria-hidden="true">
            <Icon as={Play} size={28} />
          </span>
        )}
        <div className={styles.sourceText}>
          <p>
            <ButtonAnchor variant="secondary" href={video.url} target="_blank" rel="noopener noreferrer">
              Guarda il video originale
            </ButtonAnchor>
          </p>
          <p className={f.hint}>
            {video.extraction === "ai" ? "Ricetta estratta dall'AI dalla sola didascalia" : "Ricetta letta dalla didascalia"}
          </p>
        </div>
      </div>
      {video.caption ? (
        <CaptionBox caption={video.caption} control={control} />
      ) : (
        <p className={f.hint}>Il video non ha una didascalia: scrivi tu ingredienti e passaggi guardandolo.</p>
      )}
    </>
  );
}

/**
 * The whole caption, and two ways to bring it into the form when the
 * reading missed something (docs/decisions.md, «Didascalie TikTok»): its lines
 * are added after what the form has, never replacing it, and the person removes
 * what does not belong. When the caption has an «Ingredienti»/«Ingredients» or
 * «Procedimento»/«Steps» heading, each button takes the part the reading found for
 * it (steps keep their sections); otherwise every line goes in. Lines the form already has are skipped, so copying after a good
 * reading adds nothing twice. Into the ingredients, English and Romanian units
 * become the app's own (as the reading does), so «2 tbsp» is not read as 2 pieces.
 * Each copy happens once: a second tap would add nothing new.
 */
function CaptionBox({ caption, control }: { caption: string; control: Control }) {
  type Where = "ingredienti" | "passaggi";
  const [copied, setCopied] = useState<{ where: Where; added: number }[]>([]);
  const lines = captionLines(caption);
  const parsed = parseRecipeCaption(caption);
  const copy = (where: Where) => {
    const form = control.current;
    if (!form) return;
    // With a heading for either part, the reading split the caption: each button takes its own part.
    const split = parsed.hasIngredientHeading || parsed.hasStepHeading;
    const added =
      where === "ingredienti"
        ? form.appendIngredients(
            split && parsed.ingredientLines.length ? parsed.ingredientLines : lines.map((l) => localizeIngredientLine(l, parsed.language)),
          )
        : form.appendSteps(split && parsed.steps.length ? stepsToText(parsed.steps).split("\n") : lines);
    setCopied((c) => [...c, { where, added }]);
  };
  const done = (where: Where) => copied.some((c) => c.where === where);
  const last = copied.at(-1);
  const into = (where: Where) => (where === "ingredienti" ? "agli ingredienti" : "ai passaggi");
  return (
    <section className={styles.caption} aria-labelledby="caption-title">
      <h3 id="caption-title">Didascalia del video</h3>
      <p className={styles.captionText}>{caption}</p>
      {lines.length ? (
        <div className={`${styles.captionActions} fill-rows`}>
          <Button type="button" variant="secondary" disabled={done("ingredienti")} onClick={() => copy("ingredienti")}>
            Copia negli ingredienti
          </Button>
          <Button type="button" variant="secondary" disabled={done("passaggi")} onClick={() => copy("passaggi")}>
            Copia nei passaggi
          </Button>
        </div>
      ) : null}
      <p className={f.hint} role="status">
        {last
          ? last.added
            ? `${last.added === 1 ? "Una riga aggiunta" : `${last.added} righe aggiunte`} in fondo ${into(last.where)}: togli quelle che non servono.`
            : `Niente da aggiungere ${into(last.where)}: le righe della didascalia ci sono già.`
          : lines.length
            ? "Manca qualcosa? Copiala dove serve, poi togli le righe in più."
            : ""}
      </p>
    </section>
  );
}

/**
 * What the import guessed about the tags (apps/api/src/import/tags.ts), said next to them
 * while they still hold the guess.
 */
export function tagHintsOf(d: Pick<RecipeDraft, "resolutions" | "recipe">): TagHints {
  const hints: TagHints = {};
  const recipe = (d.recipe ?? {}) as Partial<RecipeInput>;
  const cat = d.resolutions.categories;
  const categories = { guess: recipe.categories ?? [] };
  if (cat?.status === "inferred") {
    hints.categories = {
      ...categories,
      text:
        cat.method === "category-from-title" || cat.method === "ai-page"
          ? "Dedotta dal titolo: la fonte non la dice. Controlla."
          : cat.method === "category-map:keywords"
            ? "Dedotta dalle parole chiave della fonte. Controlla."
            : "Dalla fonte. Controlla.",
    };
  } else if (cat) hints.categories = { ...categories, text: "La fonte non la dice in modo chiaro: sceglila tu." };
  if (d.resolutions.difficulty?.status === "inferred")
    hints.difficulty = {
      guess: recipe.difficulty ?? "unknown",
      text: "Stimata dai tempi di lavoro e dal numero di passaggi: la fonte non la dice. Correggila se serve.",
    };
  return hints;
}

function ReviewForm({
  d,
  version,
  control,
  next,
  after,
  afterTitle,
}: {
  d: RecipeDraft;
  version: MutableRefObject<number>;
  control: MutableRefObject<RecipeFormControl | null>;
  next: ImportItem | null;
  /** What comes after this draft, above the buttons. */
  after: ReactNode;
  afterTitle: (dealt: ReviewNote["field"][]) => ReactNode;
}) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  /**
   * «Non la voglio»: at once, without asking, since «Annulla» is on the page that opens. Changes
   * not saved go into the draft in the same request, so «Annulla» gives those back too.
   */
  const discard = async (recipe: RecipeInput) => {
    const dirty = control.current?.isDirty() ?? false;
    const send = (withChanges: boolean) =>
      api<RecipeDraft>(`/recipe-drafts/${d.id}/discard`, { method: "POST", body: { expectedVersion: version.current, ...(withChanges ? { recipe } : {}) } });
    let discarded: RecipeDraft;
    try {
      discarded = await send(dirty);
    } catch (err) {
      // Changes the draft cannot hold (a field too long): the only case where they would be lost.
      const unsavable = dirty && err instanceof ApiError && err.status === 422;
      if (!unsavable || !window.confirm("Le ultime modifiche non si possono salvare così come sono. Scartarla lo stesso, senza tenerle?")) throw err;
      discarded = await send(false);
    }
    const title = recipe.title.trim() || (d.recipe as RecipeInput).title || "Ricetta senza titolo";
    // The list as it is now: which one is next, and how many are left.
    await qc.invalidateQueries({ queryKey: queryKeys.imports });
    const items = d.batchId ? qc.getQueryData<ImportBatch>(queryKeys.importBatch(d.batchId))?.items : undefined;
    const { next } = nextDraft(items ?? [], d.id);
    control.current?.letGo();
    void navigate(next ? `/importazioni/${next.draftId}` : backTo(d), { state: { discarded: { id: d.id, title, version: discarded.version } } satisfies DiscardedState });
  };
  // Numbers heard in the video are never confirmed by themselves (docs/algoritmi/import.md §7.3).
  const [heardChecked, setHeardChecked] = useState(false);
  const needsCheck = d.transcript?.status === "applied" && d.transcript.needsCheck;
  return (
    <RecipeForm
      initial={fromInput(d.recipe as RecipeInput)}
      tagHints={tagHintsOf(d)}
      notes={d.notes}
      afterTitle={afterTitle}
      control={control}
      beforeActions={
        <>
          {after}
          {needsCheck ? <HeardCheck checked={heardChecked} onChange={setHeardChecked} /> : null}
        </>
      }
      afterSave={(saved) =>
        next?.draftId
          ? { to: `/importazioni/${next.draftId}`, state: { saved: { ...saved, title: control.current?.current().title ?? "" } } satisfies SavedState }
          : null
      }

      requireCategory
      submitLabel={d.existingRecipeId ? "Salva come nuova versione" : "Salva nel catalogo"}
      duplicateHint="Qualcuno l'ha importata prima di te: è già nel catalogo per tutti, non serve salvarla di nuovo."
      onSave={async (recipe) => {
        const r = await api<CommitDraftResponse>(`/recipe-drafts/${d.id}/commit`, {
          method: "POST",
          body: { expectedVersion: version.current, recipe, ...(needsCheck ? { heardChecked } : {}) },
        });
        void qc.invalidateQueries({ queryKey: queryKeys.imports });
        void qc.invalidateQueries({ queryKey: queryKeys.draft(d.id) });
        // The catalog and «Le ultime che hai importato» gain the saved recipe.
        void qc.invalidateQueries({ queryKey: queryKeys.recipes });
        return { id: r.recipeId, slug: r.slug };
      }}
      secondary={{
        label: "Salva per dopo",
        pendingLabel: "Salvo la bozza…",
        doneLabel: "Bozza salvata. La ritrovi nell'importazione.",
        onSave: async (recipe) => {
          const next = await api<RecipeDraft>(`/recipe-drafts/${d.id}`, { method: "PATCH", body: { expectedVersion: version.current, recipe } });
          version.current = next.version;
          // The page holds the draft as saved: a form that starts again starts from there.
          qc.setQueryData(queryKeys.draft(d.id), next);
        },
      }}
      tertiary={{ label: DISCARD_LABEL, pendingLabel: "La scarto…", onRun: discard }}
      conflictMessage="La bozza è stata modificata, salvata o scartata in un'altra scheda. Ricarica la pagina per vedere com'è adesso; il testo qui sopra resta finché non ricarichi."
      notice={{
        text: "Nel catalogo la leggono tutti",
        details: d.video
          ? "Anche chi non ha un account. Autore e link al video restano sempre visibili; il video resta sulla piattaforma. Solo tu puoi modificarla o eliminarla."
          : "Anche chi non ha un account. Autore e link all'originale restano sempre visibili; la foto resta sul sito di origine, solo linkata. Solo tu puoi modificarla o eliminarla.",
      }}
    />
  );
}

const backTo = (d: RecipeDraft) => (d.batchId ? `/importa?lotto=${d.batchId}` : "/importa");

/** The next draft of the same import still to check: further down the list, else the first above. */
function nextDraft(items: ImportItem[], draftId: string): { next: ImportItem | null; left: number } {
  const here = items.find((i) => i.draftId === draftId)?.position ?? -1;
  const others = items.filter((i) => i.status === "ready" && i.draftId && i.draftId !== draftId);
  return { next: others.find((i) => i.position > here) ?? others[0] ?? null, left: others.length };
}

function useNextDraft(batchId: string | null, draftId: string) {
  const batch = useQuery({ ...importBatchQuery(batchId ?? ""), enabled: !!batchId });
  const items = batch.data?.items ?? [];
  return { here: items.find((i) => i.draftId === draftId), ...nextDraft(items, draftId) };
}

/** After «Salva nel catalogo» with more drafts to check, the next one opens with this. */
interface SavedState {
  saved?: { id: string; slug: string; title: string };
}

/**
 * «Prossima da controllare» (docs/algoritmi/import.md §4.2): the drafts of a batch are checked
 * and saved one by one, never all together. Saving or discarding this one opens the next; this row
 * says which, and lets you skip to it (the form asks first, with changes not saved).
 */
function NextDraft({ next, left }: { next: ImportItem; left: number }) {
  return (
    <section className={styles.nextDraft} aria-labelledby="next-draft-title">
      <div>
        <h2 id="next-draft-title" className={styles.sectionTitle}>
          {left === 1 ? "Ne resta un'altra da controllare" : `Ne restano altre ${left} da controllare`}
        </h2>
        <p className={f.hint}>Salvandola o scartandola passi alla prossima{next.title ? `, «${next.title}»` : ""}.</p>
      </div>
      <ButtonLink to={`/importazioni/${next.draftId}`} variant="secondary">
        Salta, passa alla prossima
      </ButtonLink>
    </section>
  );
}

/** The fields of the form a note can point at, in their order on the sheet. */
const NOTE_PLACES = [
  ["title", "Titolo"],
  ["yield", "Dosi"],
  ["ingredients", "Ingredienti"],
  ["steps", "Procedimento"],
  ["times", "Tempi"],
  ["categories", "Che piatto è"],
] as const satisfies readonly (readonly [ReviewNote["field"], string])[];

/**
 * What to check, right under the title: each field to go to, and why. The reason is said only
 * here, once even when it is about more fields; next to the field there are a few words.
 */
function ToCheck({ notes, dealt, readByAI }: { notes: readonly ReviewNote[]; dealt: readonly ReviewNote["field"][]; readByAI: boolean }) {
  const warnings = notes.filter((n) => n.level === "warning" && !dealt.includes(n.field));
  const read = notes.filter((n) => n.level === "info");
  const said = new Set<string>();
  const once = (list: readonly ReviewNote[]) =>
    list.map((n) => n.message).filter((m) => {
      const isNew = !said.has(m);
      said.add(m);
      return isNew;
    });
  const places = NOTE_PLACES.flatMap(([field, name]) => {
    const own = warnings.filter((n) => n.field === field);
    return own.length ? [{ field, name, messages: once(own) }] : [];
  });
  // The photo has no field, and what is under «Altri dettagli» may be closed: told here.
  const loose = once(warnings.filter((n) => !NOTE_PLACES.some(([p]) => p === n.field)));
  const count = places.length + loose.length;
  if (!notes.length) return null;
  // Right above, the AI's reading asks to check amounts and times: «niente di urgente» would deny it.
  const none = readByAI ? "Nessun altro dubbio" : "Niente di urgente da controllare";
  return (
    <section className={styles.toCheck} data-pending={count > 0 || undefined} aria-labelledby="notes-title">
      <h2 id="notes-title">{count ? `Da controllare (${count})` : none}</h2>
      {places.length ? (
        <ul className={styles.places}>
          {places.map(({ field, name, messages }) => (
            <li key={field}>
              <Button variant="secondary" onClick={() => goToField(field)}>
                {name}
              </Button>
              <div>
                {messages.map((m) => (
                  <p key={m}>{m}</p>
                ))}
              </div>
            </li>
          ))}
        </ul>
      ) : null}
      {loose.map((m) => (
        <p key={m}>{m}</p>
      ))}
      {read.length ? (
        <details className={styles.howRead}>
          <summary>
            Come l'abbiamo letta
            <Icon as={ChevronDown} size={18} className="disclosure-chevron" />
          </summary>
          <ul>
            {read.map((n, i) => (
              <li key={i}>{n.message}</li>
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  );
}

/** A draft discarded, opened again from a link or with the browser's «back». */
function DiscardedDraft({ d, onRestored }: { d: RecipeDraft; onRestored: (d: RecipeDraft) => void }) {
  const qc = useQueryClient();
  const restore = useMutation({
    mutationFn: () => restoreDraft(d.id, d.version),
    onSuccess: async (restored) => {
      // The row first: it says if the page was saved meanwhile from another import.
      await qc.invalidateQueries({ queryKey: queryKeys.imports });
      onRestored(restored);
    },
  });
  const day = restorableDay(d.restorableUntil);
  return (
    <div className={fm.formPage}>
      <ButtonLink variant="secondary" to={backTo(d)} className={styles.back}>
        Torna all'importazione
      </ButtonLink>
      <PageHeader title={(d.recipe as RecipeInput).title || "Bozza"} lead={`Questa bozza l'hai scartata${day ? `. La teniamo fino al ${day}, poi si cancella` : " e sta per essere cancellata"}: se ci ripensi, rimettila tra quelle da controllare.`} />
      <Button disabled={restore.isPending} onClick={() => restore.mutate()}>
        {restore.isPending ? "La rimetto…" : "Rimettila"}
      </Button>
      {restore.isError ? (
        <p className={f.error} role="alert">
          {(restore.error as Error).message}
        </p>
      ) : null}
    </div>
  );
}

const LISTENING = new Set(["queued", "running"]);
const WAITING = new Set(["queued", "running", "ready"]);

function DraftReviewPageContent() {
  const { draftId = "" } = useParams();
  const qc = useQueryClient();
  // While the video is being heard the page asks again every few seconds.
  const draft = useQuery({
    ...draftQuery(draftId),
    enabled: /^[0-9a-f-]{36}$/i.test(draftId),
    refetchInterval: (q) => (LISTENING.has(q.state.data?.transcript?.status ?? "") ? 4_000 : false),
  });
  // The draft's version moves forward with every "save draft" and every merge; the form keeps the user's text.
  const version = useRef<number | null>(null);
  const control = useRef<RecipeFormControl | null>(null);
  // «Da TikTok · …», closed until asked for, unless the video waits for an answer.
  const [sourceOpen, setSourceOpen] = useState<boolean | null>(null);
  const { here, next, left } = useNextDraft(draft.data?.batchId ?? null, draftId);
  const { saved, discarded } = (useLocation().state as (SavedState & DiscardedState) | null) ?? {};
  const [restoredHere, setRestoredHere] = useState(false);

  if (!/^[0-9a-f-]{36}$/i.test(draftId)) return <NotFoundPage />;
  if (draft.isPending) return <Loading label="Carico la bozza…" />;
  if (draft.isError) {
    if (draft.error instanceof ApiError && (draft.error.status === 404 || draft.error.status === 401)) return <NotFoundPage />;
    return <ErrorState error={draft.error} onRetry={() => void draft.refetch()} />;
  }
  const d = draft.data;
  version.current ??= d.version;
  const versionRef = version as MutableRefObject<number>;
  const back = backTo(d);
  const recipe = d.recipe as RecipeInput;

  if (d.status === "discarded") {
    return (
      <DiscardedDraft
        d={d}
        onRestored={(restored) => {
          version.current = restored.version;
          setRestoredHere(true);
          qc.setQueryData(queryKeys.draft(d.id), restored);
        }}
      />
    );
  }
  if (d.status !== "ready") {
    return (
      <div className={fm.formPage}>
        <ButtonLink variant="secondary" to={back} className={styles.back}>
          Torna all'importazione
        </ButtonLink>
        <PageHeader title={recipe.title || "Bozza"} lead="Questa bozza è già stata salvata nel catalogo." />
        {d.committedRecipeId ? <ButtonLink to={`/ricette/${d.committedRecipeId}`}>Apri la ricetta</ButtonLink> : null}
      </div>
    );
  }

  return (
    <div className={fm.formPage}>
      <ButtonLink variant="secondary" to={back} className={styles.back}>
        Torna all'importazione
      </ButtonLink>
      {saved ? (
        <div className={styles.outcome} role="status">
          <p>«{saved.title || "La ricetta"}» è salvata nel catalogo.</p>
          <ButtonLink variant="secondary" to={`/ricette/${saved.id}/${saved.slug}`}>
            Apri la ricetta salvata
          </ButtonLink>
        </div>
      ) : null}
      {restoredHere ? (
        here?.status === "duplicate" ? (
          <AlreadyThere item={here} title={recipe.title || "Ricetta senza titolo"} />
        ) : (
          <Outcome>Rimessa tra quelle da controllare.</Outcome>
        )
      ) : discarded ? (
        <DiscardNotice discarded={discarded} batchId={d.batchId} />
      ) : null}
      <PageHeader title="Controlla e salva" lead="Correggi quello che non va, poi salvala: nel catalogo la leggono tutti." />
      {/* After «Sì, è questo» the form starts again from the merged draft. */}
      <ReviewForm
        key={d.transcript?.status === "applied" ? "heard" : "caption"}
        d={d}
        version={versionRef}
        control={control}
        next={next}
        afterTitle={(dealt) => (
          <>
            {d.existingRecipeId ? (
              <div className={styles.outcome} role="note">
                <p>Hai già questa ricetta: salvando ne crei una nuova versione, quelle di prima restano.</p>
                <ButtonLink variant="secondary" to={`/ricette/${d.existingRecipeId}`}>
                  Apri quella che hai
                </ButtonLink>
              </div>
            ) : null}
            {d.readByAI ? (
              <div className={styles.outcome} role="note">
                <p>Letta dall'AI: controlla dosi e tempi con la pagina originale.</p>
                <ButtonAnchor variant="secondary" href={d.canonicalUrl} target="_blank" rel="noopener noreferrer">
                  Apri la ricetta originale
                </ButtonAnchor>
              </div>
            ) : null}
            <ToCheck notes={d.notes} dealt={dealt} readByAI={d.readByAI} />
            <SourceRow d={d} control={control} open={sourceOpen ?? WAITING.has(d.transcript?.status ?? "")} onToggle={setSourceOpen}>
              <VideoVoice
                d={d}
                control={control}
                version={versionRef}
                onDraft={(next) => {
                  // What happened with the video is said in there.
                  setSourceOpen(true);
                  qc.setQueryData(queryKeys.draft(d.id), next);
                }}
              />
            </SourceRow>
          </>
        )}
        after={next ? <NextDraft next={next} left={left} /> : null}
      />
    </div>
  );
}

/** Needs an account (docs/decisions.md, «Cosa serve l'account»); guests see the sign-in panel. */
export function DraftReviewPage() {
  // A new draft is a new page: «Prossima da controllare» must not carry this one's version or form.
  const { draftId = "" } = useParams();
  return (
    <AccountOnly title="Controlla e salva" gate={GATES.recipes}>
      <DraftReviewPageContent key={draftId} />
    </AccountOnly>
  );
}
