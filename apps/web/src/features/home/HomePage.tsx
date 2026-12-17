import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { ArrowRight, Carrot, ChevronRight, Dices, FerrisWheel, ShoppingBasket, Shuffle, Soup, Timer, Vote, Wallet } from "lucide-react";
import { ButtonLink } from "../../components/ui/Button.tsx";
import { Icon } from "../../components/ui/Icon.tsx";
import { listsQuery } from "../../lib/queries.ts";
import { ContextEditor } from "../decide/ContextEditor.tsx";
import { hasDecideHistory } from "../decide/session.ts";
import styles from "./HomePage.module.css";

/** Shortcuts are presets of one search, not separate engines (spec §4.1). */
const PRESETS = [
  { to: "/scegli", title: "Boh, scegli tu", hint: "Tre idee per te. Non ti convincono? Rimescoliamo.", icon: Dices },
  { to: "/scegli?preset=svuota-frigo", title: "Ho solo questo", hint: "Parti da quello che hai in casa.", icon: Carrot },
  { to: "/scegli?preset=budget", title: "Ho un budget", hint: "Una cifra massima, in tutto o a testa.", icon: Wallet },
  { to: "/ricette?preset=zero-sbatti", title: "Zero sbatti", hint: "Facile e veloce.", icon: Timer },
  { to: "/ricette", title: "Ho voglia di…", hint: "Primi, dolci, Natale, cena in coppia…", icon: Soup },
] as const;

/** Deciding with other people: the two room modes, on the plum block. */
const TOGETHER = [
  { to: "/gruppi", title: "Decidiamo insieme", hint: "Un link per tutti: ognuno vota, vince chi mette d'accordo.", icon: Vote },
  { to: "/gruppi?modo=ruota", title: "Ruota della fortuna", hint: "Ognuno mette un piatto, la ruota decide.", icon: FerrisWheel },
] as const;

/** "Ripresa del contesto" (spec §4.4): what was left open in this browser. */
function Resume() {
  const lists = useQuery(listsQuery);
  const open = (lists.data ?? []).filter((l) => l.status === "active" && l.checkedCount < l.itemCount).slice(0, 2);
  const proposals = hasDecideHistory();
  if (open.length === 0 && !proposals) return null;
  return (
    <section aria-labelledby="resume-title" className={styles.resume}>
      <h2 id="resume-title" className={styles.resumeTitle}>
        Riprendi da dove eri
      </h2>
      <ul className={styles.resumeList}>
        {proposals ? (
          <li>
            <Link to="/scegli" className={styles.resumeItem}>
              <span className={styles.resumeIcon}>
                <Icon as={Shuffle} />
              </span>
              <span>
                <strong>Le tue proposte</strong>
                <span className={styles.resumeHint}>Torna alle idee che stavi guardando</span>
              </span>
            </Link>
          </li>
        ) : null}
        {open.map((l) => (
          <li key={l.id}>
            <Link to={`/liste/${l.id}`} className={styles.resumeItem}>
              <span className={styles.resumeIcon}>
                <Icon as={ShoppingBasket} />
              </span>
              <span>
                <strong>{l.name}</strong>
                <span className={styles.resumeHint}>
                  {l.itemCount - l.checkedCount === 1 ? "1 cosa da prendere" : `${l.itemCount - l.checkedCount} cose da prendere`}
                </span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function HomePage() {
  return (
    <div className={styles.page}>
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

      <section className={styles.scopri} aria-labelledby="scopri-title">
        <div className={styles.scopriHead}>
          <h2 id="scopri-title" className={styles.scopriTitle}>
            Per stasera
          </h2>
          <p className={styles.scopriHint}>Niente è obbligatorio: più ci dici, più le proposte ti somigliano.</p>
        </div>
        <ContextEditor compact />
        <ButtonLink to="/scegli" variant="secondary" className={styles.cta}>
          Mostra le tre proposte
          <Icon as={ArrowRight} />
        </ButtonLink>
      </section>

      <aside className={styles.side}>
        <Resume />
        <section className={`${styles.together} brand-surface`} aria-labelledby="together-title">
          <h2 id="together-title" className={styles.togetherTitle}>
            Siete in tanti?
          </h2>
          <ul className={styles.togetherList}>
            {TOGETHER.map((t) => (
              <li key={t.title}>
                <Link to={t.to} className={styles.togetherItem}>
                  <Icon as={t.icon} size={24} className={styles.togetherIcon} />
                  <span>
                    <span className={styles.rowTitle}>{t.title}</span>
                    <span className={styles.togetherHint}>{t.hint}</span>
                  </span>
                  <Icon as={ChevronRight} className={styles.chevron} />
                </Link>
              </li>
            ))}
          </ul>
        </section>
      </aside>

      <section className={styles.shortcuts} aria-labelledby="presets-title">
        <h2 id="presets-title" className={styles.sectionTitle}>
          Scorciatoie
        </h2>
        <ul className={styles.presets}>
          {PRESETS.map((p) => (
            <li key={p.title}>
              <Link to={p.to} className={styles.preset}>
                <Icon as={p.icon} size={22} className={styles.presetIcon} />
                <span>
                  <span className={styles.rowTitle}>{p.title}</span>
                  <span className={styles.presetHint}>{p.hint}</span>
                </span>
                <Icon as={ChevronRight} className={styles.chevron} />
              </Link>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
