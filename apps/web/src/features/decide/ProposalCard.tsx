import { CATEGORY_LABELS, DIFFICULTY_LABELS, type SearchResult } from "@boh/contracts";
import { Link } from "react-router";
import { DietaryBadge } from "../../components/dietary/Dietary.tsx";
import { Badge } from "../../components/ui/Page.tsx";
import { RecipeArt } from "../../components/ui/RecipeArt.tsx";
import { totalTimeLabel } from "../recipes/format.ts";
import { estimateLabel, extrasLabel, toConfirmLabel } from "./estimate.ts";
import styles from "./decide.module.css";

export function recipeHref(r: SearchResult): string {
  const base = `/ricette/${r.recipe.id}/${r.recipe.slug}`;
  return r.evaluation.servings && r.recipe.yield.value !== String(r.evaluation.servings) ? `${base}?dosi=${r.evaluation.servings}` : base;
}

const TONE_ICON = { good: "✓", neutral: "•", warning: "!" } as const;

/** One of the three proposals (spec §5.2): reasons come from the data, never generic. */
export function ProposalCard({ result, index, indicative = false }: { result: SearchResult; index?: number; indicative?: boolean }) {
  const { recipe, evaluation } = result;
  const cost = estimateLabel(evaluation.estimate);
  // Reasons already say "N da comprare" / "N da confermare": no badge twice.
  const said = new Set(result.reasons.map((r) => r.kind));
  const extras = said.has("extras") ? null : extrasLabel(evaluation);
  const confirm = said.has("to_confirm") ? null : toConfirmLabel(evaluation);
  const titleId = `proposal-${recipe.id}`;
  return (
    <li className={styles.card} data-indicative={indicative || undefined} aria-labelledby={titleId}>
      <div className={styles.cardMedia}>
        {recipe.imageUrl ? (
          <img src={recipe.imageUrl} alt={recipe.imageAlt ?? ""} loading="lazy" referrerPolicy="no-referrer" />
        ) : (
          <RecipeArt categories={recipe.categories} className={styles.cardArt} seed={recipe.id} />
        )}
        {index !== undefined ? (
          <span className={styles.cardIndex} aria-hidden="true">
            {index + 1}
          </span>
        ) : null}
      </div>
      <div className={styles.cardBody}>
        <p className={styles.cardMeta}>
          {[recipe.categories.map((c) => CATEGORY_LABELS[c]).join(" · ") || null, totalTimeLabel(recipe.times), DIFFICULTY_LABELS[recipe.difficulty]]
            .filter(Boolean)
            .join(" · ")}
        </p>
        <h3 id={titleId} className={styles.cardTitle}>
          {recipe.title}
        </h3>

        <ul className={styles.reasons} aria-label="Perché te la proponiamo">
          {result.reasons.map((r) => (
            <li key={r.kind + r.text} data-tone={r.tone} data-kind={r.kind}>
              <span aria-hidden="true" className={styles.reasonIcon}>
                {TONE_ICON[r.tone]}
              </span>
              {r.text}
            </li>
          ))}
        </ul>

        {indicative && result.uncertainties.length > 0 ? (
          <ul className={styles.uncertain} aria-label="Cosa non possiamo verificare">
            {result.uncertainties.map((u) => (
              <li key={u}>{u}</li>
            ))}
          </ul>
        ) : null}

        <div className={styles.cardFoot}>
          {cost ? (
            <p className={styles.cost} data-tone={cost.tone}>
              <span className={styles.costLabel}>Da spendere</span>
              <span className={styles.costValue}>{cost.value}</span>
              {cost.note ? <span className={styles.costNote}>{cost.note}</span> : null}
            </p>
          ) : null}
          <div className={styles.badges}>
            {extras ? <Badge tone={evaluation.extras.extraMin === 0 ? "success" : undefined}>{extras}</Badge> : null}
            {confirm ? <Badge tone="warning">{confirm}</Badge> : null}
            <DietaryBadge check={recipe.dietary} />
            {evaluation.dataMode === "demo" ? <Badge tone="demo">Prezzi demo</Badge> : null}
          </div>
          {/* One name, "Cucina: <title>": a hidden span after the word was read as "Cucina : …". */}
          <Link to={recipeHref(result)} className={styles.choose} aria-label={`Cucina: ${recipe.title}`}>
            Cucina
          </Link>
        </div>
      </div>
    </li>
  );
}
