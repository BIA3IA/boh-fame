import { ATTRIBUTE_LABELS, CATEGORY_LABELS, CATEGORY_REQUIRED_MESSAGE, DIFFICULTY_LABELS, isPublicVisibility, OCCASION_LABELS, type RecipeDetail } from "@boh/contracts";
import { D, formatNumberIt, scaleFactor } from "@boh/domain";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarPlus, ChevronDown, CookingPot, ExternalLink, Heart, Pencil, Settings2, Tags, Trash2 } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { DietaryNotice } from "../../components/dietary/Dietary.tsx";
import { Button, ButtonLink } from "../../components/ui/Button.tsx";
import { Icon } from "../../components/ui/Icon.tsx";
import { Badge, PageHeader, Reading } from "../../components/ui/Page.tsx";
import { RecipeArt } from "../../components/ui/RecipeArt.tsx";
import { ErrorState, Loading } from "../../components/ui/Status.tsx";
import { api, ApiError } from "../../lib/api.ts";
import { ensureGuestSession, queryKeys, recipeQuery } from "../../lib/queries.ts";
import { GATES, SignInPanel } from "../account/AccountGate.tsx";
import { useAccess } from "../account/account.ts";
import { NotFoundPage } from "../misc/NotFoundPage.tsx";
import { ListActions } from "../lists/ListActions.tsx";
import { CostPanel } from "../pricing/CostPanel.tsx";
import { calendarKeys, recipeSharesQuery } from "../calendar/data.ts";
import { PutInCalendarDone, PutInCalendarPanel, type PutInCalendarResult } from "../calendar/PutInCalendar.tsx";
import { housesQuery } from "../houses/data.ts";
import f from "../forms.module.css";
import { tagsOf, withTags } from "./detailInput.ts";
import { formatMinutes, yieldLabel } from "./format.ts";
import { type IngredientChoices, IngredientList } from "./IngredientList.tsx";
import { LineReviews } from "./LineReviews.tsx";
import { type RecipeTags, TagPicker } from "./TagPicker.tsx";
import styles from "./detail.module.css";

const UNIT_WORD = { servings: ["persona", "persone"], pieces: ["pezzo", "pezzi"], weight: ["g", "g"], unknown: ["", ""] } as const;
const STEP = { servings: 1, pieces: 1, weight: 50, unknown: 1 } as const;

/** Who wrote it, under the title. `short`: without the link, which the page's «Fonte e crediti» carries. */
export function Attribution({ r, short = false }: { r: RecipeDetail; short?: boolean }) {
  if (r.attribution.sourceKey === "own") {
    // Written from a bookmark: it cites the page it started from (docs/algoritmi/import.md §3.3).
    return (
      <p className={styles.attribution}>
        {r.isOwn ? "La tua ricetta" : "Scritta da una persona che usa Boh, fame."}
        {r.attribution.url && !short ? (
          <>
            {" · "}
            {/* A link the author chose, not a source we checked: no endorsement. */}
            <a href={r.attribution.url} target="_blank" rel="noopener noreferrer nofollow ugc">
              pagina di partenza
            </a>
          </>
        ) : null}
      </p>
    );
  }
  if (r.attribution.sourceKey === "boh-fame") return <p className={styles.attribution}>Ricetta di prova di Boh, fame.</p>;
  // Imported recipes always credit the source, the author and the original link (spec §8.5).
  return (
    <p className={styles.attribution}>
      Da {r.attribution.sourceName}
      {r.attribution.author ? ` · ${r.attribution.author}` : ""}
      {r.attribution.url && !short ? (
        <>
          {" · "}
          <a href={r.attribution.url} target="_blank" rel="noopener noreferrer">
            {r.attribution.sourceKey === "tiktok" ? "video originale" : "ricetta originale"}
          </a>
        </>
      ) : null}
      {r.isOwn ? " · importata da te" : null}
    </p>
  );
}

