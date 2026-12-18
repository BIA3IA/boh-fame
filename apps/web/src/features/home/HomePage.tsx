import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { ArrowRight, Carrot, ChevronRight, Dices, FerrisWheel, ShoppingBasket, Shuffle, Soup, Timer, Vote, Wallet } from "lucide-react";
import { ButtonLink } from "../../components/ui/Button.tsx";
import { Icon } from "../../components/ui/Icon.tsx";
import { listsQuery } from "../../lib/queries.ts";
import { hasDecideHistory } from "../decide/session.ts";
import styles from "./HomePage.module.css";

/** Shortcuts are presets of one search, not separate engines (spec §4.1). */
const PRESETS = [
  { to: "/scegli", title: "Boh, scegli tu", hint: "Tre idee, e se non ti convincono rimescoliamo.", icon: Dices },
  { to: "/scegli?preset=svuota-frigo", title: "Ho solo questo", hint: "Parti da quello che hai in casa.", icon: Carrot },
  { to: "/scegli?preset=budget", title: "Ho un budget", hint: "Una cifra massima, in tutto o a testa.", icon: Wallet },
  { to: "/ricette?preset=zero-sbatti", title: "Zero sbatti", hint: "Facile e veloce.", icon: Timer },
  { to: "/ricette", title: "Ho voglia di…", hint: "Primi, dolci, Natale, cena in coppia…", icon: Soup },
] as const;

/** Deciding with other people: the two room modes, on the plum band. */
const TOGETHER = [
  { to: "/gruppi", title: "Decidiamo insieme", hint: "Un link per tutti: ognuno vota, vince chi mette d'accordo.", icon: Vote },
  { to: "/gruppi?modo=ruota", title: "Ruota della fortuna", hint: "Ognuno mette un piatto, la ruota decide.", icon: FerrisWheel },
] as const;

type Row = { to: string; title: string; hint: string; icon: typeof Dices };

/** One row of a list: icon, title, one line of hint, chevron. Used by every list on the home. */
function RowLink({ row, iconSize = 22 }: { row: Row; iconSize?: number }) {
  return (
    <Link to={row.to} className={styles.row}>
      <Icon as={row.icon} size={iconSize} className={styles.rowIcon} />
      <span className={styles.rowText}>
        <span className={styles.rowTitle}>{row.title}</span>
        <span className={styles.rowHint}>{row.hint}</span>
      </span>
      <Icon as={ChevronRight} className={styles.chevron} />
    </Link>
  );
}

/** "Ripresa del contesto" (spec §4.4): what was left open in this browser. */
function Resume() {
  const lists = useQuery(listsQuery);
  const open = (lists.data ?? []).filter((l) => l.status === "active" && l.checkedCount < l.itemCount).slice(0, 2);
  const rows: Row[] = [
    ...(hasDecideHistory() ? [{ to: "/scegli", title: "Le tue proposte", hint: "Torna alle idee che stavi guardando.", icon: Shuffle }] : []),
    ...open.map((l) => {
      const left = l.itemCount - l.checkedCount;
      return { to: `/liste/${l.id}`, title: l.name, hint: left === 1 ? "1 cosa da prendere" : `${left} cose da prendere`, icon: ShoppingBasket };
    }),
  ];
  if (rows.length === 0) return null;
  return (
    <section aria-labelledby="resume-title" className={styles.resume}>
      <h2 id="resume-title" className={styles.sectionTitle}>
        Riprendi da dove eri
      </h2>
      <ul className={styles.list}>
        {rows.map((r) => (
          <li key={r.to}>
            <RowLink row={r} />
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * Home: one headline, one orange action, then entry points as plain lists. The search
 * context (people, time, pantry, store) lives on /scegli, where it is used, so the home
 * asks nothing before the first idea (spec §4.2: "non obbligare a compilare").
 */
export function HomePage() {
  return (
    <div className={styles.page}>
      <div className={styles.lead}>
        <section className={styles.hero} aria-labelledby="home-title">
          <h1 id="home-title" className={styles.title}>
            Hai fame. <em>Non hai idee.</em>
          </h1>
          <p className={styles.slogan}>Il difficile non è cucinare. È decidere cosa.</p>
          <ButtonLink to="/scegli" size="large" variant="accent" className={styles.heroCta}>
            Troviamo qualcosa
            <Icon as={ArrowRight} className={styles.ctaArrow} />
          </ButtonLink>
        </section>
        <Resume />
      </div>

      <section className={styles.shortcuts} aria-labelledby="presets-title">
        <h2 id="presets-title" className={styles.sectionTitle}>
          Cosa ti va?
        </h2>
        <ul className={styles.list}>
          {PRESETS.map((p) => (
            <li key={p.title}>
              <RowLink row={p} />
            </li>
          ))}
        </ul>
      </section>

      <section className={`${styles.together} brand-surface`} aria-labelledby="together-title">
        <h2 id="together-title" className={styles.sectionTitle}>
          Siete in tanti?
        </h2>
        <ul className={`${styles.list} ${styles.togetherList}`}>
          {TOGETHER.map((t) => (
            <li key={t.title}>
              <RowLink row={t} iconSize={24} />
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
