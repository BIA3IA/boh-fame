import { CATEGORY_LABELS, DIFFICULTY_LABELS, isPublicVisibility, type RecipeList, type RecipeSummary } from "@boh/contracts";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { ButtonLink } from "../../components/ui/Button.tsx";
import { Icon } from "../../components/ui/Icon.tsx";
import { RecipeArt } from "../../components/ui/RecipeArt.tsx";
import { api } from "../../lib/api.ts";
import { todayInRome } from "../pricing/format.ts";
import { totalTimeLabel } from "../recipes/format.ts";
import styles from "./TodayPicks.module.css";
import { picksOfTheDay } from "./today.ts";

const PICKS = 9;

/** The public catalog only: the picks are the same for everyone, so nothing private may appear. */
const catalogQuery = {
  queryKey: ["recipes", "list", "home-today"] as const,
  queryFn: ({ signal }: { signal: AbortSignal }) => api<RecipeList>("/recipes?limit=48", { signal }),
  staleTime: 10 * 60_000,
};

const href = (r: RecipeSummary) => `/ricette/${r.id}/${r.slug}`;
const meta = (r: RecipeSummary) =>
  [r.categories[0] ? CATEGORY_LABELS[r.categories[0]] : null, totalTimeLabel(r.times), DIFFICULTY_LABELS[r.difficulty]].filter(Boolean).join(" · ");

function Picture({ recipe, size }: { recipe: RecipeSummary; size: "normal" | "large" }) {
  return recipe.imageUrl ? (
    <img className={styles.picture} src={recipe.imageUrl} alt="" loading="lazy" referrerPolicy="no-referrer" />
  ) : (
    <RecipeArt categories={recipe.categories} className={styles.picture} size={size} seed={recipe.id} />
  );
}

/** The recipe of the day: the first pick, large, beside the headline on desktop. */
export function TodayRecipe({ recipe }: { recipe: RecipeSummary | undefined }) {
  if (!recipe) return <div className={`${styles.spotlight} ${styles.skeleton}`} aria-hidden="true" />;
  return (
    <article className={styles.spotlight}>
      <Picture recipe={recipe} size="large" />
      <div className={styles.spotlightBody}>
        <p className={styles.kicker}>La ricetta di oggi</p>
        <h2 className={styles.spotlightTitle}>
          <Link to={href(recipe)} className={styles.cover}>
            {recipe.title}
          </Link>
        </h2>
        <p className={styles.meta}>{meta(recipe)}</p>
      </div>
    </article>
  );
}

/** "Altre idee per oggi": a row that scrolls sideways, with arrows where there is a pointer. */
export function TodayCarousel({ recipes }: { recipes: RecipeSummary[] }) {
  const track = useRef<HTMLUListElement>(null);
  const [edges, setEdges] = useState({ start: true, end: false });

  const measure = useCallback(() => {
    const el = track.current;
    if (!el) return;
    setEdges({ start: el.scrollLeft <= 4, end: el.scrollLeft + el.clientWidth >= el.scrollWidth - 4 });
  }, []);

  useEffect(() => {
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [measure, recipes.length]);

  const step = (dir: 1 | -1) => {
    const el = track.current;
    if (!el) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollBy({ left: dir * el.clientWidth * 0.8, behavior: reduce ? "auto" : "smooth" });
  };

  if (recipes.length === 0) return null;
  return (
    <section className={styles.carousel} aria-labelledby="today-title">
      <div className={styles.head}>
        <h2 id="today-title" className={styles.title}>
          Altre idee per oggi
        </h2>
        <div className={styles.arrows}>
          <button type="button" className={styles.arrow} onClick={() => step(-1)} disabled={edges.start} aria-label="Idee precedenti" aria-controls="today-track">
            <Icon as={ChevronLeft} />
          </button>
          <button type="button" className={styles.arrow} onClick={() => step(1)} disabled={edges.end} aria-label="Altre idee" aria-controls="today-track">
            <Icon as={ChevronRight} />
          </button>
        </div>
      </div>
      <ul id="today-track" className={styles.track} ref={track} onScroll={measure}>
        {recipes.map((r) => (
          <li key={r.id} className={styles.slide}>
            <Picture recipe={r} size="normal" />
            <h3 className={styles.slideTitle}>
              <Link to={href(r)} className={styles.cover}>
                {r.title}
              </Link>
            </h3>
            <p className={styles.meta}>{meta(r)}</p>
          </li>
        ))}
      </ul>
      <ButtonLink to="/ricette" variant="secondary" className={styles.all}>
        Tutte le ricette
      </ButtonLink>
    </section>
  );
}

/** Today's picks from the public catalog; `undefined` while loading, `[]` if there is nothing to show. */
export function useTodayPicks(): RecipeSummary[] | undefined {
  const list = useQuery(catalogQuery);
  if (list.isError) return [];
  if (!list.data) return undefined;
  const pool = list.data.items.filter((r) => isPublicVisibility(r.visibility) && r.status === "ready");
  return picksOfTheDay(pool, todayInRome(), PICKS);
}
