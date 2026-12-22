import { isPublicVisibility, type RecipeDetail } from "@boh/contracts";
import { D } from "@boh/domain";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useParams } from "react-router";
import { ButtonLink } from "../../components/ui/Button.tsx";
import { PageHeader } from "../../components/ui/Page.tsx";
import { ErrorState, Loading } from "../../components/ui/Status.tsx";
import { api, ApiError } from "../../lib/api.ts";
import { NotFoundPage } from "../misc/NotFoundPage.tsx";
import f from "../forms.module.css";
import { type IngredientChoices, IngredientList } from "../recipes/IngredientList.tsx";
import { Attribution, Times } from "../recipes/RecipeDetailPage.tsx";
import ds from "../recipes/detail.module.css";
import { roomKeys } from "./data.ts";
import styles from "./rooms.module.css";

/**
 * A recipe as the room sees it (spec §14.3, AC-43): a private recipe shared by
 * a member, or one that is on the wheel or in the vote. Read-only, this
 * revision only, steps only where the source allows them.
 */
export function RoomRecipePage() {
  const { roomId = "", versionId = "" } = useParams();
  const recipe = useQuery({
    queryKey: roomKeys.recipe(roomId, versionId),
    queryFn: ({ signal }) => api<RecipeDetail>(`/rooms/${encodeURIComponent(roomId)}/recipes/${encodeURIComponent(versionId)}`, { signal }),
    retry: (n, err) => !(err instanceof ApiError && err.status < 500) && n < 2,
  });
  const [choices, setChoices] = useState<IngredientChoices>({ alternatives: {}, optionals: [], rounding: {} });
  if (recipe.isPending) return <Loading />;
  if (recipe.isError) {
    if (recipe.error instanceof ApiError && (recipe.error.status === 404 || recipe.error.status === 401)) return <NotFoundPage />;
    return <ErrorState error={recipe.error} onRetry={() => void recipe.refetch()} />;
  }
  const r = recipe.data;
  return (
    <article>
      <p className={styles.back}>
        <ButtonLink to={`/gruppi/${roomId}`} variant="secondary">
          Torna alla stanza
        </ButtonLink>
      </p>
      <PageHeader title={r.title} lead={r.description ?? undefined}>
        {r.imageUrl && r.capabilities.canShowImage ? <img className={ds.photo} src={r.imageUrl} alt={r.imageAlt ?? ""} referrerPolicy="no-referrer" loading="lazy" /> : null}
        {r.isOwn || r.attribution.sourceKey !== "own" ? <Attribution r={r} /> : null}
        {!r.isOwn && !isPublicVisibility(r.visibility) ? <p className={ds.attribution}>Condivisa nella stanza · la leggono solo i presenti</p> : null}
      </PageHeader>
      <Times r={r} />
      <div className={ds.layout}>
        <section aria-labelledby="ingredients-title" className={ds.ingredientsCol}>
          <h2 id="ingredients-title">Ingredienti</h2>
          <IngredientList lines={r.ingredients} factor={new D(1)} choices={choices} onChange={setChoices} />
        </section>
        <section aria-labelledby="steps-title" className={ds.stepsCol}>
          <h2 id="steps-title">Procedimento</h2>
          {r.steps === null ? (
            <p className={f.hint}>La fonte non permette di mostrare il procedimento qui.</p>
          ) : r.steps.length === 0 ? (
            <p className={f.hint}>Nessun passaggio inserito.</p>
          ) : (
            <ol className={ds.steps}>
              {r.steps.map((st, i) => (
                <li key={st.id}>
                  {st.section && st.section !== r.steps![i - 1]?.section ? <h3 className={ds.sectionTitle}>{st.section}</h3> : null}
                  <p>{st.text}</p>
                </li>
              ))}
            </ol>
          )}
        </section>
      </div>
    </article>
  );
}
