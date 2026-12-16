import { ButtonLink } from "../../components/ui/Button.tsx";
import { Card, PageHeader } from "../../components/ui/Page.tsx";
import f from "../forms.module.css";

export function ImportPage() {
  return (
    <>
      <PageHeader title="Aggiungi ricette" lead="Scrivi una tua ricetta oppure, presto, incolla dei link." />
      <ul className={f.list}>
        <Card as="li">
          <p className={f.rowTitle}>Scrivila tu</p>
          <p className={f.hint}>Titolo, dosi, ingredienti e passaggi. La vedi solo tu.</p>
          <ButtonLink to="/ricette/nuova">Nuova ricetta</ButtonLink>
        </Card>
        <Card as="li">
          <p className={f.rowTitle}>Importa da un link</p>
          <p className={f.hint}>
            Arriva con la milestone M2: solo dai siti verificati nella pagina Fonti. Le ricette importate restano private e mostrano sempre il
            link all'originale.
          </p>
        </Card>
      </ul>
    </>
  );
}
