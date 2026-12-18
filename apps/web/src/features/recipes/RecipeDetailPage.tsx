import { ATTRIBUTE_LABELS, CATEGORY_LABELS, DIFFICULTY_LABELS, isPublicVisibility, OCCASION_LABELS, type RecipeDetail } from "@boh/contracts";
import { D, formatNumberIt, scaleFactor } from "@boh/domain";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { DietaryNotice } from "../../components/dietary/Dietary.tsx";
import { Button, ButtonLink } from "../../components/ui/Button.tsx";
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
import f from "../forms.module.css";
import { formatMinutes, yieldLabel } from "./format.ts";
import { type IngredientChoices, IngredientList } from "./IngredientList.tsx";
import styles from "./detail.module.css";

const UNIT_WORD = { servings: ["persona", "persone"], pieces: ["pezzo", "pezzi"], weight: ["g", "g"], unknown: ["", ""] } as const;
const STEP = { servings: 1, pieces: 1, weight: 50, unknown: 1 } as const;

export function Attribution({ r }: { r: RecipeDetail }) {
  if (r.isOwn && r.attribution.sourceKey === "own") return <p className={styles.attribution}>La tua ricetta</p>;
  if (r.attribution.sourceKey === "own") return <p className={styles.attribution}>Scritta da una persona che usa Boh, fame.</p>;
  if (r.attribution.sourceKey === "boh-fame") return <p className={styles.attribution}>Ricetta di prova di Boh, fame.</p>;
  // Imported recipes always credit the source, the author and the original link (spec §8.5).
  return (
    <p className={styles.attribution}>
      Da {r.attribution.sourceName}
      {r.attribution.author ? ` · ${r.attribution.author}` : ""}
      {r.attribution.url ? (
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
  const set = (v: number) => setTarget(String(Math.min(Math.max(v, step), kind === "weight" ? 20_000 : 200)));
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
          value={target}
          onChange={(e) => {
            const v = e.target.value.replace(/\D/g, "").slice(0, 5);
            if (v) set(Number(v));
          }}
        />
        <Button variant="secondary" aria-label={`Più ${words[1]}`} onClick={() => set(n + step)}>
          +
        </Button>
        {kind === "servings" ? <span aria-hidden="true">{n === 1 ? words[0] : words[1]}</span> : null}
      </div>
      {kind === "pieces" ? (
        <p className={f.hint}>La resa è in pezzi: non la convertiamo in persone.</p>
      ) : null}
    </div>
  );
}

export function RecipeDetailPage() {
  const { recipeId = "", versionId } = useParams();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const recipe = useQuery(recipeQuery(recipeId, versionId));
  const access = useAccess();
  const [choices, setChoices] = useState<IngredientChoices>({ alternatives: {}, optionals: [], rounding: {} });

  const favorite = useMutation({
    mutationFn: async (on: boolean) => {
      await ensureGuestSession();
      await api(`/favorites/${recipeId}`, { method: on ? "PUT" : "DELETE" });
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.recipes });
      void qc.invalidateQueries({ queryKey: queryKeys.me });
    },
  });
  const remove = useMutation({
    mutationFn: () => api(`/recipes/${recipeId}`, { method: "DELETE" }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.recipes });
      void navigate("/ricette?mie=1");
    },
  });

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
    setParams(next, { replace: true });
  };
  const isOld = r.shownVersion.id !== r.currentVersion.id;
  const cookParams = new URLSearchParams();
  if (isOld) cookParams.set("versione", r.shownVersion.id);
  if (target !== original) cookParams.set("dosi", target);
  const cookHref = `/cucina/${r.id}${cookParams.size ? `?${cookParams}` : ""}`;

  return (
    <article>
      {r.imageUrl && r.capabilities.canShowImage ? null : <RecipeArt categories={r.categories} className={styles.heroArt} size="large" seed={r.id} />}
      <PageHeader title={r.title} lead={r.description ?? undefined}>
        {r.imageUrl && r.capabilities.canShowImage ? (
          // Linked from the source, never copied (spec §8.3): no referrer leaks to it.
          <img className={styles.photo} src={r.imageUrl} alt={r.imageAlt ?? ""} referrerPolicy="no-referrer" loading="lazy" />
        ) : null}
        <Attribution r={r} />
        <div className={styles.tags}>
          {/* Only the owner needs to know who else reads it (docs/decisions.md, 18/12/2026). */}
          {r.isOwn ? (
            isPublicVisibility(r.visibility) ? (
              <Badge tone="success">Pubblica</Badge>
            ) : (
              <Badge>Solo per te</Badge>
            )
          ) : null}
          {r.categories.map((c) => (
            <Badge key={c}>{CATEGORY_LABELS[c]}</Badge>
          ))}
          {r.occasions.map((o) => (
            <Badge key={o}>{OCCASION_LABELS[o]}</Badge>
          ))}
          {r.attributes.map((a) => (
            <Badge key={a}>{ATTRIBUTE_LABELS[a]}</Badge>
          ))}
        </div>
      </PageHeader>

      {isOld ? (
        <p className={styles.versionNotice} role="note">
          Stai guardando la versione {r.shownVersion.revision}. <Link to={`/ricette/${r.id}/${r.slug}`}>Vai alla versione attuale ({r.currentVersion.revision})</Link>
        </p>
      ) : null}

      <Times r={r} />

      <DietaryNotice check={r.dietary} />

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
          <IngredientList lines={r.ingredients} factor={factor} choices={choices} onChange={setChoices} />
          <details className={styles.raw}>
            <summary>Testo originale degli ingredienti</summary>
            <ul>
              {r.ingredients.map((l) => (
                <li key={l.id}>{l.rawText}</li>
              ))}
            </ul>
          </details>
        </section>

        <section aria-labelledby="steps-title" className={styles.stepsCol}>
          <div className={styles.stepsHead}>
            <h2 id="steps-title">Procedimento</h2>
            {r.steps && r.steps.length > 0 ? (
              <ButtonLink to={cookHref} variant="secondary">
                <span aria-hidden="true">▶</span> Cucina passo passo
              </ButtonLink>
            ) : null}
          </div>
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

        {/* Cost and shopping list: after the steps in the page (and in the reading and tab
            order, on every screen), a full row under both columns on desktop, so neither
            column runs on alone (docs/design.md, Impaginazione). */}
        <div className={styles.buyCol}>
          <CostPanel recipe={r} target={target} choices={choices} />
          <ListActions recipe={r} target={target} choices={choices} />
        </div>
      </div>

      <section aria-label="Azioni" className={styles.actions}>
        <ButtonLink to={cookHref} variant="accent" size="large">
          Cucina
        </ButtonLink>
        {/* Favorites need an account: guests get the prompt next to the shopping list instead. */}
        {access === "account" ? (
          <Button variant="secondary" size="large" disabled={favorite.isPending} onClick={() => favorite.mutate(!r.isFavorite)}>
            <span aria-hidden="true" className={styles.heart}>
              {r.isFavorite ? "♥" : "♡"}
            </span>
            {r.isFavorite ? "Togli dai preferiti" : "Aggiungi ai preferiti"}
          </Button>
        ) : null}
        {r.capabilities.canEdit && !isOld ? (
          <ButtonLink to={`/ricette/${r.id}/modifica`} variant="secondary">
            Modifica
          </ButtonLink>
        ) : null}
        {r.capabilities.canEdit ? (
          <Button
            variant="danger"
            disabled={remove.isPending}
            onClick={() => {
              if (window.confirm(`Eliminare "${r.title}"? Non si può annullare.`)) remove.mutate();
            }}
          >
            Elimina
          </Button>
        ) : null}
        {favorite.isError ? <p className={f.error} role="alert">{(favorite.error as Error).message}</p> : null}
        {remove.isError ? <p className={f.error} role="alert">{(remove.error as Error).message}</p> : null}
      </section>

      {r.versions.length > 1 ? (
        <details className={styles.raw}>
          <summary>Versioni ({r.versions.length})</summary>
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
    </article>
  );
}