export function Times({ r }: { r: RecipeDetail }) {
  const t = r.times;
  const rows: Array<[string, number | null]> = [
    ["Preparazione", t.prepMinutes],
    ["Cottura", t.cookMinutes],
    ["Riposo", t.restMinutes],
    ["Lavoro attivo", t.activeMinutes],
  ];
  return (
    <dl className={styles.facts}>
      <div>
        <dt>Totale</dt>
        <dd>{t.totalMinutes === null ? "da verificare" : `${formatMinutes(t.totalMinutes)}${t.totalIsDerived ? " (stimato)" : ""}`}</dd>
      </div>
      {rows
        .filter(([, v]) => v !== null && v > 0)
        .map(([label, v]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{formatMinutes(v!)}</dd>
          </div>
        ))}
      <div>
        <dt>Difficoltà</dt>
        <dd>{DIFFICULTY_LABELS[r.difficulty]}</dd>
      </div>
      <div>
        <dt>Resa originale</dt>
        <dd>{yieldLabel(r.yield)}</dd>
      </div>
    </dl>
  );
}

function Scaler({ r, target, setTarget }: { r: RecipeDetail; target: string; setTarget: (v: string) => void }) {
  const inputId = useId();
  // What is being typed: free while typing (empty included, so a phone can clear it), clamped
  // and applied on Enter or when the field is left. «−» and «+» apply at once.
  const [draft, setDraft] = useState<string | null>(null);
  if (!r.capabilities.canScale) {
    return (
      <p className={f.hint}>
        La resa di questa ricetta non è indicata in modo affidabile, quindi le dosi non si possono ridimensionare. Le quantità sono quelle
        originali.
      </p>
    );
  }
  const kind = r.yield.kind;
  const step = STEP[kind];
  const n = Number(target);
  const words = UNIT_WORD[kind];
  const label = kind === "servings" ? "Per quante persone?" : kind === "pieces" ? `Quanti ${r.yield.raw?.replace(/^\d+\s*/, "") || "pezzi"}?` : "Quanti grammi?";
  const clamp = (v: number) => Math.min(Math.max(v, step), kind === "weight" ? 20_000 : 200);
  const set = (v: number) => {
    setDraft(null);
    setTarget(String(clamp(v)));
  };
  const commit = () => {
    if (draft === null) return;
    if (draft === "") setDraft(null);
    else set(Number(draft));
  };
  const shown = draft ?? target;
  return (
    <div className={styles.scaler}>
      <label htmlFor={inputId} className={f.label}>
        {label}
      </label>
      <div className={styles.stepper}>
        <Button variant="secondary" aria-label={`Meno ${words[1]}`} onClick={() => set(n - step)} disabled={n <= step}>
          −
        </Button>
        <input
          id={inputId}
          className={`${f.input} ${styles.stepperInput}`}
          inputMode="numeric"
          value={shown}
          onChange={(e) => setDraft(e.target.value.replace(/\D/g, "").slice(0, 5))}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              commit();
            } else if (e.key === "Escape" && draft !== null) {
              setDraft(null);
            }
          }}
        />
        <Button variant="secondary" aria-label={`Più ${words[1]}`} onClick={() => set(n + step)}>
          +
        </Button>
        {kind === "servings" ? <span aria-hidden="true">{n === 1 ? words[0] : words[1]}</span> : kind === "weight" ? <span aria-hidden="true">g</span> : null}
      </div>
      {kind === "pieces" ? (
        <p className={f.hint}>La resa è in pezzi: non la convertiamo in persone.</p>
      ) : null}
    </div>
  );
}

/**
 * The favourite as a heart next to the title (the owner, 18/12/2026): a toggle button,
 * named for screen readers and pressed when the recipe is a favourite.
 */
function FavoriteHeart({ r }: { r: RecipeDetail }) {
  const qc = useQueryClient();
  const favorite = useMutation({
    mutationFn: async (on: boolean) => {
      await ensureGuestSession();
      await api(`/favorites/${r.id}`, { method: on ? "PUT" : "DELETE" });
    },
    onSuccess: (_, on) => {
      // Every cached revision of this recipe says it at once, so the heart does not flicker back.
      qc.setQueriesData<RecipeDetail>({ queryKey: ["recipes", "detail", r.id] }, (d) => (d ? { ...d, isFavorite: on } : d));
      void qc.invalidateQueries({ queryKey: queryKeys.recipes });
      void qc.invalidateQueries({ queryKey: queryKeys.me });
    },
  });
  // Shown at once; the server's answer confirms it, an error puts it back.
  const on = favorite.isPending ? favorite.variables : r.isFavorite;
  return (
    <span className={styles.heartWrap}>
      <button
        type="button"
        className={styles.heart}
        aria-pressed={on}
        aria-label="Preferita"
        title={on ? "Togli dai preferiti" : "Aggiungi ai preferiti"}
        // aria-disabled, not disabled: the button keeps focus while the click is saved.
        aria-disabled={favorite.isPending || undefined}
        onClick={() => {
          if (!favorite.isPending) favorite.mutate(!r.isFavorite);
        }}
      >
        <Icon as={Heart} size={26} filled={on} />
      </button>
      {favorite.isError ? (
        <span className={styles.heartError} role="alert">
          Non salvato, riprova
        </span>
      ) : null}
    </span>
  );
}

