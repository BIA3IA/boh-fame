import { useEffect, useId, useRef, useState } from "react";
import { Link, NavLink, Outlet, ScrollRestoration, useLocation } from "react-router";
import { DemoBanner } from "../components/ui/DemoBanner.tsx";
import { LogoMark, Wordmark } from "../components/ui/Logo.tsx";
import { AccountMenuBlock, SignInNotice } from "../features/account/AccountUI.tsx";
import styles from "./Shell.module.css";

/** Line icons for the primary destinations (24 px grid, drawn with currentColor). */
const ICONS = {
  scopri: (
    <>
      <path d="M12 3.5l1.9 4.6 4.6 1.9-4.6 1.9L12 16.5l-1.9-4.6L5.5 10l4.6-1.9z" />
      <path d="M18.5 15.5l.8 1.9 1.9.8-1.9.8-.8 1.9-.8-1.9-1.9-.8 1.9-.8z" />
    </>
  ),
  dispensa: (
    <>
      <path d="M7 6.5h10" />
      <path d="M8 3.5h8v3H8z" />
      <path d="M6.5 9.5c0-1.7 1.3-3 3-3h5c1.7 0 3 1.3 3 3v8a3 3 0 0 1-3 3h-5a3 3 0 0 1-3-3z" />
      <path d="M9.5 12.5h5" />
    </>
  ),
  lista: (
    <>
      <path d="M9.5 7h10M9.5 12h10M9.5 17h10" />
      <path d="M4.5 7l1 1 2-2M4.5 12l1 1 2-2" />
      <circle cx="6" cy="17" r="1" />
    </>
  ),
  gruppi: (
    <>
      <circle cx="9" cy="8.5" r="3" />
      <path d="M3.5 19c.6-3 2.8-5 5.5-5s4.9 2 5.5 5" />
      <circle cx="16.5" cy="9.5" r="2.5" />
      <path d="M15.5 14.2c2.6-.4 4.6 1.4 5 4.3" />
    </>
  ),
  menu: <path d="M4 7h16M4 12h16M4 17h10" />,
} as const;

function NavIcon({ name, className }: { name: keyof typeof ICONS; className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      width="24"
      height="24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {ICONS[name]}
    </svg>
  );
}

/** Primary destinations (spec §4.4): bottom bar on mobile, top bar on desktop. */
const PRIMARY = [
  { to: "/", label: "Scopri", icon: "scopri", end: true },
  { to: "/dispense", label: "Dispensa", icon: "dispensa", end: false },
  { to: "/liste", label: "Lista", icon: "lista", end: false },
  { to: "/gruppi", label: "Gruppi", icon: "gruppi", end: false },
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
        <NavIcon name="menu" className={styles.menuIcon} />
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
          <Link to="/" className={styles.brand} aria-label="Boh, fame. — home">
            <LogoMark />
            <Wordmark />
          </Link>
          <nav className={styles.topNav} aria-label="Principale">
            {PRIMARY.map((item) => (
              <NavLink key={item.to} to={item.to} end={item.end} className={styles.navLink}>
                <NavIcon name={item.icon} className={styles.navIcon} />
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
        <p className={styles.footerTag}>
          <LogoMark className={styles.footerMark} />
          <span>Il difficile non è cucinare. È decidere cosa.</span>
        </p>
        <p className={styles.footerLinks}>
          <Link to="/fonti">Fonti</Link>
          <span aria-hidden="true">·</span>
          <Link to="/privacy">Privacy</Link>
        </p>
      </footer>
      <nav className={styles.bottomNav} aria-label="Principale (mobile)">
        {PRIMARY.map((item) => (
          <NavLink key={item.to} to={item.to} end={item.end} className={styles.bottomLink}>
            <span className={styles.iconPill}>
              <NavIcon name={item.icon} />
            </span>
            {item.label}
          </NavLink>
        ))}
      </nav>
      <ScrollRestoration />
    </>
  );
}
