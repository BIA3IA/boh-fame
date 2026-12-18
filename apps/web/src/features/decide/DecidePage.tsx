import { Dices } from "lucide-react";
import { Icon } from "../../components/ui/Icon.tsx";
import type { RecipeSearchRequest, RecipeSearchResponse, SearchResult } from "@boh/contracts";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { Button, ButtonLink } from "../../components/ui/Button.tsx";
import { Chip, ConnectionBanner } from "../../components/ui/Controls.tsx";
import { PageHeader } from "../../components/ui/Page.tsx";
import { Empty, ErrorState } from "../../components/ui/Status.tsx";
import { api, ApiError } from "../../lib/api.ts";
import { type SearchContext, useSearchContext } from "../../lib/context.ts";
import { sessionSeed } from "../../lib/operation.ts";
import { queryKeys } from "../../lib/queries.ts";
import { useAccess } from "../account/account.ts";
import { euro } from "../pricing/format.ts";
import { ContextEditor, ContextSummary } from "./ContextEditor.tsx";
import { ProposalCard } from "./ProposalCard.tsx";
import { useResolvedPlaces } from "./resolved.ts";
import { HISTORY_SIZE, useDecideState } from "./session.ts";
import styles from "./decide.module.css";

/** Presets of the same search (spec §13.1): combinable, not private, so they may live in the URL. */
export const DECIDE_PRESETS = {
  "svuota-frigo": { label: "Svuota frigo", hint: "massimo 2 ingredienti da comprare" },
  "zero-sbatti": { label: "Zero sbatti", hint: "facile, entro 30 minuti" },
  budget: { label: "Ho un budget", hint: "prima le più economiche" },
  veloce: { label: "Veloce", hint: "prima le più rapide" },
} as const;
export type DecidePreset = keyof typeof DECIDE_PRESETS;

export function readPresets(params: URLSearchParams): Set<DecidePreset> {
  const all = params.getAll("preset").flatMap((v) => v.split(","));
  return new Set(all.filter((p): p is DecidePreset => p in DECIDE_PRESETS));
}

export function buildRequest(
  ctx: SearchContext,
  presets: Set<DecidePreset>,
  places: { pantryId: string | null; salesContextId: string | null },
  extra: { exclude: string[]; seed: string | null },
): RecipeSearchRequest {
  const zero = presets.has("zero-sbatti");
  const time = zero ? Math.min(ctx.maxMinutes ?? 30, 30) : ctx.maxMinutes;
  return {
    mode: presets.has("budget") ? "budget" : presets.has("veloce") ? "quick" : "pantry",
    people: ctx.people,
    filters: {
      categories: [],
      difficulty: zero ? ["very_easy", "easy"] : [],
      occasionTags: [],
      attributes: [],
      maxTotalMinutes: time,
      maxExtraIngredients: ctx.maxExtras ?? (presets.has("svuota-frigo") ? 2 : null),
    },
    pantryId: places.pantryId,
    salesContextId: places.salesContextId,
    budget: ctx.budget ? { amountCents: ctx.budget.cents, mode: ctx.budget.mode, basis: "missing_purchase", strict: true } : null,
    allowIndicativeResults: true,
    avoidRecent: ctx.avoidRecent,
    shuffle: extra.seed ? { seed: extra.seed } : null,
    exclude: extra.exclude,
    limit: 3,
  };
}

/** Explicit ways out of an empty result (spec §13.3): never relaxed silently. */
function Relaxations({ ctx, presets, update, setPresets }: {
  ctx: SearchContext;
  presets: Set<DecidePreset>;
  update: (p: Partial<SearchContext>) => void;
  setPresets: (p: Set<DecidePreset>) => void;
}) {
  const without = (p: DecidePreset) => {
    const next = new Set(presets);
    next.delete(p);
    setPresets(next);
  };
  const extras = ctx.maxExtras ?? (presets.has("svuota-frigo") ? 2 : null);
  const options: Array<{ label: string; run: () => void }> = [];
  if (ctx.maxMinutes) options.push({ label: `Togli il limite di ${ctx.maxMinutes} minuti`, run: () => update({ maxMinutes: null }) });
  if (presets.has("zero-sbatti")) options.push({ label: "Togli «Zero sbatti»", run: () => without("zero-sbatti") });
  if (extras !== null && extras < 10)
    options.push({
      label: `Accetta fino a ${Math.min(extras + 2, 10)} ingredienti da comprare`,
      run: () => update({ maxExtras: Math.min(extras + 2, 10) }),
    });
  if (ctx.budget) {
    const more = Math.ceil((ctx.budget.cents * 1.5) / 100) * 100;
    options.push({ label: `Alza il budget a ${euro(more)}`, run: () => update({ budget: { ...ctx.budget!, cents: more } }) });
    options.push({ label: "Togli il budget", run: () => update({ budget: null }) });
  }
  return (
    <Empty title="Nessuna ricetta rispetta tutti i vincoli">
      <p>Non allarghiamo i filtri da soli. Se vuoi, scegli tu cosa cambiare:</p>
      {options.length > 0 ? (
        <div className={styles.relax}>
          {options.map((o) => (
            <Button key={o.label} variant="secondary" onClick={o.run}>
              {o.label}
            </Button>
          ))}
        </div>
      ) : (
        <p>
          <Link to="/ricette">Sfoglia tutto il catalogo</Link> oppure aggiungi una ricetta tua.
        </p>
      )}
    </Empty>
  );
}

