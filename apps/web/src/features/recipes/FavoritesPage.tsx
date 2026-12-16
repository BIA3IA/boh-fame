import { useQuery } from "@tanstack/react-query";
import { ButtonLink } from "../../components/ui/Button.tsx";
import { PageHeader } from "../../components/ui/Page.tsx";
import { Empty, ErrorState, Loading } from "../../components/ui/Status.tsx";
import { favoritesQuery } from "../../lib/queries.ts";
import { RecipeCard } from "./RecipeCard.tsx";
import styles from "./recipes.module.css";

export function FavoritesPage() {
  const favorites = useQuery(favoritesQuery);
  return (
    <>
      <PageHeader title="Preferiti" lead="Le ricette che vuoi ritrovare, salvate per questo browser." />
      {favorites.isPending ? (
        <Loading />
      ) : favorites.isError ? (
        <ErrorState error={favorites.error} onRetry={() => void favorites.refetch()} />
      ) : favorites.data.items.length === 0 ? (
        <Empty title="Ancora nessun preferito">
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