/** Categories, occasions and attributes as quiet badges; the owner can change them here. */
function TagsRow({ r, editable }: { r: RecipeDetail; editable: boolean }) {
  const [editing, setEditing] = useState(false);
  const panelId = useId();
  const labels = [
    ...r.categories.map((c) => CATEGORY_LABELS[c]),
    ...r.occasions.map((o) => OCCASION_LABELS[o]),
    ...r.attributes.map((a) => ATTRIBUTE_LABELS[a]),
  ];
  return (
    <div className={styles.tagsBlock}>
      <ul className={styles.tags} aria-label="Tag">
        {/* Only the owner needs to know who else reads it (docs/decisions.md, 18/12/2026). */}
        {r.isOwn ? <li>{isPublicVisibility(r.visibility) ? <Badge tone="success">Pubblica</Badge> : <Badge>Solo per te</Badge>}</li> : null}
        {labels.map((l) => (
          <li key={l}>
            <Badge>{l}</Badge>
          </li>
        ))}
        {editable ? (
          <li>
            <button type="button" className={styles.quietButton} aria-expanded={editing} aria-controls={panelId} onClick={() => setEditing((v) => !v)}>
              <Icon as={editing ? ChevronDown : labels.length ? Pencil : Tags} size={16} />
              {labels.length || r.difficulty !== "unknown" ? "Modifica i tag" : "Aggiungi i tag"}
            </button>
          </li>
        ) : null}
      </ul>
      {editable && editing ? <TagEditor id={panelId} r={r} onDone={() => setEditing(false)} /> : null}
    </div>
  );
}

/**
 * Tags belong to a revision (an old one keeps its taxonomy), so saving them makes a new
 * revision with the same content: the same thing «Modifica» does, without the long form.
 */
export function TagEditor({ id, r, onDone }: { id: string; r: RecipeDetail; onDone: () => void }) {
  const qc = useQueryClient();
  const [tags, setTags] = useState<RecipeTags>(() => tagsOf(r));
  // An import keeps its category (docs/algoritmi/import.md §6.2): asked here before sending.
  const imported = r.attribution.sourceKey !== "own";
  const [askedCategory, setAskedCategory] = useState(0);
  const missingCategory = imported && tags.categories.length === 0;
  const save = useMutation({
    mutationFn: () => api<RecipeDetail>(`/recipes/${r.id}/versions`, { method: "POST", body: { expectedVersion: r.version, recipe: withTags(r, tags) } }),
    onSuccess: (next) => {
      qc.setQueryData(recipeQuery(r.id).queryKey, next);
      void qc.invalidateQueries({ queryKey: queryKeys.recipes });
      onDone();
    },
  });
  const err = save.error instanceof ApiError ? save.error : null;
  return (
    <section id={id} className={styles.tagEditor} aria-label="Modifica i tag">
      <TagPicker
        value={tags}
        onChange={setTags}
        category={imported ? { required: true, error: missingCategory && askedCategory > 0 ? CATEGORY_REQUIRED_MESSAGE : null, attention: askedCategory } : undefined}
      />
      <div className={f.actions}>
        <Button
          onClick={() => {
            if (!missingCategory) return save.mutate();
            save.reset();
            setAskedCategory((n) => n + 1);
          }}
          disabled={save.isPending}
        >
          {save.isPending ? "Salvo…" : "Salva i tag"}
        </Button>
        <Button variant="secondary" onClick={onDone} disabled={save.isPending}>
          Annulla
        </Button>
      </div>
      <p className={f.hint}>Salvando crei una nuova versione della ricetta: quella di prima resta consultabile.</p>
      {save.isError ? (
        <p className={f.error} role="alert">
          {err?.code === "VERSION_CONFLICT" ? "La ricetta è cambiata in un'altra scheda: ricarica la pagina e riprova." : (save.error as Error).message}
        </p>
      ) : null}
    </section>
  );
}

