import { useEffect, useId, useRef, useState } from "react";
import { Link, NavLink, Outlet, ScrollRestoration, useLocation } from "react-router";
import { DemoBanner } from "../components/ui/DemoBanner.tsx";
import { AccountMenuBlock, SignInNotice } from "../features/account/AccountUI.tsx";
import styles from "./Shell.module.css";

/** Primary destinations (spec §4.4): bottom bar on mobile, top bar on desktop. */
const PRIMARY = [
  { to: "/", label: "Scopri", icon: "✦", end: true },
  { to: "/dispense", label: "Dispensa", icon: "◫", end: false },
  { to: "/liste", label: "Lista", icon: "☰", end: false },
  { to: "/gruppi", label: "Gruppi", icon: "◎", end: false },
] as const;

const SECONDARY = [
  { to: "/ricette", label: "Ricette" },
  { to: "/preferiti", label: "Preferiti" },
  { to: "/storico", label: "Storico" },
  { to: "/importa", label: "Importa ricette" },
  { to: "/negozi", label: "Negozio e prezzi" },
  { to: "/impostazioni", label: "Impostazioni" },
  { to: "/fonti", label: "Fonti e limiti dei prezzi" },
  { to: "/privacy", label: "Privacy" },
] as const;

function MoreMenu() {
  const [open, setOpen] = useState(false);
  const id = useId();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const location = useLocation();

  useEffect(() => setOpen(false), [location.pathname]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        buttonRef.current?.focus();
      }
    };
    const onClick = (e: MouseEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onClick);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onClick);
    };
  }, [open]);

  return (
    <div className={styles.menuWrap} ref={wrapRef}>
      <button ref={buttonRef} className={styles.menuButton} aria-expanded={open} aria-controls={id} onClick={() => setOpen((v) => !v)}>
        Altro
      </button>
      {open ? (
        <div id={id} className={styles.menu}>
          <AccountMenuBlock />
          <ul className={styles.menuList}>
            {SECONDARY.map((item) => (
              <li key={item.to}>
                <NavLink to={item.to}>{item.label}</NavLink>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

export function Shell() {
  return (
    <>
      <a href="#contenuto" className={styles.skip}>
        Vai al contenuto
      </a>
      <DemoBanner />
      <header className={styles.header}>
        <div className={styles.headerInner}>
          <Link to="/" className={styles.wordmark} aria-label="Boh, fame. — home">
            boh<span>,</span> fame.
          </Link>
          <nav className={styles.topNav} aria-label="Principale">
            {PRIMARY.map((item) => (
              <NavLink key={item.to} to={item.to} end={item.end} className={styles.navLink}>
                {item.label}
              </NavLink>
            ))}
          </nav>
          <div className={styles.spacer} />
          <MoreMenu />
        </div>
      </header>
      <main id="contenuto" className={styles.main}>
        <SignInNotice />
        <Outlet />
      </main>
      <footer className={styles.footer}>
        <p>
          Boh, fame. — Il difficile non è cucinare. È decidere cosa. · <Link to="/fonti">Fonti</Link> ·{" "}
          <Link to="/privacy">Privacy</Link>
        </p>
      </footer>
      <nav className={styles.bottomNav} aria-label="Principale (mobile)">
        {PRIMARY.map((item) => (
          <NavLink key={item.to} to={item.to} end={item.end} className={styles.bottomLink}>
            <span className={styles.icon} aria-hidden="true">
              {item.icon}
            </span>
            {item.label}
          </NavLink>
        ))}
      </nav>
      <ScrollRestoration />
    </>
  );
}
