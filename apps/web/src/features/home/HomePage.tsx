import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { ButtonLink } from "../../components/ui/Button.tsx";
import { listsQuery } from "../../lib/queries.ts";
import { ContextEditor } from "../decide/ContextEditor.tsx";
import { hasDecideHistory } from "../decide/session.ts";
import styles from "./HomePage.module.css";

/** Shortcuts are presets of one search, not separate engines (spec §4.1). */
const PRESETS = [
  { to: "/scegli", title: "Boh, scegli tu", hint: "Tre idee per te. Non ti convincono? Rimescoliamo.", icon: "🎲", tone: "primary" },
  { to: "/scegli?preset=svuota-frigo", title: "Ho solo questo", hint: "Parti da quello che hai in casa.", icon: "🧺", tone: "accent" },
  { to: "/scegli?preset=budget", title: "Ho un budget", hint: "Una cifra massima, in tutto o a testa.", icon: "💶", tone: "accent" },
  { to: "/ricette?preset=zero-sbatti", title: "Zero sbatti", hint: "Facile e veloce.", icon: "⚡", tone: "primary" },
  { to: "/ricette", title: "Ho voglia di…", hint: "Primi, dolci, Natale, cena in coppia…", icon: "🍝", tone: "primary" },
  { to: "/gruppi", title: "Decidiamo insieme", hint: "Un link per tutti: ognuno vota, vince chi mette d'accordo.", icon: "🗳️", tone: "accent" },
  { to: "/gruppi?modo=ruota", title: "Ruota della fortuna", hint: "Ognuno mette un piatto, la ruota decide.", icon: "🎡", tone: "primary" },
] as const;

/** A steaming bowl whose steam asks the question: decorative, brand colours only. */
function HeroArt() {
  return (
    <svg className={styles.heroArt} viewBox="0 0 200 180" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id="home-bowl" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#ffb98f" />
          <stop offset="1" stopColor="#ff7f3f" />
        </linearGradient>
        <radialGradient id="home-glow">
          <stop offset="0" stopColor="#b99af5" stopOpacity="0.55" />
          <stop offset="1" stopColor="#b99af5" stopOpacity="0" />
        </radialGradient>
      </defs>
      <circle cx="100" cy="96" r="88" fill="url(#home-glow)" />
      <g className={styles.steam} fill="none" strokeLinecap="round">
        <path d="M80 70c-8-10 8-16 0-28" strokeWidth="5" />
        <path d="M120 70c-8-10 8-16 0-28" strokeWidth="5" />
        <path d="M89 36a11 11 0 1 1 15.6 10c-3 1.5-4.6 3.8-4.6 7v2.5" strokeWidth="7" className={styles.steamMark} />
      </g>
      <circle cx="100" cy="68" r="4.5" className={styles.steamDot} />
      <path d="M38 92h124c0 34-28 58-62 58S38 126 38 92Z" fill="url(#home-bowl)" />
      <rect x="34" y="86" width="132" height="12" rx="6" fill="#ffd2b5" />
      <path d="M78 150h44l-4 10H82Z" fill="#e8692c" />
      <circle cx="60" cy="112" r="5" fill="#fff6ea" opacity="0.55" />
    </svg>
  );
}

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
              <span className={styles.resumeIcon} aria-hidden="true">
                ✦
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
              <span className={styles.resumeIcon} aria-hidden="true">
                ☰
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
    <>
      <section className={styles.hero} aria-labelledby="home-title">
        <div className={styles.heroText}>
          <h1 id="home-title" className={styles.title}>
            Hai fame. <em>Non hai idee.</em>
          </h1>
          <p className={styles.slogan}>Il difficile non è cucinare. È decidere cosa.</p>
          <ButtonLink to="/scegli" size="large" variant="accent" className={styles.heroCta}>
            Troviamo qualcosa
            <span aria-hidden="true" className={styles.ctaArrow}>
              →
            </span>
          </ButtonLink>
        </div>
        <HeroArt />
      </section>
      <div className={styles.duo}>
        <section className={styles.scopri} aria-labelledby="scopri-title">
          <div className={styles.scopriHead}>
            <h2 id="scopri-title" className={styles.scopriTitle}>
              Per stasera
            </h2>
            <p className={styles.scopriHint}>Niente è obbligatorio: più ci dici, più le proposte ti somigliano.</p>
          </div>
          <ContextEditor compact />
          <ButtonLink to="/scegli" variant="secondary" className={styles.cta}>
            Mostra le tre proposte →
          </ButtonLink>
        </section>
        <Resume />
      </div>
      <section aria-labelledby="presets-title">
        <h2 id="presets-title" className={styles.presetsTitle}>
          Scorciatoie
        </h2>
        <ul className={styles.presets}>
          {PRESETS.map((p) => (
            <li key={p.title}>
              <Link to={p.to} className={styles.preset} data-tone={p.tone}>
                <span className={styles.presetIcon} aria-hidden="true">
                  {p.icon}
                </span>
                <span className={styles.presetTitle}>{p.title}</span>
                <span className={styles.presetHint}>{p.hint}</span>
              </Link>
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}
