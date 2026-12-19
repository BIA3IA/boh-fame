import {
  ATTRIBUTE_LABELS,
  Attribute,
  CATEGORY_LABELS,
  Category,
  DIFFICULTY_LABELS,
  OCCASION_LABELS,
  Occasion,
} from "@boh/contracts";
import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { MovingSoup, MovingSparkles, MovingTimer } from "../../components/ui/MovingIcons.tsx";
import { PresetCards } from "../../components/ui/PresetCards.tsx";
import { useSearchParams } from "react-router";
import { Button, ButtonLink } from "../../components/ui/Button.tsx";
import { PageHeader } from "../../components/ui/Page.tsx";
import { Empty, ErrorState, Loading } from "../../components/ui/Status.tsx";
import { useDebounced } from "../../lib/hooks.ts";
import { recipeListQuery } from "../../lib/queries.ts";
import { BookmarkSection } from "./Bookmarks.tsx";
import { useAccess } from "../account/account.ts";
import f from "../forms.module.css";
import {
  activeFilterCount,
  apiSearch,
  EMPTY_FILTERS,
  emptyCatalogText,
  PRESETS,
  type CatalogFilters,
  type PresetKey,
  readFilters,
  TIME_OPTIONS,
  writeFilters,
} from "./filters.ts";
import { formatMinutes } from "./format.ts";
import { useCardEstimates } from "./estimates.ts";
import { FilterSection } from "./FilterSection.tsx";
import { RecipeCard } from "./RecipeCard.tsx";
import styles from "./recipes.module.css";

const DIFFICULTIES = ["very_easy", "easy", "medium", "hard"] as const;

function toggle<T>(list: readonly T[], value: T): T[] {
  return list.includes(value) ? list.filter((v) => v !== value) : [...list, value];
}

/**
 * A filter you open and close (the owner's choice): closed it's one line with how many are
 * chosen; it starts open when something in it is chosen. Native <details>, so keyboard and
 * screen readers know it as a disclosure.
 */
function CheckGroup<T extends string>({
  legend,
  options,
  labels,
  selected,
  onChange,
}: {
  legend: string;
  options: readonly T[];
  labels: Record<T, string>;
  selected: readonly T[];
  onChange: (next: T[]) => void;
}) {
  return (
    <FilterSection legend={legend} chosen={selected.length} groupClassName={styles.filterGroup}>
      {options.map((o) => (
        <label key={o} className={f.radio}>
          <input type="checkbox" checked={selected.includes(o)} onChange={() => onChange(toggle(selected, o))} />
          {labels[o]}
        </label>
      ))}
    </FilterSection>
  );
}

const PRESET_ICONS: Record<PresetKey, typeof MovingSoup> = { "zero-sbatti": MovingSoup, veloce: MovingTimer, chef: MovingSparkles };

function EmptyCatalog({ filters }: { filters: CatalogFilters }) {
  const text = emptyCatalogText(filters);
  return (
    <Empty title={text.title} art={text.firstRecipe ? "list" : "search"}>
      <p>{text.hint}</p>
      {text.firstRecipe ? (
        <div className={f.actions}>
          <ButtonLink to="/ricette/nuova">Scrivi una ricetta</ButtonLink>
          <ButtonLink to="/importa" variant="secondary">
            Importa da un link
          </ButtonLink>
        </div>
      ) : null}
    </Empty>
  );
}

