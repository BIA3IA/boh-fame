import { Link } from "react-router";
import { PageHeader } from "../../components/ui/Page.tsx";

export function PrivacyPage() {
  return (
    <>
      <PageHeader title="Privacy" lead="Cosa teniamo, perché e per quanto." />
      <section>
        <h2>Senza account</h2>
        <p>
          Puoi usare Boh, fame. senza registrarti. Quando salvi qualcosa creiamo una sessione ospite: un cookie tecnico, valido in
          questo browser, collegato ai tuoi dati sul servizio. Non ti chiediamo nome, email, indirizzo o numero di tessera.
        </p>
        <p>
          Se cancelli i cookie potresti perdere l'accesso ai tuoi dati. Dopo 90 giorni senza attività li eliminiamo
          automaticamente. In <Link to="/impostazioni">Impostazioni</Link> puoi scaricarli o cancellarli subito.
        </p>
        <h2>Cosa resta solo tuo</h2>
        <p>
          Dispense, restrizioni alimentari, prezzi inseriti da te e ricette importate sono privati. Non finiscono negli URL
          condivisibili né nei log tecnici.
        </p>
        <p>
          Questa pagina descrive il funzionamento attuale del sito. L'informativa completa va completata prima di un eventuale
          lancio pubblico.
        </p>
      </section>
    </>
  );
}
