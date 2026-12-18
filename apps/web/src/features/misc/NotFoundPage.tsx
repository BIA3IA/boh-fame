import { type ReactNode, useEffect, useState } from "react";
import { isRouteErrorResponse, useRouteError } from "react-router";
import { isChunkLoadError, reloadForNewVersion } from "../../lib/new-version.ts";
import { ButtonLink } from "../../components/ui/Button.tsx";
import { PageHeader, Reading } from "../../components/ui/Page.tsx";
import { LogoMark } from "../../components/ui/Logo.tsx";
import styles from "./misc.module.css";

export function NotFoundPage() {
  return (
    <Reading>
      <LogoMark className={styles.mark} size={120} />
      <PageHeader title="Pagina non trovata" lead="Qui non c'è niente da mangiare. Forse il link è sbagliato o la pagina non esiste più." />
      <div className={styles.actions}>
        <ButtonLink to="/">Torna alla home</ButtonLink>
        <ButtonLink to="/ricette" variant="secondary">
          Sfoglia le ricette
        </ButtonLink>
      </div>
    </Reading>
  );
}

export function RouteError({ bare = false }: { bare?: boolean }) {
  const error = useRouteError();
  const newVersion = isChunkLoadError(error);
  const [reloading, setReloading] = useState(false);
  useEffect(() => {
    let storage: Storage | null = null;
    try {
      storage = window.sessionStorage;
    } catch {
      storage = null;
    }
    if (reloadForNewVersion(error, { storage, reload: () => window.location.reload(), now: Date.now() })) setReloading(true);
  }, [error]);
  let content: ReactNode;
  if (isRouteErrorResponse(error) && error.status === 404) content = <NotFoundPage />;
  else if (newVersion)
    content = (
      <Reading>
        <PageHeader
          title="C'è una versione nuova"
          lead={reloading ? "Ricarico la pagina per aggiornarla…" : "Il sito è stato aggiornato mentre era aperto. Ricarica la pagina per continuare."}
        />
        <ButtonLink to="/">Torna alla home</ButtonLink>
      </Reading>
    );
  else
    content = (
      <Reading>
        <PageHeader title="Qualcosa è andato storto" lead="Ricarica la pagina. Se continua, riprova tra poco." />
        <ButtonLink to="/">Torna alla home</ButtonLink>
      </Reading>
    );
  return bare ? <div className={styles.bare}>{content}</div> : content;
}
