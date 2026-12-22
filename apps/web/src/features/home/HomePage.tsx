import type { ListRecipeRef, ShoppingListSummary } from "@boh/contracts";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { ChevronRight, ShoppingBasket } from "lucide-react";
import { ButtonLink } from "../../components/ui/Button.tsx";
import { Icon } from "../../components/ui/Icon.tsx";
import { LogoMark } from "../../components/ui/Logo.tsx";
import { RecipeArt } from "../../components/ui/RecipeArt.tsx";
import { Empty, ErrorState } from "../../components/ui/Status.tsx";
import {
  MovingCarrot,
  MovingSoup,
  MovingSparkles,
  MovingTimer,
  MovingVote,
  MovingWallet,
  MovingWheel,
} from "../../components/ui/MovingIcons.tsx";
import { listsQuery } from "../../lib/queries.ts";
import { DOT } from "../../lib/text.ts";
import styles from "./HomePage.module.css";
import { TodayCarousel, TodayRecipe, useTodayPicks } from "./TodayPicks.tsx";

/**
 * The ways in, all as the same button: the owner wants none of them to look less important.
 * "Troviamo qualcosa" opens "Boh, scegli tu"; the others are presets of one search (spec §4.1).
 */
const STARTS = [
  { to: "/scegli", title: "Troviamo qualcosa", icon: MovingSparkles },
  { to: "/scegli?preset=svuota-frigo", title: "Ho solo questo", icon: MovingCarrot },
  { to: "/scegli?filtro=budget", title: "Ho un budget", icon: MovingWallet },
  { to: "/ricette?preset=zero-sbatti", title: "Zero sbatti", icon: MovingTimer },
  { to: "/ricette", title: "Ho voglia di…", icon: MovingSoup },
] as const;

/** Deciding with other people: the two room modes, on the plum band, with icons that move. */
const TOGETHER = [
  { to: "/gruppi", title: "Decidiamo insieme", hint: "Ognuno vota, vince chi mette d'accordo.", icon: MovingVote },
  { to: "/gruppi?modo=ruota", title: "Ruota della fortuna", hint: "Ognuno mette un piatto, la ruota decide.", icon: MovingWheel },
] as const;

type Row = { to: string; title: string; hint: string; icon: typeof MovingVote };

function RowLink({ row }: { row: Row }) {
  return (
    <Link to={row.to} className={styles.row}>
      <row.icon size={24} className={styles.rowIcon} />
      <span className={styles.rowText}>
        <span className={styles.rowTitle}>{row.title}</span>
        <span className={styles.rowHint}>{row.hint}</span>
      </span>
      <Icon as={ChevronRight} className={styles.chevron} />
    </Link>
  );
}

/** Recipe cards shown beside a half-done list; the rest are counted. */
const RESUME_RECIPES = 2;

/** A small card of a list's recipe: the photo or the drawing, the title, a link to the recipe. */
function ResumeRecipe({ recipe }: { recipe: ListRecipeRef }) {
  return (
    <li className={styles.mini}>
      {recipe.imageUrl ? (
        <img className={styles.miniPicture} src={recipe.imageUrl} alt="" loading="lazy" referrerPolicy="no-referrer" />
      ) : (
        <RecipeArt categories={recipe.categories} className={styles.miniPicture} size="small" seed={recipe.id} />
      )}
      <Link to={`/ricette/${recipe.id}/${recipe.slug}`} className={styles.miniTitle}>
        {recipe.title}
      </Link>
    </li>
  );
}

