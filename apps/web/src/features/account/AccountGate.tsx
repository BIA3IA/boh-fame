import { type ReactNode, useId } from "react";
import { useLocation } from "react-router";
import { EmptyArt, type EmptyArtKind } from "../../components/ui/EmptyArt.tsx";
import { LogoMark } from "../../components/ui/Logo.tsx";
import { PageHeader, Reading } from "../../components/ui/Page.tsx";
import { Loading } from "../../components/ui/Status.tsx";
import { ACCOUNT_COPY, currentReturnTo, signInHref, useAccess, useAccount, useProviderName } from "./account.ts";
import { SignInLink } from "./AccountUI.tsx";
import styles from "./Account.module.css";

/**
 * What a guest sees instead of an account-only feature (docs/decisions.md,
 * «Cosa serve l'account»): a title, one sentence on what an account gives and
 * the sign-in link back to this page. Calm on purpose: no orange, the page
 * keeps its one main action. The full panel stands in for an empty page, so it
 * has the page's moving drawing in the middle, like the empty states (`art`; the
 * logo when the page has none). `compact` is the version that sits inside an
 * open page, next to the feature it replaces.
 */
export function SignInPanel({
  title,
  art,
  children,
  compact = false,
}: {
  title: string;
  art?: EmptyArtKind | null;
  children: ReactNode;
  compact?: boolean;
}) {
  const account = useAccount();
  const location = useLocation();
  const name = useProviderName();
  const id = useId();
  const Heading = compact ? "h3" : "h2";
  return (
    <section className={compact ? styles.gateCompact : styles.gate} aria-labelledby={id}>
      {compact ? null : art ? <EmptyArt kind={art} /> : <LogoMark size={72} />}
      <Heading id={id} className={compact ? styles.gateTitleCompact : styles.panelTitle}>
        {title}
      </Heading>
      <p className={styles.explain}>{children}</p>
      {account.status === "unavailable" ? (
        <p className={styles.unavailable}>{ACCOUNT_COPY.notActive(name)}</p>
      ) : account.status === "loading" ? null : (
        <>
          <SignInLink returnTo={currentReturnTo(location)} />
          {account.status === "signed-out" && account.hasGuestData ? <p className={styles.small}>{ACCOUNT_COPY.recover}</p> : null}
        </>
      )}
    </section>
  );
}

/**
 * One line in place of a small control (a pantry picker, a form toggle): what
 * an account adds, with the sign-in as a plain link when sign-in is active.
 */
export function SignInHint({ children }: { children: ReactNode }) {
  const account = useAccount();
  const location = useLocation();
  const name = useProviderName();
  return (
    <p className={styles.hint}>
      {children}
      {account.status === "signed-out" ? (
        <>
          {" "}
          <a href={signInHref(currentReturnTo(location))}>Accedi con {name}</a>
        </>
      ) : null}
    </p>
  );
}

/**
 * A whole page that needs an account: its own content for accounts, the page
 * title and the sign-in panel for everybody else. The content is not mounted
 * for guests, so its queries never run.
 */
export function AccountOnly({
  title,
  lead,
  gate,
  children,
}: {
  title: string;
  lead?: string;
  gate: Gate;
  children: ReactNode;
}) {
  const access = useAccess();
  if (access === "loading") return <Loading />;
  if (access === "account") return <>{children}</>;
  return (
    <Reading>
      <PageHeader title={title} lead={lead} />
      <SignInPanel title={gate.title} art={gate.art}>
        {gate.text}
      </SignInPanel>
    </Reading>
  );
}

/** One sentence per account-only area, shared by pages and inline prompts, and its drawing. */
type Gate = { title: string; text: string; art: EmptyArtKind | null };
export const GATES = {
  pantries: {
    title: "Le dispense sono per chi ha un account",
    text: "Con un account tieni nota di quello che hai in casa: proposte, costi e liste della spesa ne tengono conto, su ogni tuo dispositivo.",
    art: "pantry",
  },
  foods: {
    title: "I tuoi alimenti sono per chi ha un account",
    text: "Con un account ritrovi gli alimenti che hai aggiunto tu e unisci quelli che hai messo due volte.",
    art: "pantry",
  },
  lists: {
    title: "Le liste della spesa sono per chi ha un account",
    text: "Con un account crei le liste dalle ricette, le spunti mentre fai la spesa e le ritrovi su ogni dispositivo. Nei gruppi la lista condivisa funziona anche senza.",
    art: "list",
  },
  favorites: {
    title: "I preferiti sono per chi ha un account",
    text: "Con un account salvi le ricette che vuoi rifare e le ritrovi su ogni tuo dispositivo.",
    art: "favorites",
  },
  history: {
    title: "Lo storico è per chi ha un account",
    text: "Con un account, «Sì, ho cucinato» salva la ricetta qui con il tuo giudizio e scala le dosi dalla dispensa.",
    art: "history",
  },
  recipes: {
    title: "Le tue ricette sono per chi ha un account",
    text: "Con un account scrivi le tue ricette, private finché non decidi altrimenti, o ne importi una da un link e la metti nel catalogo per tutti. Le ritrovi su ogni dispositivo.",
    art: null,
  },
  dietary: {
    title: "Allergie e cibi da evitare sono per chi ha un account",
    text: "Per salvarle serve un account. Poi le ricette che le contengono non te le proponiamo in «Boh, scegli tu», nei gruppi e nella ruota, e nel catalogo hanno un avviso.",
    art: null,
  },
  aiKey: {
    title: "La chiave AI è per chi ha un account",
    text: "Serve per importare le ricette dai video TikTok e per leggere le pagine dove da soli troviamo solo titolo e foto. Per salvarla qui serve prima un account.",
    art: null,
  },
  calendar: {
    title: "Il calendario è per chi ha un account",
    text: "Con un account metti le ricette nei giorni della settimana, con le persone e una nota, e ritrovi il calendario su ogni tuo dispositivo.",
    art: "history",
  },
  houses: {
    title: "Le case sono per chi ha un account",
    text: "Con un account condividi dispense, liste della spesa e calendario con chi vive con te, e le liste le spuntate insieme al supermercato. Per scegliere una cena con gli amici basta un gruppo, anche senza account.",
    art: null,
  },
  stores: {
    title: "Negozi e prezzi tuoi sono per chi ha un account",
    text: "Con un account trovi i supermercati vicini a te, o aggiungi il negozio dove fai la spesa, e inserisci i prezzi che leggi sullo scaffale. I negozi pubblici li usano tutti.",
    art: "store",
  },
} satisfies Record<string, Gate>;
