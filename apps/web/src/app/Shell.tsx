import { useEffect, useState } from "react";
import { Link, NavLink, Outlet, ScrollRestoration, useLocation } from "react-router";
import { CookingPot, Refrigerator, ShoppingBasket, Users } from "lucide-react";
import { DemoBanner } from "../components/ui/DemoBanner.tsx";
import { Icon } from "../components/ui/Icon.tsx";
import { BrandText, LogoMark, Wordmark } from "../components/ui/Logo.tsx";
import { SignInNotice } from "../features/account/AccountUI.tsx";
import { AccountButton, opensInPlace, PhoneMenu, SectionNav } from "./HeaderNav.tsx";
import styles from "./Shell.module.css";

const ICONS = { scopri: CookingPot, dispensa: Refrigerator, lista: ShoppingBasket, gruppi: Users } as const;

function NavIcon({ name, className }: { name: keyof typeof ICONS; className?: string }) {
  return <Icon as={ICONS[name]} size={22} className={className} />;
}

/**
 * The phone's bottom bar (spec §4.4). The header has the sections instead (HeaderNav.tsx).
 * Each label starts with «Boh,» like the menu and the page titles (issue #35).
 */
const PRIMARY = [
  { to: "/", label: "Boh, scopri", icon: "scopri", end: true },
  { to: "/dispense", label: "Boh, dispensa", icon: "dispensa", end: false },
  { to: "/liste", label: "Boh, lista", icon: "lista", end: false },
  { to: "/gruppi", label: "Boh, gruppi", icon: "gruppi", end: false },
] as const;

export function Shell() {
  // One header panel open at a time: a section, the phone menu or the account.
  const [open, setOpen] = useState<string | null>(null);
  const location = useLocation();
  // Any navigation closes it, even a link to the page already open (same path, new key).
  useEffect(() => setOpen(null), [location.key]);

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
          <SectionNav open={open} onOpenChange={setOpen} />
          <div className={styles.spacer} />
          <PhoneMenu open={open} onOpenChange={setOpen} />
          <AccountButton open={open} onOpenChange={setOpen} />
        </div>
      </header>
      <main id="contenuto" className={styles.main}>
        <SignInNotice />
        <Outlet />
      </main>
      <footer className={styles.footer}>
        <p className={styles.footerTag}>
          <LogoMark size={28} motion="still" />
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
          <NavLink key={item.to} to={item.to} replace={opensInPlace(item.to, location.pathname)} end={item.end} className={styles.bottomLink}>
            <span className={styles.iconPill}>
              <NavIcon name={item.icon} />
            </span>
            <span className={styles.bottomLabel}>
              <BrandText text={item.label} />
            </span>
          </NavLink>
        ))}
      </nav>
      {/* Every new location starts at the top, a `replace` too: a page that keeps its own state
          in the URL (?dosi=, filters, search) passes `preventScrollReset: true`. */}
      <ScrollRestoration />
    </>
  );
}
