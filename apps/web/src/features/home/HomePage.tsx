import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { ChevronRight, ShoppingBasket } from "lucide-react";
import { Icon } from "../../components/ui/Icon.tsx";
import { LogoMark } from "../../components/ui/Logo.tsx";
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
import styles from "./HomePage.module.css";
import { TodayCarousel, TodayRecipe, useTodayPicks } from "./TodayPicks.tsx";

/**
 * The ways in, all as the same button: the owner wants none of them to look less important.
 * "Troviamo qualcosa" opens "Boh, scegli tu"; the others are presets of one search (spec §4.1).
 */
const STARTS = [
  { to: "/scegli", title: "Troviamo qualcosa", icon: MovingSparkles },
  { to: "/scegli?preset=svuota-frigo", title: "Ho solo questo", icon: MovingCarrot },
  { to: "/scegli?preset=budget", title: "Ho un budget", icon: MovingWallet },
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

/**
 * "Ripresa del contesto" (spec §4.4): shopping lists left half done, as one quiet line. The
 * last proposals are not here: "Troviamo qualcosa" opens them again anyway.
 */
function Resume() {
  const lists = useQuery(listsQuery);
  const open = (lists.data ?? []).filter((l) => l.status === "active" && l.checkedCount < l.itemCount).slice(0, 2);
  const items = open.map((l) => {
    const left = l.itemCount - l.checkedCount;
    return { to: `/liste/${l.id}`, label: `${l.name} · ${left === 1 ? "1 cosa da prendere" : `${left} cose da prendere`}` };
  });
  if (items.length === 0) return null;
  return (
    <nav aria-label="Spesa da finire" className={styles.resume}>
      <span className={styles.resumeLabel}>Spesa da finire:</span>
      {items.map((i) => (
        <Link key={i.to} to={i.to} className={styles.resumeLink}>
          <Icon as={ShoppingBasket} size={18} />
          {i.label}
        </Link>
      ))}
    </nav>
  );
}

/**
 * Home: the headline and five equal buttons to start from; beside it the
 * recipe of the day; below, more ideas for today in a carousel and the plum band for group
 * play. The search context lives on /scegli, so the home asks nothing (spec §4.2).
 */
export function HomePage() {
  const picks = useTodayPicks();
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

      <div className={styles.today}>{picks === undefined || picks.length > 0 ? <TodayRecipe recipe={picks?.[0]} /> : null}</div>

      {picks && picks.length > 1 ? (
        <div className={styles.wide}>
          <TodayCarousel recipes={picks.slice(1)} />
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
