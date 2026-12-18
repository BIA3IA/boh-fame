import { Dices, RefreshCw } from "lucide-react";
import { Icon } from "../../components/ui/Icon.tsx";
import type { RecipeSearchRequest, RecipeSearchResponse, SearchResult } from "@boh/contracts";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { Button, ButtonLink } from "../../components/ui/Button.tsx";
import { Chip, ConnectionBanner } from "../../components/ui/Controls.tsx";
import { PageHeader } from "../../components/ui/Page.tsx";
import { Empty, ErrorState } from "../../components/ui/Status.tsx";
import { api, ApiError } from "../../lib/api.ts";
import { type SearchContext, useSearchContext } from "../../lib/context.ts";
import { sessionSeed } from "../../lib/operation.ts";
import { queryKeys } from "../../lib/queries.ts";
import { euro } from "../pricing/format.ts";
import { MovingCarrot, MovingSoup, MovingSparkles, MovingTimer } from "../../components/ui/MovingIcons.tsx";
import { ContextFilters, FILTER_IDS, type FilterId } from "./ContextEditor.tsx";
import { ProposalCard } from "./ProposalCard.tsx";
import { useResolvedPlaces } from "./resolved.ts";
import { HISTORY_SIZE, useDecideState } from "./session.ts";
import styles from "./decide.module.css";

/**
 * Presets of the same search (spec §13.1): combinable, not private, so they may live in the URL.
 * The budget is not one of them any more: it's a filter, and with an amount the proposals come
 * cheapest first (docs/decisions.md).
 */
export const DECIDE_PRESETS = {
  "svuota-frigo": { label: "Svuota frigo", hint: "max 2 cose da comprare", icon: MovingCarrot },
  "zero-sbatti": { label: "Zero sbatti", hint: "facile, max 30 min", icon: MovingSoup },
  veloce: { label: "Veloce", hint: "prima le più rapide", icon: MovingTimer },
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
    mode: presets.has("veloce") ? "quick" : ctx.budget ? "budget" : "pantry",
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
    <Empty title="Nessuna ricetta rispetta tutti i vincoli" art="search">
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
        <ButtonLink to="/ricette" variant="secondary">
          Sfoglia tutto il catalogo
        </ButtonLink>
      )}
    </Empty>
  );
}

/** One way you want it: a card with a moving icon that you switch on and off (orange when on). */
function PresetCard({ label, hint, icon: Glyph, pressed, onClick }: { label: string; hint: string; icon: typeof MovingCarrot; pressed: boolean; onClick: () => void }) {
  return (
    <button type="button" className={styles.presetCard} aria-pressed={pressed} onClick={onClick}>
      <Glyph size={28} className={styles.presetIcon} />
      <span className={styles.presetText}>
        <span className={styles.presetTitle}>{label}</span>
        <span className={styles.presetHint}>{hint}</span>
      </span>
    </button>
  );
}