function ResumeList({ list }: { list: ShoppingListSummary }) {
  const left = list.itemCount - list.checkedCount;
  const shown = list.recipes.slice(0, RESUME_RECIPES);
  // Titles count each recipe once (a deleted one is a title only), like the cards.
  const more = Math.max(0, new Set(list.recipeTitles).size - shown.length);
  return (
    <li className={styles.resumeList}>
      <ButtonLink variant="secondary" to={`/liste/${list.id}`} className={`${styles.resumeLink} fill-narrow`}>
        <Icon as={ShoppingBasket} size={18} />
        <span>
          {list.name}
          {DOT}
          {left === 1 ? "1 cosa da prendere" : `${left} cose da prendere`}
        </span>
      </ButtonLink>
      {shown.length > 0 ? (
        <ul className={styles.minis} aria-label={`Ricette di ${list.name}`}>
          {shown.map((r) => (
            <ResumeRecipe key={r.id} recipe={r} />
          ))}
          {more > 0 ? <li className={styles.miniMore}>{more === 1 ? "e un'altra" : `e altre ${more}`}</li> : null}
        </ul>
      ) : null}
    </li>
  );
}

/**
 * "Ripresa del contesto" (spec §4.4): shopping lists left half done, each with the recipes it
 * is for (the owner: «se fai vedere questo dai anche vedere accanto la ricetta a cui si
 * riferisce»). The last proposals are not here: "Troviamo qualcosa" opens them again anyway.
 */
function Resume() {
  const lists = useQuery(listsQuery);
  const open = (lists.data ?? []).filter((l) => l.status === "active" && l.checkedCount < l.itemCount).slice(0, 2);
  if (open.length === 0) return null;
  return (
    <section aria-labelledby="resume-title" className={styles.resume}>
      <h2 id="resume-title" className={styles.resumeLabel}>
        Spesa da finire
      </h2>
      <ul className={styles.resumeLists}>
        {open.map((l) => (
          <ResumeList key={l.id} list={l} />
        ))}
      </ul>
    </section>
  );
}

/**
 * Home: the headline and five equal buttons to start from; beside it the
 * recipe of the day; below, more ideas for today in a carousel and the plum band for group
 * play. The search context lives on /scegli, so the home asks nothing (spec §4.2).
 */
export function HomePage() {
  const { picks, error, retry } = useTodayPicks();
  return (
    <div className={styles.page}>
      <section className={styles.hero} aria-labelledby="home-title">
        {/* The bubble is the question mark: "Cosa mangiamo [pan?]". Screen readers get a real "?". */}
        <h1 id="home-title" className={styles.title}>
          Cosa <em>mangiamo</em>
          <span className="visually-hidden">?</span>
          <LogoMark className={styles.heroMark} size={120} />
        </h1>
        <p className={styles.slogan}>Il difficile non è cucinare. È decidere cosa.</p>
        <ul className={styles.starts} aria-label="Da dove partiamo">
          {STARTS.map((s) => (
            <li key={s.title}>
              <Link to={s.to} className={styles.start}>
                <s.icon size={22} />
                <span className={styles.startLabel}>{s.title}</span>
                <Icon as={ChevronRight} className={styles.startArrow} />
              </Link>
            </li>
          ))}
        </ul>
        <Resume />
      </section>

      <div className={styles.today}>
        {error ? (
          <ErrorState error={error} onRetry={retry} />
        ) : picks === undefined || picks.length > 0 ? (
          <TodayRecipe pick={picks?.[0]} />
        ) : (
          <Empty title="Oggi non abbiamo ricette da proporti" art="search">
            <p>Il catalogo è ancora vuoto. Quando ci saranno ricette, qui trovi quella di oggi.</p>
            <p>
              <ButtonLink variant="secondary" to="/importa">
                Importa una ricetta
              </ButtonLink>
            </p>
          </Empty>
        )}
      </div>

      {picks && picks.length > 1 ? (
        <div className={styles.wide}>
          <TodayCarousel picks={picks.slice(1)} />
        </div>
      ) : null}

      <section className={`${styles.together} brand-surface`} aria-labelledby="together-title">
        <h2 id="together-title" className={styles.sectionTitle}>
          Siete in tanti?
        </h2>
        <ul className={styles.togetherList}>
          {TOGETHER.map((t) => (
            <li key={t.title}>
              <RowLink row={t} />
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
