import { useQuery } from "@tanstack/react-query";
import { useId } from "react";
import { useSearchParams } from "react-router";
import { ButtonLink } from "../../components/ui/Button.tsx";
import { PageHeader } from "../../components/ui/Page.tsx";
import { Empty, ErrorState, Loading } from "../../components/ui/Status.tsx";
import { favoritesQuery } from "../../lib/queries.ts";
import { RecipeCard } from "./RecipeCard.tsx";
import f from "../forms.module.css";
import styles from "./recipes.module.css";

import { AccountOnly, GATES } from "../account/AccountGate.tsx";

/** Lower case without accents, so «perche» finds «Perché». */
const fold = (s: string) => s.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();

function FavoritesPageContent() {
  const favorites = useQuery(favoritesQuery);
  // The search stays in the address (?q=), so it is still there when you come back from a recipe.
  const [params, setParams] = useSearchParams();
  const text = params.get("q") ?? "";
  const setText = (q: string) => setParams(q ? { q } : {}, { replace: true, preventScrollReset: true });
  const searchId = useId();
  const words = fold(text).split(/\s+/).filter(Boolean);
  const items = favorites.data?.items ?? [];
  const shown = items.filter((r) => words.every((w) => fold(r.title).includes(w)));
  return (
    <>
      <PageHeader title="Boh, preferiti" lead="Le ricette che vuoi ritrovare, su ogni dispositivo in cui accedi." />
      {favorites.isPending ? (
        <Loading />
      ) : favorites.isError ? (
        <ErrorState error={favorites.error} onRetry={() => void favorites.refetch()} />
      ) : favorites.data.items.length === 0 ? (
        <Empty title="Ancora nessun preferito" art="favorites">
          <p>Apri una ricetta e tocca «Aggiungi ai preferiti».</p>
          <ButtonLink to="/ricette" variant="secondary">
            Vai alle ricette
          </ButtonLink>
        </Empty>
      ) : (
        <>
          {/* Search only within your favourites, by name: every word has to match. */}
          <div className={`${styles.searchBar} ${styles.listSearch}`} role="search">
            <label htmlFor={searchId} className="visually-hidden">
              Cerca nei preferiti
            </label>
            <input
              id={searchId}
              className={f.input}
              type="search"
              placeholder="Cerca nei tuoi preferiti"
              value={text}
              maxLength={100}
              onChange={(e) => setText(e.target.value)}
            />
          </div>
          {words.length > 0 ? (
            <p className="visually-hidden" role="status">
              {shown.length === 1 ? "1 preferito" : `${shown.length} preferiti`}
            </p>
          ) : null}
          {shown.length === 0 ? (
              <Empty title={`Nessun preferito con «${text.trim()}»`} art="search">
                <p>Prova con un'altra parola, o cerca in tutte le ricette.</p>
                <ButtonLink to={`/ricette?q=${encodeURIComponent(text.trim())}`} variant="secondary">
                  Cerca in tutte le ricette
                </ButtonLink>
              </Empty>
            ) : (
              <ul className={styles.grid}>
                {shown.map((r) => (
                  <RecipeCard key={r.id} recipe={r} level={2} favoriteBadge={false} />
                ))}
              </ul>
          )}
        </>
      )}
    </>
  );
}

/** Needs an account (docs/decisions.md, «Cosa serve l'account»); guests see the sign-in panel. */
export function FavoritesPage() {
  return (
    <AccountOnly title="Boh, preferiti" gate={GATES.favorites}>
      <FavoritesPageContent />
    </AccountOnly>
  );
}
