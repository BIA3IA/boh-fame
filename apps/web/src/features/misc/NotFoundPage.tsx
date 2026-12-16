import { isRouteErrorResponse, useRouteError } from "react-router";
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
  if (isRouteErrorResponse(error) && error.status === 404) return <NotFoundPage />;
  return (
    <>
      <PageHeader title="Qualcosa è andato storto" lead="Ricarica la pagina. Se continua, riprova tra poco." />
      <ButtonLink to="/">Torna alla home</ButtonLink>
    </>
  );
}
