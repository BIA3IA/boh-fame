import type { SignInOutcome } from "@boh/contracts";
import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { KeyRound, X } from "lucide-react";
import { Icon } from "../../components/ui/Icon.tsx";
import { ACCOUNT_COPY, currentReturnTo, SIGN_IN_MESSAGES, signInHref, useAccount, useLogout, useProviderName } from "./account.ts";
import styles from "./Account.module.css";

/** "Accedi con PocketID": a neutral control with a key, since PocketID signs in with a passkey. */
export function SignInLink({ returnTo, compact = false }: { returnTo: string; compact?: boolean }) {
  const name = useProviderName();
  return (
    <a className={`${styles.signIn} ${compact ? styles.compact : ""}`} href={signInHref(returnTo)}>
      <Icon as={KeyRound} className={styles.mark} />
      <span>Accedi con {name}</span>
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
  const name = useProviderName();
  return (
    <div className={styles.who}>
      <span className={styles.avatar} aria-hidden="true">
        {initialOf(email)}
      </span>
      <span className={styles.whoText}>
        <span className={styles.whoLabel}>Accesso come</span>
        <span className={styles.email}>{email ?? `account ${name}`}</span>
      </span>
    </div>
  );
}

/** Settings: the full account card. */
export function AccountPanel() {
  const account = useAccount();
  const location = useLocation();
  const logout = useLogoutWithFocus(account.status);
  const name = useProviderName();

  if (account.status === "loading") return <div ref={logout.ref} className={styles.panel} aria-busy="true" />;

  if (account.status === "signed-in") {
    return (
      <section ref={logout.ref} className={styles.panel} aria-labelledby="account-title">
        <h2 id="account-title" className={styles.panelTitle}>
          Il tuo account
        </h2>
        <Who email={account.email} />
        <p className={styles.explain}>
          Dispense, preferiti e ricette sono legati al tuo account {name}: li ritrovi su ogni dispositivo in cui accedi.
        </p>
        <div className={styles.row}>
          <button type="button" className={`${styles.logout} fill-narrow`} disabled={logout.pending} onClick={logout.run}>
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
        <p className={styles.unavailable}>{ACCOUNT_COPY.unavailable(name)}</p>
      </section>
    );
  }

  return (
    <section ref={logout.ref} className={styles.panel} aria-labelledby="account-title">
      <h2 id="account-title" className={styles.panelTitle}>
        Accesso
      </h2>
      <p className={styles.explain}>{ACCOUNT_COPY.explain}</p>
      <SignInLink returnTo={currentReturnTo(location)} />
      <p className={styles.small}>
        {account.hasGuestData
          ? ACCOUNT_COPY.recover
          : "Teniamo solo l'indirizzo email per mostrarti con chi sei entrato. Nessuna password, nessun post."}
      </p>
    </section>
  );
}

/** The header's account menu (the person icon): a compact version on top of the links. */
export function AccountMenuBlock() {
  const account = useAccount();
  const location = useLocation();
  const logout = useLogoutWithFocus(account.status);
  const name = useProviderName();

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
        <p className={styles.menuHint}>Accesso con {name} non attivo: sei ospite su questo browser.</p>
      </div>
    );
  }
  return (
    <div ref={logout.ref} className={styles.menuBlock}>
      <SignInLink returnTo={currentReturnTo(location)} compact />
      <p className={styles.menuHint}>Ritrovi le tue cose su ogni dispositivo.</p>
    </div>
  );
}

/**
 * Turns `?accesso=<outcome>` (set by the API after the provider round trip)
 * into a message, then removes it from the address so a reload does not repeat it.
 */
export function SignInNotice() {
  const location = useLocation();
  const navigate = useNavigate();
  const [outcome, setOutcome] = useState<SignInOutcome | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const name = useProviderName();

  useEffect(() => {
    const raw = new URLSearchParams(location.search).get("accesso");
    if (raw === null) return;
    // Checked against the message table, not the Zod schema: the shell stays free of
    // the contracts bundle (M6 bundle split).
    setOutcome(Object.hasOwn(SIGN_IN_MESSAGES, raw) ? (raw as SignInOutcome) : "errore");
    const rest = new URLSearchParams(location.search);
    rest.delete("accesso");
    const search = rest.toString();
    void navigate({ pathname: location.pathname, search: search ? `?${search}` : "", hash: location.hash }, { replace: true, preventScrollReset: true });
  }, [location, navigate]);

  useEffect(() => {
    if (outcome) ref.current?.focus({ preventScroll: true });
  }, [outcome]);

  const message = outcome ? SIGN_IN_MESSAGES[outcome] : null;
  if (!message) return null;
  return (
    <div
      ref={ref}
      tabIndex={-1}
      className={`${styles.notice} ${styles[message.tone]}`}
      role={message.tone === "error" ? "alert" : "status"}
    >
      <span className={styles.noticeIcon} aria-hidden="true">
        {message.tone === "error" ? "!" : "i"}
      </span>
      <p className={styles.noticeText}>{message.text(name)}</p>
      <button type="button" className={styles.noticeClose} onClick={() => setOutcome(null)} aria-label="Chiudi il messaggio">
        <Icon as={X} />
      </button>
    </div>
  );
}
