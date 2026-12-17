import type { SignInOutcome } from "@boh/contracts";
import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { ACCOUNT_COPY, currentReturnTo, googleStartHref, SIGN_IN_MESSAGES, useAccount, useLogout } from "./account.ts";
import styles from "./Account.module.css";

/** Google's four-colour "G", as its sign-in branding asks for. */
function GoogleMark() {
  return (
    <svg className={styles.mark} viewBox="0 0 48 48" aria-hidden="true" focusable="false">
      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </svg>
  );
}

export function GoogleSignInLink({ returnTo, compact = false }: { returnTo: string; compact?: boolean }) {
  return (
    <a className={`${styles.google} ${compact ? styles.compact : ""}`} href={googleStartHref(returnTo)}>
      <GoogleMark />
      <span>Accedi con Google</span>
    </a>
  );
}

/**
 * Logout whose button disappears with it: once the sign-in offer is back,
 * keyboard focus moves to it instead of falling to the page start.
 */
function useLogoutWithFocus(status: ReturnType<typeof useAccount>["status"]) {
  const logout = useLogout();
  const ref = useRef<HTMLElement & HTMLDivElement>(null);
  const refocus = useRef(false);
  useEffect(() => {
    if (!refocus.current || status === "signed-in" || status === "loading") return;
    refocus.current = false;
    ref.current?.querySelector<HTMLElement>("a")?.focus();
  }, [status]);
  const run = () => {
    refocus.current = true;
    logout.mutate(undefined, { onError: () => (refocus.current = false) });
  };
  return { ref, run, pending: logout.isPending, failed: logout.isError };
}

function initialOf(email: string | null): string {
  return (email?.trim()[0] ?? "✓").toUpperCase();
}

function Who({ email }: { email: string | null }) {
  return (
    <div className={styles.who}>
      <span className={styles.avatar} aria-hidden="true">
        {initialOf(email)}
      </span>
      <span className={styles.whoText}>
        <span className={styles.whoLabel}>Accesso come</span>
        <span className={styles.email}>{email ?? "account Google"}</span>
      </span>
    </div>
  );
}

/** Settings: the full account card. */
export function AccountPanel() {
  const account = useAccount();
  const location = useLocation();
  const logout = useLogoutWithFocus(account.status);

  if (account.status === "loading") return <div ref={logout.ref} className={styles.panel} aria-busy="true" />;

  if (account.status === "signed-in") {
    return (
      <section ref={logout.ref} className={styles.panel} aria-labelledby="account-title">
        <h2 id="account-title" className={styles.panelTitle}>
          Il tuo account
        </h2>
        <Who email={account.email} />
        <p className={styles.explain}>
          Dispense, preferiti e ricette sono legati al tuo account Google: li ritrovi su ogni dispositivo in cui accedi.
        </p>
        <div className={styles.row}>
          <button type="button" className={styles.logout} disabled={logout.pending} onClick={logout.run}>
            {logout.pending ? "Esco…" : "Esci"}
          </button>
          <span className={styles.small}>Esci solo da questo browser: i tuoi dati restano nell'account.</span>
        </div>
        {logout.failed ? (
          <p className={styles.errorLine} role="alert">
            Non siamo riusciti a farti uscire. Riprova tra poco.
          </p>
        ) : null}
      </section>
    );
  }

  if (account.status === "unavailable") {
    return (
      <section ref={logout.ref} className={styles.panel} aria-labelledby="account-title">
        <h2 id="account-title" className={styles.panelTitle}>
          Accesso
        </h2>
        <p className={styles.unavailable}>{ACCOUNT_COPY.unavailable}</p>
      </section>
    );
  }

  return (
    <section ref={logout.ref} className={styles.panel} aria-labelledby="account-title">
      <h2 id="account-title" className={styles.panelTitle}>
        Accesso
      </h2>
      <p className={styles.explain}>{ACCOUNT_COPY.explain}</p>
      <GoogleSignInLink returnTo={currentReturnTo(location)} />
      <p className={styles.small}>
        {account.hasGuestData
          ? "Le dispense e i preferiti che hai salvato come ospite passano al tuo account."
          : "Teniamo solo l'indirizzo email per mostrarti con chi sei entrato. Nessuna password, nessun post."}
      </p>
    </section>
  );
}

/** The header's "Altro" menu: a compact version on top of the links. */
export function AccountMenuBlock() {
  const account = useAccount();
  const location = useLocation();
  const logout = useLogoutWithFocus(account.status);

  if (account.status === "loading") return <div ref={logout.ref} />;
  if (account.status === "signed-in") {
    return (
      <div ref={logout.ref} className={styles.menuBlock}>
        <Who email={account.email} />
        <button type="button" className={styles.menuLogout} disabled={logout.pending} onClick={logout.run}>
          {logout.pending ? "Esco…" : "Esci"}
        </button>
      </div>
    );
  }
  if (account.status === "unavailable") {
    return (
      <div ref={logout.ref} className={styles.menuBlock}>
        <p className={styles.menuHint}>Accesso con Google non attivo: sei ospite su questo browser.</p>
      </div>
    );
  }
  return (
    <div ref={logout.ref} className={styles.menuBlock}>
      <GoogleSignInLink returnTo={currentReturnTo(location)} compact />
      <p className={styles.menuHint}>Ritrovi le tue cose su ogni dispositivo.</p>
    </div>
  );
}

/**
 * Turns `?accesso=<outcome>` (set by the API after the Google round trip)
 * into a message, then removes it from the address so a reload does not repeat it.
 */
export function SignInNotice() {
  const location = useLocation();
  const navigate = useNavigate();
  const [outcome, setOutcome] = useState<SignInOutcome | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const raw = new URLSearchParams(location.search).get("accesso");
    if (raw === null) return;
    // Checked against the message table, not the Zod schema: the shell stays free of
    // the contracts bundle (M6 bundle split).
    setOutcome(Object.hasOwn(SIGN_IN_MESSAGES, raw) ? (raw as SignInOutcome) : "errore");
    const rest = new URLSearchParams(location.search);
    rest.delete("accesso");
    const search = rest.toString();
    void navigate({ pathname: location.pathname, search: search ? `?${search}` : "", hash: location.hash }, { replace: true });
  }, [location, navigate]);

  useEffect(() => {
    if (outcome) ref.current?.focus({ preventScroll: true });
  }, [outcome]);

  if (!outcome) return null;
  const message = SIGN_IN_MESSAGES[outcome];
  return (
    <div
      ref={ref}
      tabIndex={-1}
      className={`${styles.notice} ${styles[message.tone]}`}
      role={message.tone === "error" ? "alert" : "status"}
    >
      <span className={styles.noticeIcon} aria-hidden="true">
        {message.tone === "success" ? "✓" : message.tone === "error" ? "!" : "i"}
      </span>
      <p className={styles.noticeText}>{message.text}</p>
      <button type="button" className={styles.noticeClose} onClick={() => setOutcome(null)} aria-label="Chiudi il messaggio">
        ×
      </button>
    </div>
  );
}
