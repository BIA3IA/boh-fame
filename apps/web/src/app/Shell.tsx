import { useEffect, useState } from "react";
import { Link, Outlet, ScrollRestoration, useLocation } from "react-router";
import { DemoBanner } from "../components/ui/DemoBanner.tsx";
import { LogoMark, Wordmark } from "../components/ui/Logo.tsx";
import { SignInNotice } from "../features/account/AccountUI.tsx";
import { AccountButton, PhoneMenu, SectionNav } from "./HeaderNav.tsx";
import styles from "./Shell.module.css";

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
          <Link to="/privacy">Privacy</Link>
        </p>
      </footer>
      {/* Every new location starts at the top, a `replace` too: a page that keeps its own state
          in the URL (?dosi=, filters, search) passes `preventScrollReset: true`. */}
      <ScrollRestoration />
    </>
  );
}