/**
 * Everything that changes the recipe rather than using it, grouped and out of the way
 * (the owner, 18/12/2026): a disclosure next to the heart, open one at a time like the
 * menus in the top bar (Esc closes it and gives focus back).
 */
function ManageMenu({ r, isOld }: { r: RecipeDetail; isOld: boolean }) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  const qc = useQueryClient();
  const remove = useMutation({
    mutationFn: () => api(`/recipes/${r.id}`, { method: "DELETE" }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.recipes });
      void navigate("/ricette?mie=1");
    },
  });
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      buttonRef.current?.focus();
    };
    const onPointer = (e: PointerEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
    };
  }, [open]);

  return (
    <div className={styles.manage} ref={wrapRef}>
      <button
        ref={buttonRef}
        type="button"
        className={styles.manageButton}
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((v) => !v)}
      >
        <Icon as={Settings2} size={20} />
        <span className={styles.manageLabel}>Gestisci</span>
      </button>
      <div id={panelId} className={styles.managePanel} hidden={!open}>
        {!isOld ? (
          <Link to={`/ricette/${r.id}/modifica`} className={styles.manageItem}>
            <Icon as={Pencil} size={18} />
            Modifica la ricetta
          </Link>
        ) : null}
        {r.attribution.sourceKey === "own" && !isOld ? <PrivateSwitch r={r} /> : null}
        {r.isOwn && !isOld && !isPublicVisibility(r.visibility) ? <HouseShareSwitches r={r} /> : null}
        {r.attribution.sourceKey !== "own" ? (
          <p className={styles.manageNote}>
            {isPublicVisibility(r.visibility)
              ? "Importata: è pubblica, con il link all'originale."
              : "Importata: la vedi solo tu, perché la stessa pagina è già pubblica nel catalogo."}
          </p>
        ) : null}
        <button
          type="button"
          className={`${styles.manageItem} ${styles.manageDanger}`}
          disabled={remove.isPending}
          onClick={() => {
            if (window.confirm(`Eliminare "${r.title}"? Non si può annullare.`)) remove.mutate();
          }}
        >
          <Icon as={Trash2} size={18} />
          {remove.isPending ? "Elimino…" : "Elimina"}
        </button>
        {remove.isError ? (
          <p className={f.error} role="alert">
            {(remove.error as Error).message}
          </p>
        ) : null}
      </div>
    </div>
  );
}

/**
 * «Condividi con Casa Milano» (calendario §3.4), one switch per house, for one's own private
 * recipe: who is in the house can open it and put it in the house calendar, not change it.
 * A public recipe needs none, everyone already reads it.
 */
function HouseShareSwitches({ r }: { r: RecipeDetail }) {
  const houses = useQuery(housesQuery);
  const items = houses.data?.items ?? [];
  const shares = useQueries({ queries: items.map((h) => recipeSharesQuery(h.id)) });
  if (items.length === 0) return null;
  return (
    <>
      {items.map((h, i) => (
        <HouseShareSwitch key={h.id} r={r} houseId={h.id} houseName={h.name} shared={shares[i]?.data ? shares[i].data.some((s) => s.recipeId === r.id) : null} />
      ))}
    </>
  );
}

function HouseShareSwitch({ r, houseId, houseName, shared }: { r: RecipeDetail; houseId: string; houseName: string; shared: boolean | null }) {
  const qc = useQueryClient();
  const hint = useId();
  const path = `/houses/${encodeURIComponent(houseId)}/recipe-shares/${encodeURIComponent(r.id)}`;
  const set = useMutation({
    mutationFn: (on: boolean) => api(path, { method: on ? "PUT" : "DELETE" }),
    onSettled: () => qc.invalidateQueries({ queryKey: calendarKeys.shares(houseId) }),
  });
  const on = set.isPending ? set.variables : shared === true;
  return (
    <div className={styles.manageSwitch}>
      <label className={styles.switch}>
        <input
          type="checkbox"
          role="switch"
          checked={on}
          aria-disabled={set.isPending || shared === null || undefined}
          aria-describedby={hint}
          onChange={() => {
            if (!set.isPending && shared !== null) set.mutate(!on);
          }}
        />
        <span className={styles.track} aria-hidden="true" />
        <span>Condividi con {houseName}</span>
      </label>
      <p id={hint} className={styles.manageNote}>
        {on ? `Chi è in ${houseName} la apre e la mette nel calendario della casa; modificarla puoi solo tu.` : `Ora la vedi solo tu: accendila per metterla nel calendario di ${houseName}.`}
      </p>
      {set.isError ? (
        <p className={f.error} role="alert">
          {(set.error as Error).message}
        </p>
      ) : null}
    </div>
  );
}