export function CatalogPage() {
  const [params, setParams] = useSearchParams();
  const access = useAccess();
  const filters = useMemo(() => readFilters(params), [params]);
  const [text, setText] = useState(filters.q);
  const q = useDebounced(text.trim(), 300);
  // The q this box last agreed with. When the URL's q changes for another reason (the
  // «Boh, tutte le ricette» link, back and forward), the box follows it.
  const syncedQ = useRef(filters.q);
  const [panelOpen, setPanelOpen] = useState(false);
  const panelId = useId();
  const searchId = useId();
  const resultsRef = useRef<HTMLHeadingElement>(null);

  // The page stays where it is (on a phone the filters sit above the results), but on a wide
  // screen the sidebar is sticky: a filter ticked far down the list brings the results back
  // to their first card instead of leaving you among the last ones.
  const update = (next: CatalogFilters) => {
    setParams(writeFilters(next), { replace: true, preventScrollReset: true });
    const results = resultsRef.current?.parentElement;
    if (results && results.getBoundingClientRect().top < 0) results.scrollIntoView({ block: "start" });
  };

  // A preset in the URL is translated once into explicit filters (spec §13.1).
  useEffect(() => {
    if (params.has("preset")) setParams(writeFilters(filters), { replace: true, preventScrollReset: true });
  }, [params, filters, setParams]);

  useEffect(() => {
    if (filters.q === syncedQ.current) return;
    syncedQ.current = filters.q;
    setText(filters.q);
  }, [filters.q]);

  // What you type goes to the URL when the debounced text changes, never otherwise: right after
  // the URL changed from outside, the debounced value is still the old text.
  const lastDebounced = useRef(q);
  useEffect(() => {
    if (q === lastDebounced.current) return;
    lastDebounced.current = q;
    if (q === filters.q) return;
    syncedQ.current = q;
    setParams(writeFilters({ ...filters, q }), { replace: true, preventScrollReset: true });
  }, [q, filters, setParams]);

  // "Le mie ricette" is an account's: a guest's ?mie=1 shows the public catalog.
  const search = apiSearch(access === "visitor" ? { ...filters, mine: false } : filters);
  const recipes = useInfiniteQuery({ ...recipeListQuery(search), placeholderData: keepPreviousData });
  const count = activeFilterCount(filters);
  const items = recipes.data?.pages.flatMap((p) => p.items) ?? [];
  const estimates = useCardEstimates(items.map((r) => r.id));

  const showResults = () => {
    setPanelOpen(false);
    resultsRef.current?.focus();
  };

  return (
    <>
      <PageHeader title="Boh, tutte le ricette" lead="Cerca per nome o filtra per categoria, difficoltà, occasione e tempo.">
        {/* Own recipes need an account: guests browse the shared catalog. */}
        {access === "account" ? (
          <div className={f.actions}>
            <ButtonLink to="/ricette/nuova" variant="secondary">
              Aggiungi una tua ricetta
            </ButtonLink>
          </div>
        ) : null}
      </PageHeader>

      {/* The same cards as «Boh, scegli tu»: each writes plain filters, so the panel shows them. */}
      <div className={styles.presetCards}>
        <PresetCards
          id="catalog-presets"
          title="Come la vuoi?"
          options={(Object.keys(PRESETS) as PresetKey[]).map((key) => {
            const on = PRESETS[key].on(filters);
            return {
              key,
              label: PRESETS[key].label,
              hint: PRESETS[key].hint,
              icon: PRESET_ICONS[key],
              pressed: on,
              onToggle: () => update(on ? PRESETS[key].off(filters) : PRESETS[key].apply(filters)),
            };
          })}
        />
      </div>

      <div className={styles.catalog}>
        <div className={styles.searchBar} role="search">
          <label htmlFor={searchId} className="visually-hidden">
            Cerca ricette
          </label>
          <input
            id={searchId}
            className={f.input}
            type="search"
            placeholder="Cerca: carbonara, ceci, torta…"
            value={text}
            maxLength={100}
            onChange={(e) => setText(e.target.value)}
          />
          <Button
            variant="secondary"
            className={styles.filterToggle}
            aria-expanded={panelOpen}
            aria-controls={panelId}
            onClick={() => setPanelOpen((o) => !o)}
          >
            Filtri{count ? ` (${count})` : ""}
          </Button>
        </div>

        <aside id={panelId} className={styles.filters} data-open={panelOpen} aria-label="Filtri">
          <CheckGroup legend="Categoria" options={Category.options} labels={CATEGORY_LABELS} selected={filters.category} onChange={(category) => update({ ...filters, category })} />
          <CheckGroup legend="Difficoltà" options={DIFFICULTIES} labels={DIFFICULTY_LABELS} selected={filters.difficulty} onChange={(difficulty) => update({ ...filters, difficulty })} />
          <FilterSection legend="Tempo totale massimo" chosen={filters.maxTotalMinutes === null ? 0 : 1} groupClassName={styles.filterGroup}>
            <label className={f.radio}>
              <input type="radio" name="tempo" checked={filters.maxTotalMinutes === null} onChange={() => update({ ...filters, maxTotalMinutes: null })} />
              Qualsiasi
            </label>
            {TIME_OPTIONS.map((m) => (
              <label key={m} className={f.radio}>
                <input type="radio" name="tempo" checked={filters.maxTotalMinutes === m} onChange={() => update({ ...filters, maxTotalMinutes: m })} />
                {formatMinutes(m)}
              </label>
            ))}
            <p className={f.hint}>Le ricette senza un tempo totale affidabile non passano questo filtro.</p>
          </FilterSection>
          <CheckGroup legend="Occasione" options={Occasion.options} labels={OCCASION_LABELS} selected={filters.occasion} onChange={(occasion) => update({ ...filters, occasion })} />
          <CheckGroup legend="Caratteristiche (tutte)" options={Attribute.options} labels={ATTRIBUTE_LABELS} selected={filters.attribute} onChange={(attribute) => update({ ...filters, attribute })} />
          {access === "account" ? (
            <label className={f.radio}>
              <input type="checkbox" checked={filters.mine} onChange={() => update({ ...filters, mine: !filters.mine })} />
              Solo le mie ricette
            </label>
          ) : null}
          <div className={styles.filterActions}>
            <Button className={styles.showResults} onClick={showResults}>
              Mostra risultati
            </Button>
            {count ? (
              <Button variant="secondary" onClick={() => update({ ...EMPTY_FILTERS, q: filters.q })}>
                Azzera filtri
              </Button>
            ) : null}
          </div>
        </aside>

        <section className={styles.results} aria-labelledby="results-title" aria-busy={recipes.isFetching}>
          {/* Own bookmarks wait here, «Da completare» (docs/algoritmi/import.md §3.3). */}
          {access === "account" && filters.mine ? <BookmarkSection /> : null}
          <h2 id="results-title" ref={resultsRef} tabIndex={-1} className="visually-hidden">
            Risultati
          </h2>
          {/* One short line for screen readers when the results change, not the whole grid. */}
          <p className="visually-hidden" role="status">
            {recipes.isPending || recipes.isPlaceholderData
              ? ""
              : recipes.isError
                ? "Non siamo riusciti a caricare le ricette"
                : `${items.length === 1 ? "1 ricetta" : `${items.length} ricette`}${recipes.hasNextPage ? ", e ce ne sono altre" : ""}`}
          </p>
          {recipes.isPending ? (
            <Loading />
          ) : recipes.isError ? (
            <ErrorState error={recipes.error} onRetry={() => void recipes.refetch()} />
          ) : items.length === 0 ? (
            <EmptyCatalog filters={filters} />
          ) : (
            <>
              <ul className={styles.grid}>
                {items.map((r) => (
                  <RecipeCard key={r.id} recipe={r} evaluation={estimates.get(r.id)} />
                ))}
              </ul>
              {recipes.hasNextPage ? (
                <div className={styles.more}>
                  <Button variant="secondary" disabled={recipes.isFetchingNextPage} onClick={() => void recipes.fetchNextPage()}>
                    {recipes.isFetchingNextPage ? "Carico…" : "Carica altre"}
                  </Button>
                </div>
              ) : null}
            </>
          )}
        </section>
      </div>
    </>
  );
}
