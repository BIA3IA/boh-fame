import { useEffect, useState } from "react";
import { isRouteErrorResponse, useRouteError } from "react-router";
import { isChunkLoadError, reloadForNewVersion } from "../../lib/new-version.ts";
import { ButtonLink } from "../../components/ui/Button.tsx";
import { PageHeader } from "../../components/ui/Page.tsx";

export function NotFoundPage() {
  return (
    <>
      <PageHeader title="Pagina non trovata" lead="Qui non c'è niente da mangiare. Forse il link è sbagliato o la pagina non esiste più." />
      <ButtonLink to="/">Torna alla home</ButtonLink>
    </>
  );
}

export function RouteError() {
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
  if (isRouteErrorResponse(error) && error.status === 404) return <NotFoundPage />;
  if (newVersion) {
    return (
      <>
        <PageHeader
          title="C'è una versione nuova"
          lead={reloading ? "Ricarico la pagina per aggiornarla…" : "Il sito è stato aggiornato mentre era aperto. Ricarica la pagina per continuare."}
        />
        <ButtonLink to="/">Torna alla home</ButtonLink>
      </>
    );
  }
  return (
    <>
      <PageHeader title="Qualcosa è andato storto" lead="Ricarica la pagina. Se continua, riprova tra poco." />
      <ButtonLink to="/">Torna alla home</ButtonLink>
    </>
  );
}
