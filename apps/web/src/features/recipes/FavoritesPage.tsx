import { useQuery } from "@tanstack/react-query";
import { ButtonLink } from "../../components/ui/Button.tsx";
import { PageHeader } from "../../components/ui/Page.tsx";
import { Empty, ErrorState, Loading } from "../../components/ui/Status.tsx";
import { favoritesQuery } from "../../lib/queries.ts";
import { RecipeCard } from "./RecipeCard.tsx";
import styles from "./recipes.module.css";
import { AccountOnly, GATES } from "../account/AccountGate.tsx";

function FavoritesPageContent() {
  const favorites = useQuery(favoritesQuery);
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
        <ul className={styles.grid}>
          {favorites.data.items.map((r) => (
            <RecipeCard key={r.id} recipe={r} />
          ))}
        </ul>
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
