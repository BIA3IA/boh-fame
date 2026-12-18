import { Link } from "react-router";
import { PageHeader, Reading } from "../../components/ui/Page.tsx";
import styles from "./misc.module.css";

export function PrivacyPage() {
  return (
    <Reading>
      <PageHeader title="Boh, privacy" lead="Cosa teniamo, perché e per quanto." />
      <section className={styles.prose}>
        <h2>Senza account</h2>
        <p>
          Ricette, proposte, costi nei negozi pubblici e gruppi si usano senza registrarsi. Quando serve ricordare qualcosa (un
          gruppo, il passo a cui sei arrivato in cucina) creiamo una sessione ospite: un cookie tecnico, valido in questo browser.
          Non ti chiediamo nome, email, indirizzo o numero di tessera.
        </p>
        <p>
          Dopo 90 giorni senza attività la sessione ospite e i suoi dati vengono eliminati automaticamente. In{" "}
          <Link to="/impostazioni">Impostazioni</Link> puoi scaricarli o cancellarli subito.
        </p>
        <h2>Con un account</h2>
        <p>
          Dispense, liste della spesa, negozi e prezzi tuoi, ricette tue, preferiti e storico servono un account, che crea solo
          chi gestisce Boh, fame. Teniamo l'indirizzo email verificato, se c'è, per mostrarti con chi sei entrato.
        </p>
        <h2>Cosa resta solo tuo</h2>
        <p>
          Dispense, restrizioni alimentari, prezzi inseriti da te e ricette importate sono privati. Non finiscono negli URL
          condivisibili né nei log tecnici.
        </p>
        <h2>La tua posizione</h2>
        <p>
          «Usa la mia posizione», in Negozio e prezzi, la chiede al browser solo quando premi il pulsante. Serve a calcolare la
          distanza dei negozi in quella ricerca e non la salviamo: il browser la arrotonda a circa 100 metri, e ai servizi di
          OpenStreetMap mandiamo solo il centro della zona, larga circa un chilometro. Teniamo solo il negozio che scegli.
        </p>
        <p>
          Questa pagina descrive il funzionamento attuale del sito. L'informativa completa va completata prima di un eventuale
          lancio pubblico.
        </p>
      </section>
    </Reading>
  );
}
