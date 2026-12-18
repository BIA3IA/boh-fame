import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { ButtonLink } from "../../components/ui/Button.tsx";
import { PageHeader } from "../../components/ui/Page.tsx";
import { Empty, ErrorState, Loading } from "../../components/ui/Status.tsx";
import { favoritesQuery } from "../../lib/queries.ts";
import { RecipeCard } from "./RecipeCard.tsx";
import f from "../forms.module.css";
import styles from "./recipes.module.css";

/** Lower case without accents, so «perche» finds «Perché». */
const fold = (s: string) => s.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
import { AccountOnly, GATES } from "../account/AccountGate.tsx";

function FavoritesPageContent() {
  const favorites = useQuery(favoritesQuery);
  const [text, setText] = useState("");
  const searchId = useId();
  const words = fold(text).split(/\s+/).filter(Boolean);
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
          {(() => {
            const shown = favorites.data.items.filter((r) => words.every((w) => fold(r.title).includes(w)));
            return shown.length === 0 ? (
              <Empty title={`Nessun preferito con «${text.trim()}»`} art="search">
                <p>Prova con un'altra parola, o cerca in tutte le ricette.</p>
                <ButtonLink to={`/ricette?q=${encodeURIComponent(text.trim())}`} variant="secondary">
                  Cerca in tutte le ricette
                </ButtonLink>
              </Empty>
            ) : (
              <ul className={styles.grid}>
                {shown.map((r) => (
                  <RecipeCard key={r.id} recipe={r} />
                ))}
              </ul>
            );
          })()}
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