export function DecidePage() {
  const [params, setParams] = useSearchParams();
  const presets = readPresets(params);
  const [ctx, update] = useSearchContext();
  const places = useResolvedPlaces();
  const access = useAccess();
  const [state, setState] = useDecideState();
  const [editing, setEditing] = useState(presets.has("budget") && !ctx.budget);
  const editorRef = useRef<HTMLDivElement>(null);
  const resultsRef = useRef<HTMLHeadingElement>(null);

  const setPresets = (next: Set<DecidePreset>) => {
    const p = new URLSearchParams(params);
    p.delete("preset");
    if (next.size) p.set("preset", [...next].join(","));
    setParams(p, { replace: true });
  };
  const togglePreset = (key: DecidePreset) => {
    const next = new Set(presets);
    if (next.has(key)) next.delete(key);
    else {
      next.add(key);
      if (key === "budget") next.delete("veloce");
      if (key === "veloce") next.delete("budget");
      if (key === "budget" && !ctx.budget) setEditing(true);
    }
    setPresets(next);
  };

  const seed = state.surprise ? `${sessionSeed()}:${state.draw}` : null;
  const request = buildRequest(ctx, presets, places, { exclude: state.history, seed });
  const key = JSON.stringify(request);
  const search = useQuery({
    queryKey: [...queryKeys.search, key],
    queryFn: ({ signal }) => api<RecipeSearchResponse>("/recipe-search", { method: "POST", body: request, signal }),
    enabled: places.ready,
    staleTime: 5 * 60_000,
    placeholderData: keepPreviousData,
    retry: (count, err) => !(err instanceof ApiError && err.status < 500) && count < 2,
  });

  useEffect(() => {
    if (editing) editorRef.current?.querySelector<HTMLElement>("input, button, select")?.focus();
  }, [editing]);

  const shown: SearchResult[] = search.data?.results ?? [];
  const remember = (ids: string[], patch: Partial<typeof state> = {}) =>
    setState((s) => ({ ...s, ...patch, history: [...s.history.filter((h) => !ids.includes(h)), ...ids].slice(-HISTORY_SIZE) }));
  const moreIdeas = () => {
    remember(shown.map((r) => r.recipe.id));
    resultsRef.current?.focus();
  };
  const surprise = () => {
    remember(shown.map((r) => r.recipe.id), { surprise: true, draw: state.draw + 1 });
    resultsRef.current?.focus();
  };
  const restart = () => setState(() => ({ history: [], surprise: false, draw: 0 }));

  const data = search.data;

  return (
    <div className={styles.page}>
      <PageHeader title="Boh, scegli tu" lead="Tre idee che rispettano i tuoi vincoli. Se non ti convincono, rimescoliamo." />
      <ConnectionBanner />

      <section className={styles.contextBar} aria-label="Il tuo contesto">
        <ContextSummary />
        <Button variant="secondary" aria-expanded={editing} aria-controls="decide-editor" onClick={() => setEditing((v) => !v)}>
          {editing ? "Chiudi" : "Cambia filtri"}
        </Button>
      </section>
      <div id="decide-editor" ref={editorRef} hidden={!editing} className={styles.editorWrap}>
        {editing ? <ContextEditor /> : null}
      </div>

      <div className={styles.presetRow} role="group" aria-label="Preset combinabili">
        {(Object.keys(DECIDE_PRESETS) as DecidePreset[]).map((k) => (
          <Chip key={k} pressed={presets.has(k)} onClick={() => togglePreset(k)}>
            {DECIDE_PRESETS[k].label}
            <span className={styles.chipHint}>{DECIDE_PRESETS[k].hint}</span>
          </Chip>
        ))}
      </div>

      {data?.budgetUnavailable ? (
        <p className={styles.notice} role="status">
          Hai un budget ma nessun negozio: ti proponiamo ricette, ma non possiamo controllare il costo.{" "}
          <button type="button" className={styles.linkButton} onClick={() => setEditing(true)}>
            Scegli un negozio
          </button>
        </p>
      ) : null}
      {presets.has("budget") && !ctx.budget ? (
        <p className={styles.notice} role="status">
          Indica quanto vuoi spendere in «Cambia filtri»: intanto ordiniamo dalla più economica.
        </p>
      ) : null}

      <h2 ref={resultsRef} tabIndex={-1} className={styles.resultsTitle}>
        {state.surprise ? "Sorpresa!" : "Le proposte"}
        {data ? <span className={styles.count}> · {data.strictCount === 1 ? "1 compatibile" : `${data.strictCount} compatibili`}</span> : null}
      </h2>

      <div aria-live="polite" aria-busy={search.isFetching}>
        {search.isPending ? (
          <ul className={styles.cards} aria-hidden="true">
            {[0, 1, 2].map((i) => (
              <li key={i} className={styles.skeleton} />
            ))}
          </ul>
        ) : search.isError && !data ? (
          <ErrorState error={search.error} onRetry={() => void search.refetch()} />
        ) : data ? (
          <>
            {search.isError ? <ErrorState error={search.error} onRetry={() => void search.refetch()} /> : null}
            {shown.length > 0 ? (
              <ul className={styles.cards} data-stale={search.isPlaceholderData || undefined}>
                {shown.map((r, i) => (
                  <ProposalCard key={r.recipe.id} result={r} index={i} />
                ))}
              </ul>
            ) : data.strictCount > 0 && (data.poolExhausted || state.history.length > 0) ? (
              <Empty title="Hai visto tutte le proposte compatibili">
                <p>Non ripetiamo le stesse idee finché ce ne sono altre. Puoi ricominciare dall'inizio o cambiare i filtri.</p>
                <Button onClick={restart}>Ricomincia</Button>
              </Empty>
            ) : data.indicative.length === 0 ? (
              <Relaxations ctx={ctx} presets={presets} update={update} setPresets={setPresets} />
            ) : (
              <Empty title="Nessuna ricetta rispetta di sicuro tutti i vincoli">
                <p>Qui sotto ce ne sono alcune che potrebbero andare: controlla cosa non sappiamo.</p>
              </Empty>
            )}

            {shown.length > 0 ? (
              <div className={styles.actions}>
                <Button size="large" onClick={moreIdeas} disabled={search.isFetching}>
                  Altre idee
                </Button>
                <Button size="large" variant="secondary" onClick={surprise} disabled={search.isFetching}>
                  <Icon as={Dices} /> Sorprendimi
                </Button>
                {state.history.length > 0 ? (
                  <Button variant="secondary" onClick={restart}>
                    Ricomincia
                  </Button>
                ) : null}
              </div>
            ) : null}
            {data.poolExhausted && shown.length > 0 ? (
              <p className={styles.hint} role="status">
                Queste sono le ultime compatibili: dopo si ricomincia.
              </p>
            ) : null}

            {data.indicative.length > 0 ? (
              <section className={styles.indicative} aria-labelledby="indicative-title">
                <h2 id="indicative-title" className={styles.subTitle}>
                  Forse vanno bene
                </h2>
                <p className={styles.hint}>
                  Rispettano i filtri, ma non possiamo dimostrare che stiano nel limite di ingredienti o nel budget. Per ciascuna ti diciamo cosa
                  manca.
                </p>
                <ul className={styles.cards}>
                  {data.indicative.map((r) => (
                    <ProposalCard key={r.recipe.id} result={r} indicative />
                  ))}
                </ul>
              </section>
            ) : null}
          </>
        ) : null}
      </div>

      <p className={styles.footer}>
        Preferisci sfogliare? <Link to="/ricette">Tutto il catalogo</Link>
        {places.ready && !places.pantryId && access === "account" ? (
          <>
            {" · "}
            <Link to="/dispense">Imposta la dispensa</Link>
          </>
        ) : null}
      </p>
      {places.ready && !places.salesContextId ? (
        <p className={styles.hint}>
          Senza negozio non mostriamo i costi. <ButtonLink to="/negozi" variant="secondary">Scegli un negozio</ButtonLink>
        </p>
      ) : null}
    </div>
  );
}
