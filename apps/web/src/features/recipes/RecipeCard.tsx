import { CATEGORY_LABELS, DIFFICULTY_LABELS, type RecipeSummary } from "@boh/contracts";
import { Link } from "react-router";
import { Badge } from "../../components/ui/Page.tsx";
import { totalTimeLabel, yieldLabel } from "./format.ts";
import styles from "./recipes.module.css";

export function RecipeCard({ recipe }: { recipe: RecipeSummary }) {
  return (
    <li className={styles.card}>
      {recipe.imageUrl ? (
        <img className={styles.cardImage} src={recipe.imageUrl} alt={recipe.imageAlt ?? ""} loading="lazy" referrerPolicy="no-referrer" />
      ) : (
        <div className={styles.cardPlaceholder} aria-hidden="true">
          {recipe.title.slice(0, 1)}
        </div>
      )}
      <div className={styles.cardBody}>
        <h3 className={styles.cardTitle}>
          <Link to={`/ricette/${recipe.id}/${recipe.slug}`} className={styles.cardLink}>
            {recipe.title}
          </Link>
        </h3>
        <p className={styles.cardMeta}>
          {recipe.categories.map((c) => CATEGORY_LABELS[c]).join(" · ") || "Senza categoria"}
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
          <div>
            <dt>Resa</dt>
            <dd>{yieldLabel(recipe.yield)}</dd>
          </div>
        </dl>
        <div className={styles.badges}>
          {recipe.isOwn ? <Badge>Tua</Badge> : null}
          {recipe.isFavorite ? <Badge tone="success">Preferita</Badge> : null}
          <Badge>Costo: non ancora calcolato</Badge>
        </div>
      </div>
    </li>
  );
}
