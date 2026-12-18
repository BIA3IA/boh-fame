import { useEffect, useId, useRef, useState } from "react";
import { Link, NavLink, Outlet, ScrollRestoration, useLocation } from "react-router";
import { CookingPot, Menu, Refrigerator, ShoppingBasket, Users } from "lucide-react";
import { DemoBanner } from "../components/ui/DemoBanner.tsx";
import { Icon } from "../components/ui/Icon.tsx";
import { LogoMark, Wordmark } from "../components/ui/Logo.tsx";
import { AccountMenuBlock, SignInNotice } from "../features/account/AccountUI.tsx";
import styles from "./Shell.module.css";

const ICONS = { scopri: CookingPot, dispensa: Refrigerator, lista: ShoppingBasket, gruppi: Users, menu: Menu } as const;

function NavIcon({ name, className }: { name: keyof typeof ICONS; className?: string }) {
  return <Icon as={ICONS[name]} size={22} className={className} />;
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
          <LogoMark className={styles.footerMark} size={24} motion="still" />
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
