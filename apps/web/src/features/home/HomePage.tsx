import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { ButtonLink } from "../../components/ui/Button.tsx";
import { listsQuery } from "../../lib/queries.ts";
import { ContextEditor } from "../decide/ContextEditor.tsx";
import { hasDecideHistory } from "../decide/session.ts";
import styles from "./HomePage.module.css";

/** Shortcuts are presets of one search, not separate engines (spec §4.1). */
const PRESETS = [
  { to: "/scegli", title: "Boh, scegli tu", hint: "Tre proposte compatibili, e se non ti piacciono rimescoliamo." },
  { to: "/scegli?preset=svuota-frigo", title: "Ho solo questo", hint: "Parti da quello che hai e accetta pochi ingredienti nuovi." },
  { to: "/scegli?preset=budget", title: "Ho un budget", hint: "Una cifra massima, per tutti o a persona." },
  { to: "/ricette?preset=zero-sbatti", title: "Zero sbatti", hint: "Facile e veloce." },
  { to: "/ricette", title: "Ho voglia di…", hint: "Primi, dolci, Natale, cena in coppia e altro." },
  { to: "/gruppi", title: "Decidiamo insieme", hint: "Una stanza con un link: ognuno vota, vince il piatto che mette d'accordo tutti." },
  { to: "/gruppi?modo=ruota", title: "Ruota della fortuna", hint: "Ognuno mette un piatto, la ruota decide per tutti." },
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
        <h1 id="home-title" className={styles.title}>
          Hai fame. <em>Non hai idee.</em>
        </h1>
        <p className={styles.slogan}>Il difficile non è cucinare. È decidere cosa.</p>
        <ButtonLink to="/scegli" size="large">
          Troviamo qualcosa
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
          Mostra le tre proposte →
        </ButtonLink>
      </section>
      <Resume />
      <section aria-labelledby="presets-title">
        <h2 id="presets-title" className={styles.presetsTitle}>
          Scorciatoie
        </h2>
        <ul className={styles.presets}>
          {PRESETS.map((p) => (
            <li key={p.title}>
              <Link to={p.to} className={styles.preset}>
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