export function DecidePage() {
  const [params, setParams] = useSearchParams();
  const presets = readPresets(params);
  const [ctx, update] = useSearchContext();
  const places = useResolvedPlaces();
  const [state, setState] = useDecideState();
  // One filter open at a time; ?filtro=budget (the home's «Ho un budget») opens that one, and
  // so does an old ?preset=budget link, from when the budget was a preset.
  const [openFilter, setOpenFilter] = useState<FilterId | null>(() => {
    const asked = params.get("filtro") ?? (params.getAll("preset").some((v) => v.split(",").includes("budget")) ? "budget" : null);
    return FILTER_IDS.find((id) => id === asked) ?? null;
  });
  // ?filtro= is a way in, not a state: drop it, so a reload doesn't reopen the panel.
  useEffect(() => {
    if (!params.has("filtro")) return;
    const p = new URLSearchParams(params);
    p.delete("filtro");
    setParams(p, { replace: true });
  }, [params, setParams]);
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
    else next.add(key);
    setPresets(next);
  };

  // What was already shown belongs to these filters: change them and you start again (the
  // proposals and Sorprendimi), so no «Ricomincia» is needed next to the proposals.
  const filtersKey = JSON.stringify(buildRequest(ctx, presets, places, { exclude: [], seed: null }));
  useEffect(() => {
    if (places.ready && state.filters !== filtersKey) setState(() => ({ history: [], surprise: false, draw: 0, filters: filtersKey }));
  }, [places.ready, state.filters, filtersKey, setState]);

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

  const shown: SearchResult[] = search.data?.results ?? [];
  const remember = (ids: string[], patch: Partial<typeof state> = {}) =>
    setState((s) => ({ ...s, ...patch, history: [...s.history.filter((h) => !ids.includes(h)), ...ids].slice(-HISTORY_SIZE) }));
  // «Altre idee» leaves the surprise: the next three come in the usual order again.
  const moreIdeas = () => {
    remember(shown.map((r) => r.recipe.id), { surprise: false });
    resultsRef.current?.focus();
  };
  const surprise = () => {
    remember(shown.map((r) => r.recipe.id), { surprise: true, draw: state.draw + 1 });
    resultsRef.current?.focus();
  };
  const restart = () => setState(() => ({ history: [], surprise: false, draw: 0, filters: filtersKey }));

  const data = search.data;

  return (
    <div className={styles.page}>
      <PageHeader title="Boh, scegli tu" lead="Tre idee che rispettano i tuoi vincoli. Se non ti convincono, rimescoliamo." />
      <ConnectionBanner />

      {/* What the proposals are based on: each filter shows its value and opens its control;
          under it, the ways you want it today, which combine with the filters. */}
      <section className={styles.contextBar} aria-label="I tuoi filtri">
        <ContextFilters open={openFilter} onOpenChange={setOpenFilter} />
        {/* The ways you want it today: cards you switch on and off, combinable. */}
        <div className={styles.presets} role="group" aria-labelledby="decide-presets">
          <h2 id="decide-presets" className={styles.presetLabel}>
            Come la vuoi?
          </h2>
          <div className={styles.presetCards}>
            {(Object.keys(DECIDE_PRESETS) as DecidePreset[]).map((k) => (
              <PresetCard key={k} {...DECIDE_PRESETS[k]} pressed={presets.has(k)} onClick={() => togglePreset(k)} />
            ))}
            <PresetCard
              label="Qualcosa di nuovo"
              hint="non cucinata di recente"
              icon={MovingSparkles}
              pressed={ctx.avoidRecent}
              onClick={() => update({ avoidRecent: !ctx.avoidRecent })}
            />
          </div>
        </div>
      </section>

      {data?.budgetUnavailable ? (
        <p className={styles.notice} role="status">
          Hai un budget ma nessun negozio: ti proponiamo ricette, ma non possiamo controllare il costo.{" "}
          <Button variant="secondary" onClick={() => setOpenFilter("store")}>
            Scegli un negozio
          </Button>
        </p>
      ) : null}

      {/* The ways to change the proposals sit by their title, where the eye already is. */}
      <div className={styles.resultsHead}>
        <h2 ref={resultsRef} tabIndex={-1} className={styles.resultsTitle}>
          {state.surprise ? "Sorpresa!" : "Le proposte"}
          {data ? <span className={styles.count}> · {data.strictCount === 1 ? "1 compatibile" : `${data.strictCount} compatibili`}</span> : null}
        </h2>
        {shown.length > 0 ? (
          <div className={styles.toolbar}>
            <Button variant="secondary" onClick={moreIdeas} disabled={search.isFetching}>
              <Icon as={RefreshCw} /> Altre idee
            </Button>
            <Button variant="secondary" onClick={surprise} disabled={search.isFetching}>
              <Icon as={Dices} /> Sorprendimi
            </Button>
          </div>
        ) : null}
      </div>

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
              <Empty title="Hai visto tutte le proposte compatibili" art="dice">
                <p>Non ripetiamo le stesse idee finché ce ne sono altre. Puoi ricominciare dall'inizio o cambiare i filtri.</p>
                <Button onClick={restart}>Ricomincia</Button>
              </Empty>
            ) : data.indicative.length === 0 ? (
              <Relaxations ctx={ctx} presets={presets} update={update} setPresets={setPresets} />
            ) : (
              <p className={styles.hint} role="status">
                <strong>Nessuna ricetta rispetta di sicuro tutti i vincoli.</strong> Qui sotto ce ne sono alcune che potrebbero
                andare: controlla cosa non sappiamo.
              </p>
            )}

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
    </div>
  );
}
