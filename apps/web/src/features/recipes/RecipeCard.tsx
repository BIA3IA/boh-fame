import { CATEGORY_LABELS, DIFFICULTY_LABELS, type RecipeEvaluation, type RecipeSummary } from "@boh/contracts";
import { Link } from "react-router";
import { DietaryBadge } from "../../components/dietary/Dietary.tsx";
import { Badge } from "../../components/ui/Page.tsx";
import { RecipeArt } from "../../components/ui/RecipeArt.tsx";
import { DOT } from "../../lib/text.ts";
import { estimateLabel, extrasLabel, NO_COST, toConfirmLabel } from "../decide/estimate.ts";
import { totalTimeLabel, yieldFact } from "./format.ts";
import styles from "./recipes.module.css";

/**
 * A recipe in a grid: picture, title, facts. `level` is the title's heading level: 2 where the
 * cards come right under the page title. On a phone the card keeps what you choose by (time,
 * difficulty, what you'd spend); how many things to buy or to confirm are on the recipe's page.
 */
export function RecipeCard({
  recipe,
  evaluation,
  level = 3,
  favoriteBadge = true,
}: {
  recipe: RecipeSummary;
  evaluation?: RecipeEvaluation;
  level?: 2 | 3;
  /** Off where every card is a favourite. */
  favoriteBadge?: boolean;
}) {
  const Title = level === 2 ? "h2" : "h3";
  const cost = evaluation ? estimateLabel(evaluation.estimate) : null;
  const extras = evaluation ? extrasLabel(evaluation) : null;
  // The note in one word, where a line has room for no more: an incomplete sum never passes for the whole.
  const partial = cost?.tone === "warning";
  const confirm = evaluation ? toConfirmLabel(evaluation) : null;
  return (
    <li className={styles.card}>
      {recipe.imageUrl ? (
        <img className={styles.cardImage} src={recipe.imageUrl} alt={recipe.imageAlt ?? ""} loading="lazy" referrerPolicy="no-referrer" />
      ) : (
        <RecipeArt categories={recipe.categories} className={styles.cardPlaceholder} seed={recipe.id} />
      )}
      <div className={styles.cardBody}>
        <Title className={styles.cardTitle}>
          <Link to={`/ricette/${recipe.id}/${recipe.slug}`} className={styles.cardLink}>
            {recipe.title}
          </Link>
        </Title>
        <p className={styles.cardMeta}>
          {recipe.categories.map((c) => CATEGORY_LABELS[c]).join(DOT) || "Senza categoria"}
        </p>
        <dl className={styles.facts}>
          <div>
            <dt>Tempo</dt>
            <dd>{totalTimeLabel(recipe.times)}</dd>
          </div>
          <div>
            <dt>Difficoltà</dt>
            <dd>{DIFFICULTY_LABELS[recipe.difficulty]}</dd>
          </div>
          <div className={styles.wide}>
            <dt>{yieldFact(recipe.yield).label}</dt>
            {/* The number stays with its word: «4 persone» on one line. */}
            <dd>{yieldFact(recipe.yield).text.replace(/(\d) (?=\p{L})/gu, "$1\u00a0")}</dd>
          </div>
        </dl>
        {cost ? (
          <p className={`${styles.cardCost} ${cost.value === NO_COST ? styles.wide : ""}`}>
            <span className={`${styles.cardCostLabel} ${styles.spoken}`}>Da spendere</span> <strong className={styles.cardCostValue}>{cost.value}</strong>
            {cost.note ? <span className={`${styles.cardCostLabel} ${styles.wide}`}>{DOT}{cost.note}</span> : null}
            {partial ? <span className={`${styles.cardCostLabel} ${styles.narrow}`}>{DOT}incompleto</span> : null}
          </p>
        ) : null}
        <div className={styles.badges}>
          <DietaryBadge check={recipe.dietary} />
          {extras ? (
            <span className={evaluation?.extras.extraMin === 0 ? undefined : styles.wide}>
              <Badge tone={evaluation?.extras.extraMin === 0 ? "success" : undefined}>{extras}</Badge>
            </span>
          ) : null}
          {confirm ? (
            <span className={styles.wide}>
              <Badge tone="warning">{confirm}</Badge>
            </span>
          ) : null}
          {recipe.isOwn ? <Badge>Tua</Badge> : null}
          {recipe.isFavorite && favoriteBadge ? <Badge tone="success">Preferita</Badge> : null}
        </div>
      </div>
    </li>
  );
}