/** «Privata» (docs/decisions.md, 18/12/2026), the same switch as in the form, saved at once. */
function PrivateSwitch({ r }: { r: RecipeDetail }) {
  const qc = useQueryClient();
  const hint = useId();
  const set = useMutation({
    mutationFn: (visibility: "public" | "private") =>
      api<RecipeDetail>(`/recipes/${r.id}/visibility`, { method: "PUT", body: { expectedVersion: r.version, visibility } }),
    onSuccess: (next) => {
      qc.setQueryData(recipeQuery(r.id).queryKey, next);
      void qc.invalidateQueries({ queryKey: queryKeys.recipes });
    },
  });
  const isPrivate = set.isPending ? set.variables === "private" : !isPublicVisibility(r.visibility);
  return (
    <div className={styles.manageSwitch}>
      <label className={styles.switch}>
        <input
          type="checkbox"
          role="switch"
          checked={isPrivate}
          // aria-disabled, not disabled: the switch keeps focus while the change is saved.
          aria-disabled={set.isPending || undefined}
          aria-describedby={hint}
          onChange={() => {
            if (!set.isPending) set.mutate(isPrivate ? "public" : "private");
          }}
        />
        <span className={styles.track} aria-hidden="true" />
        <span>Privata</span>
      </label>
      <p id={hint} className={styles.manageNote}>
        {isPrivate ? "La vedi solo tu. Spegnila per renderla pubblica." : "Pubblica: la leggono tutti. Solo tu puoi modificarla."}
      </p>
      {set.isError ? (
        <p className={f.error} role="alert">
          {set.error instanceof ApiError && set.error.code === "VERSION_CONFLICT" ? "La ricetta è cambiata in un'altra scheda: ricarica la pagina." : (set.error as Error).message}
        </p>
      ) : null}
    </div>
  );
}

