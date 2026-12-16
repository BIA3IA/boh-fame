import { Link } from "react-router";
import { ButtonLink } from "../../components/ui/Button.tsx";
import styles from "./HomePage.module.css";

/** Shortcuts are presets of one search, not separate engines (spec §4.1). */
const PRESETS = [
  { to: "/scegli", title: "Boh, scegli tu", hint: "Tre proposte compatibili, e se non ti piacciono rimescoliamo." },
  { to: "/dispense", title: "Ho solo questo", hint: "Parti da quello che hai e accetta pochi ingredienti nuovi." },
  { to: "/scegli?preset=budget", title: "Ho un budget", hint: "Una cifra massima, per tutti o a persona." },
  { to: "/ricette?preset=zero-sbatti", title: "Zero sbatti", hint: "Facile e veloce." },
  { to: "/ricette", title: "Ho voglia di…", hint: "Primi, dolci, Natale, cena in coppia e altro." },
  { to: "/gruppi", title: "Decidiamo insieme", hint: "Una stanza con un link: ognuno vota, l'host sceglie." },
] as const;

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
      <section aria-labelledby="presets-title">
        <h2 id="presets-title" className="visually-hidden">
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
