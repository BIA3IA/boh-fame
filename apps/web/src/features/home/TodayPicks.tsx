import { CATEGORY_LABELS, DIFFICULTY_LABELS, type RecommendationReason, type RecipeSummary, type TodayPick, type TodayRecommendations } from "@boh/contracts";
import { queryOptions, useQuery } from "@tanstack/react-query";
import { CalendarHeart, ChevronLeft, ChevronRight, Heart, Leaf, Refrigerator } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { ButtonLink } from "../../components/ui/Button.tsx";
import { Icon } from "../../components/ui/Icon.tsx";
import { RecipeArt } from "../../components/ui/RecipeArt.tsx";
import { api } from "../../lib/api.ts";
import { queryKeys } from "../../lib/queries.ts";
import { usePantryInTime } from "../houses/data.ts";
import { totalTimeLabel } from "../recipes/format.ts";
import styles from "./TodayPicks.module.css";

/** The recipe of the day and eight more ideas. */
const PICKS = 9;

/**
 * The picks of the day from the server (docs/decisions.md «La ricetta di oggi»): the time of
 * year for everybody, plus an account's own taste. Signing in or out resets every query;
 * recipe changes refresh it (its key is under "recipes"), and so does what you cook. With a
 * pantry, its food to use soon too: a change of what it holds asks again, keeping the page.
 */
const todayQuery = (pantry: { id: string; version: number } | null) =>
  queryOptions({
    queryKey: [...queryKeys.today, pantry?.id ?? null, pantry?.version ?? null],
    queryFn: ({ signal }) => api<TodayRecommendations>(`/recommendations/today?limit=${PICKS}${pantry ? `&pantryId=${encodeURIComponent(pantry.id)}` : ""}`, { signal }),
    staleTime: 10 * 60_000,
    placeholderData: (previous, query) => (pantry && query?.queryKey[2] === pantry.id ? previous : undefined),
  });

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

const REASON_ICON = { occasion: CalendarHeart, season: Leaf, taste: Heart, expiry: Refrigerator } as const;

/** Why this pick: one short line from the data (a feast near, in season, what you liked, what to use up). */
function Reason({ reason }: { reason: RecommendationReason | null }) {
  if (!reason) return null;
  return (
    <p className={styles.reason} data-kind={reason.kind}>
      <Icon as={REASON_ICON[reason.kind]} size={16} />
      <span className="visually-hidden">Perché: </span>
      {reason.text}
    </p>
  );
}

/** The recipe of the day: the first pick, large, beside the headline on desktop. */
export function TodayRecipe({ pick }: { pick: TodayPick | undefined }) {
  if (!pick) return <div className={`${styles.spotlight} ${styles.skeleton}`} aria-hidden="true" />;
  const { recipe } = pick;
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
        <Reason reason={pick.reason} />
        <p className={styles.meta}>{meta(recipe)}</p>
      </div>
    </article>
  );
}

/** "Altre idee per oggi": a row that scrolls sideways, with arrows where there is a pointer. */
export function TodayCarousel({ picks }: { picks: TodayPick[] }) {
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
  }, [measure, picks.length]);

  const step = (dir: 1 | -1) => {
    const el = track.current;
    if (!el) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollBy({ left: dir * el.clientWidth * 0.8, behavior: reduce ? "auto" : "smooth" });
  };

  if (picks.length === 0) return null;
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
        {picks.map(({ recipe: r, reason }) => (
          <li key={r.id} className={styles.slide}>
            <Picture recipe={r} size="normal" />
            <h3 className={styles.slideTitle}>
              <Link to={href(r)} className={styles.cover}>
                {r.title}
              </Link>
            </h3>
            <Reason reason={reason} />
            <p className={styles.meta}>{meta(r)}</p>
          </li>
        ))}
      </ul>
      <ButtonLink to="/ricette" variant="secondary" className={`${styles.all} fill-narrow`}>
        Tutte le ricette
      </ButtonLink>
    </section>
  );
}

/** Today's picks: `picks` is `undefined` while loading or after an error, `[]` when there is nothing to show. */
export function useTodayPicks() {
  const { ready, pantry } = usePantryInTime();
  const today = useQuery({ ...todayQuery(pantry), enabled: ready });
  return { picks: today.data?.picks, error: today.isError ? today.error : null, retry: () => void today.refetch() };
}