/** Where the recipe comes from, its original text and its revisions: the last part of the page. */
function Credits({ r }: { r: RecipeDetail }) {
  return (
    <section aria-labelledby="credits-title" className={styles.credits}>
      <h2 id="credits-title">Fonte e crediti</h2>
      <p className={styles.creditsText}>
        {r.attribution.sourceKey === "own"
          ? r.isOwn
            ? `Scritta da te${r.attribution.url ? ", partendo da un link che avevi salvato" : ""}: la modifichi da «Gestisci», accanto al titolo.`
            : r.attribution.url
              ? "Scritta da una persona che usa Boh, fame. e resa pubblica; il link da cui è partita è qui sotto."
              : "Scritta da una persona che usa Boh, fame. e l'ha resa pubblica."
          : r.attribution.sourceKey === "boh-fame"
            ? "Ricetta di prova scritta per Boh, fame.: esiste solo in sviluppo e nei test."
            : `${r.attribution.sourceKey === "tiktok" ? "Letta dalla didascalia di un video di" : "Importata da"} ${r.attribution.sourceName}${r.attribution.author ? `, di ${r.attribution.author}` : ""}. Testo e foto restano dell'originale: qui c'è il link.`}
      </p>
      {r.attribution.url ? (
        <p className={styles.creditsLink}>
          <a href={r.attribution.url} target="_blank" rel={r.attribution.sourceKey === "own" ? "noopener noreferrer nofollow ugc" : "noopener noreferrer"}>
            {r.attribution.sourceKey === "tiktok" ? "Guarda il video originale" : r.attribution.sourceKey === "own" ? "Apri la pagina di partenza" : "Apri la ricetta originale"}
            <Icon as={ExternalLink} size={16} />
          </a>
        </p>
      ) : null}
      <details className={styles.raw}>
        <summary>
          Testo originale degli ingredienti
          <Icon as={ChevronDown} size={18} className="disclosure-chevron" />
        </summary>
        <ul>
          {r.ingredients.map((l) => (
            <li key={l.id}>{l.rawText}</li>
          ))}
        </ul>
      </details>
      {r.versions.length > 1 ? (
        <details className={styles.raw}>
          <summary>
            Versioni ({r.versions.length})
            <Icon as={ChevronDown} size={18} className="disclosure-chevron" />
          </summary>
          <ul>
            {r.versions.map((v) => (
              <li key={v.id}>
                <Link to={`/ricette/${r.id}/versioni/${v.id}`} aria-current={v.id === r.shownVersion.id ? "page" : undefined}>
                  Versione {v.revision}
                </Link>{" "}
                · {new Date(v.createdAt).toLocaleDateString("it-IT", { dateStyle: "medium" })}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  );
}

/**
 * Recipe page (spec §5.3), in the order the owner asked for on 18/12/2026: title and
 * facts, the main actions, ingredients, steps, cost, then source and credits. The heart
 * and «Gestisci» sit on the title's line; nothing is left in a row of buttons at the end.
 */
export function RecipeDetailPage() {
  const { recipeId = "", versionId } = useParams();
  const [params, setParams] = useSearchParams();
  const recipe = useQuery(recipeQuery(recipeId, versionId));
  const access = useAccess();
  const [choices, setChoices] = useState<IngredientChoices>({ alternatives: {}, optionals: [], rounding: {} });
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [calendarDone, setCalendarDone] = useState<PutInCalendarResult | null>(null);
  const calendarPanelId = useId();
  useEffect(() => {
    setCalendarOpen(false);
    setCalendarDone(null);
  }, [recipeId]);

  if (recipe.isPending) return <Loading />;
  if (recipe.isError) {
    if (recipe.error instanceof ApiError && recipe.error.status === 404) return <NotFoundPage />;
    // A guest's own recipe from before accounts: it comes back with sign-in.
    if (recipe.error instanceof ApiError && recipe.error.code === "ACCOUNT_REQUIRED") {
      return (
        <Reading>
          <PageHeader title="Una tua ricetta" />
          <SignInPanel title={GATES.recipes.title} art={GATES.recipes.art}>{GATES.recipes.text}</SignInPanel>
        </Reading>
      );
    }
    return <ErrorState error={recipe.error} onRetry={() => void recipe.refetch()} />;
  }
  const r = recipe.data;
  const original = r.yield.value ?? "1";
  const target = params.get("dosi") && /^\d{1,5}$/.test(params.get("dosi")!) ? params.get("dosi")! : original;
  const factor = r.capabilities.canScale ? (scaleFactor(r.yield, { kind: r.yield.kind, value: target }) ?? new D(1)) : new D(1);
  const scaled = !factor.eq(1);
  const setTarget = (v: string) => {
    const next = new URLSearchParams(params);
    if (v === original) next.delete("dosi");
    else next.set("dosi", v);
    setChoices((c) => ({ ...c, rounding: {} }));
    setParams(next, { replace: true, preventScrollReset: true });
  };
  const isOld = r.shownVersion.id !== r.currentVersion.id;
  const cookParams = new URLSearchParams();
  if (isOld) cookParams.set("versione", r.shownVersion.id);
  if (target !== original) cookParams.set("dosi", target);
  const cookHref = `/cucina/${r.id}${cookParams.size ? `?${cookParams}` : ""}`;
  const hasSteps = r.steps !== null && r.steps.length > 0;
  const titleActions =
    access === "account" || r.capabilities.canEdit ? (
      <>
        {/* Favorites need an account: guests get the prompt next to the shopping list instead. */}
        {/* A private recipe of someone else is one shared with a house: it doesn't go in the favorites. */}
        {access === "account" && (r.isOwn || isPublicVisibility(r.visibility)) ? <FavoriteHeart r={r} /> : null}
        {r.capabilities.canEdit ? <ManageMenu r={r} isOld={isOld} /> : null}
      </>
    ) : undefined;

  return (
    <article className={styles.page}>
      {r.imageUrl && r.capabilities.canShowImage ? null : <RecipeArt categories={r.categories} className={styles.heroArt} size="large" seed={r.id} />}
      <PageHeader title={r.title} lead={r.description ?? undefined} actions={titleActions}>
        {r.imageUrl && r.capabilities.canShowImage ? (
          // Linked from the source, never copied (spec §8.3): no referrer leaks to it.
          <img className={styles.photo} src={r.imageUrl} alt={r.imageAlt ?? ""} referrerPolicy="no-referrer" loading="lazy" />
        ) : null}
        <Attribution r={r} short />
        <TagsRow r={r} editable={r.capabilities.canEdit && !isOld} />
      </PageHeader>

      {isOld ? (
        <p className={styles.versionNotice} role="note">
          Stai guardando la versione {r.shownVersion.revision}. <Link to={`/ricette/${r.id}/${r.slug}`}>Vai alla versione attuale ({r.currentVersion.revision})</Link>
        </p>
      ) : null}

      <Times r={r} />

      <DietaryNotice check={r.dietary} />

      <section aria-label="Azioni" className={styles.mainActions}>
        <ListActions
          recipe={r}
          target={target}
          choices={choices}
          lead={
            <ButtonLink to={cookHref} variant="accent" size="large">
              <Icon as={CookingPot} size={22} />
              {hasSteps ? "Cucina passo passo" : "Cucina"}
            </ButtonLink>
          }
          extra={
            access === "account" && !isOld ? (
              <Button
                variant="secondary"
                size="large"
                aria-expanded={calendarOpen}
                aria-controls={calendarPanelId}
                onClick={() => {
                  setCalendarDone(null);
                  setCalendarOpen((v) => !v);
                }}
              >
                <Icon as={CalendarPlus} size={20} />
                Metti in calendario
              </Button>
            ) : null
          }
          extraPanel={
            access === "account" && !isOld ? (
              calendarOpen ? (
                <PutInCalendarPanel
                  id={calendarPanelId}
                  recipe={r}
                  target={target}
                  onDone={(res) => {
                    setCalendarOpen(false);
                    setCalendarDone(res);
                  }}
                  onClose={() => setCalendarOpen(false)}
                />
              ) : calendarDone ? (
                <PutInCalendarDone result={calendarDone} />
              ) : null
            ) : null
          }
        />
      </section>

      <div className={styles.layout}>
        <section aria-labelledby="ingredients-title" className={styles.ingredientsCol}>
          <h2 id="ingredients-title">Ingredienti</h2>
          <Scaler r={r} target={target} setTarget={setTarget} />
          {scaled ? (
            <p className={f.hint}>
              Dosi adattate da {yieldLabel(r.yield)} a {formatNumberIt(target, null).text}
              {r.yield.kind === "servings" ? " persone" : r.yield.kind === "weight" ? " g" : ""}.
            </p>
          ) : null}
          {isOld ? null : <LineReviews r={r} />}
          <IngredientList lines={r.ingredients} factor={factor} choices={choices} onChange={setChoices} />
        </section>

        <section aria-labelledby="steps-title" className={styles.stepsCol}>
          <h2 id="steps-title">Procedimento</h2>
          {r.steps === null ? (
            <p>
              La fonte non permette di mostrare il procedimento qui.{" "}
              {r.attribution.url ? (
                <a href={r.attribution.url} target="_blank" rel="noopener noreferrer">
                  Leggilo sulla ricetta originale
                </a>
              ) : null}
            </p>
          ) : r.steps.length === 0 ? (
            <p className={f.hint}>Nessun passaggio inserito.</p>
          ) : (
            <>
              {scaled ? <p className={f.hint}>Le quantità citate nel testo dei passaggi restano quelle originali.</p> : null}
              <ol className={styles.steps}>
                {r.steps.map((st, i) => (
                  <li key={st.id}>
                    {st.section && st.section !== r.steps![i - 1]?.section ? <h3 className={styles.sectionTitle}>{st.section}</h3> : null}
                    <p>{st.text}</p>
                  </li>
                ))}
              </ol>
            </>
          )}
        </section>

        {/* The cost: after the steps in the page (and in the reading and tab order, on every
            screen), a full row under both columns on desktop, so neither column runs on
            alone (docs/design.md, Impaginazione). */}
        <div className={styles.buyCol}>
          <CostPanel recipe={r} target={target} choices={choices} />
        </div>
      </div>

      <Credits r={r} />
    </article>
  );
}
