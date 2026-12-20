import type { IngredientLine, LineReviewDecision, RecipeDetail } from "@boh/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "../../components/ui/Button.tsx";
import { api, ApiError } from "../../lib/api.ts";
import { queryKeys, recipeQuery } from "../../lib/queries.ts";
import f from "../forms.module.css";
import styles from "./detail.module.css";

/**
 * «Da rivedere» (docs/algoritmi/alimenti.md §6.8): the catalogue changed and would no longer pick
 * these lines' ingredients on its own. Nothing moved: the owner keeps each one or takes the
 * proposal. Only the owner gets `review`, so for anyone else this renders nothing. Above the
 * list, like the lines to confirm in the form (§6.7).
 */
export function LineReviews({ r }: { r: RecipeDetail }) {
  const marked = r.ingredients.filter((l) => l.review);
  if (marked.length === 0) return null;
  return (
    <section className={styles.reviews} aria-labelledby="reviews-title">
      <h3 id="reviews-title" className={styles.reviewsTitle}>
        {marked.length === 1 ? "Una riga da rivedere" : `${marked.length} righe da rivedere`}
      </h3>
      <p className={styles.reviewsHint}>Abbiamo migliorato l'elenco degli ingredienti. Finché non scegli, resta tutto com'è.</p>
      <ul className={styles.reviewList}>
        {marked.map((l) => (
          <ReviewItem key={l.id} r={r} line={l} />
        ))}
      </ul>
    </section>
  );
}

function ReviewItem({ r, line }: { r: RecipeDetail; line: IngredientLine }) {
  const qc = useQueryClient();
  const settle = useMutation({
    mutationFn: (body: LineReviewDecision) => api<RecipeDetail>(`/recipes/${r.id}/lines/${line.id}/review`, { method: "PUT", body }),
    onSuccess: (next) => {
      qc.setQueryData(recipeQuery(r.id).queryKey, next);
      void qc.invalidateQueries({ queryKey: queryKeys.recipes });
    },
  });
  const { current, candidates } = line.review!;
  const now = current ? `Abbinata a «${current.name}».` : "Il suo ingrediente non si può più usare qui.";
  const then =
    candidates.length === 0
      ? "Con l'elenco nuovo non la abbineremmo più da soli."
      : candidates.length === 1
        ? `Con l'elenco nuovo sarebbe «${candidates[0]!.name}».`
        : `Con l'elenco nuovo potrebbe essere ${candidates.map((c) => `«${c.name}»`).join(" o ")}.`;
  return (
    <li className={styles.reviewItem}>
      <p className={styles.reviewLine}>{line.rawText}</p>
      <p className={styles.reviewText}>
        {now} {then}
      </p>
      <div className={f.actions}>
        {candidates.map((c) => (
          <Button key={c.id} variant="secondary" disabled={settle.isPending} onClick={() => settle.mutate({ ingredientId: c.id })}>
            Usa {c.name}
          </Button>
        ))}
        <Button variant="secondary" disabled={settle.isPending} onClick={() => settle.mutate({ ingredientId: null })}>
          {current ? `Tieni ${current.name}` : "Lasciala non riconosciuta"}
        </Button>
      </div>
      {settle.isError ? (
        <p className={f.error} role="alert">
          {settle.error instanceof ApiError && (settle.error.code === "VERSION_CONFLICT" || settle.error.code === "NOT_FOUND")
            ? "La ricetta è cambiata nel frattempo: ricarica la pagina."
            : (settle.error as Error).message}
        </p>
      ) : null}
    </li>
  );
}
