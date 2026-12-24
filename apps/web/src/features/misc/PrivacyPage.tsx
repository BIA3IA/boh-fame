import { OSM_ATTRIBUTION } from "@boh/contracts";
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
          Dispense, liste della spesa, prodotti scelti, catene di cui hai la carta fedeltà (mai il numero), quando proporti due negozi, negozi e prezzi tuoi, ricette tue, preferiti, storico e calendario servono un account, che crea solo
          chi gestisce Boh, fame. Teniamo l'indirizzo email verificato, se c'è, per mostrarti con chi sei entrato.
        </p>
        <h2>Cosa resta solo tuo</h2>
        <p>
          Dispense, restrizioni alimentari, prezzi inseriti da te e ricette importate sono privati. Non finiscono negli URL
          condivisibili né nei log tecnici.
        </p>
        <p>
          Il tuo calendario lo vedi solo tu. Un pasto eliminato si può riportare indietro per dieci minuti e sparisce del tutto
          dopo un giorno; i pasti di più di 13 mesi fa si cancellano da soli.
        </p>
        <h2>Le case</h2>
        <p>
          In una <Link to="/casa">casa</Link> fino a sei persone con un account condividono dispense, liste della spesa e un calendario. Chi è in
          casa vede tutto quello che è della casa, anche il passato: le liste archiviate, le dispense, chi ha aggiunto una riga e
          chi l'ha spuntata, con il nome che ha scelto per la casa. Non vede niente di personale degli altri: storico, preferiti,
          ricette private, dispense, liste e calendario personali. Una ricetta privata la vede la casa solo se chi l'ha scritta la
          condivide con la casa, e smette di vederla quando chi l'ha scritta esce.
        </p>
        <p>
          Sui pasti del calendario di casa si lasciano commenti brevi. Li leggono solo le persone in casa; chi ha letto cosa non lo
          vede nessuno. Se esci dalla casa i tuoi commenti restano, con il tuo nome; se cancelli i tuoi dati, i tuoi commenti si
          cancellano con loro. Un commento eliminato sparisce del tutto dopo un giorno.
        </p>
        <p>
          Quando un pasto di casa è da decidere, chi è in casa vede le opzioni, chi le ha proposte e chi ha detto «Mi va», anche su
          quelle scartate. Se esci restano con il tuo nome, e i tuoi voti non contano più; se cancelli i tuoi dati i voti si
          cancellano e le opzioni restano senza nome, come i pasti che hai messo.
        </p>
        <p>
          Le tue allergie e i cibi che non mangi non li mostriamo a nessuno. Chi vive con te, però, può dedurli dalle ricette che
          non vi proponiamo: tienilo presente prima di entrare.
        </p>
        <p>
          Una dispensa o una lista la porti in casa tu, con «Porta in casa», e da lì torna indietro solo come copia. Se in una
          lista personale usi la dispensa di una casa, la casa non vede la tua lista.
        </p>
        <p>
          Se esci da una casa, o se qualcuno ti toglie, perdi subito l'accesso alle sue cose. Quello che hai scritto in casa
          (righe aggiunte, spunte) resta alla casa, con il tuo nome e «non è più in casa». Se cancelli i tuoi dati, quelle righe
          restano alla casa senza nome. Nell'esportazione dei tuoi dati, per ogni casa trovi il nome, il tuo nome in casa, il tuo
          ruolo e solo le righe che hai scritto tu.
        </p>
        <p>
          Gli inviti sono link che scadono (in un giorno, una settimana o un mese) e valgono per un numero di persone deciso da chi
          li crea. Non teniamo il link, solo un'impronta che non si può rigirare: per questo un link perso non si recupera, se ne
          crea uno nuovo.
        </p>
        <h2>La chiave AI: cosa legge</h2>
        <p>
          Per importare da TikTok serve una tua chiave AI di Anthropic, che salvi nelle Impostazioni. Quando le nostre regole non
          bastano a leggere la didascalia del video, la mandiamo ad Anthropic con la tua chiave: solo il testo della didascalia, mai il
          tuo nome, la tua email, il video o quello che dice la voce.
        </p>
        <p>
          Se hai la chiave la usiamo anche per una pagina di un altro sito dove da soli troviamo solo titolo e foto: mandiamo il testo che si
          legge nella pagina, senza immagini, menu e commenti, mai il tuo nome o la tua email. Non lo facciamo con le pagine di
          GialloZafferano, né con quelle dei siti che chiedono di non darle alle AI. Per tutte le altre ricette non mandiamo niente. Anthropic
          tratta quello che riceve secondo le condizioni del tuo conto.
        </p>
        <p>
          La chiave la conserviamo cifrata e la usiamo solo per i tuoi import, mai per quelli di altri. Dopo averla salvata mostriamo solo
          gli ultimi 4 caratteri; non sta nell'esportazione dei tuoi dati. La togli quando vuoi dalle Impostazioni, e se cancelli
          l'account sparisce con lui.
        </p>
        <h2>I passi letti a voce</h2>
        <p>
          Con «Leggi i passi» legge la voce del tuo dispositivo. Se hai un account, per alcune ricette senti invece una voce
          registrata. Per prepararla, il testo dei passi esce da Boh, fame: solo quello delle ricette pubbliche, senza dire chi le
          cucina o le ha in calendario. Le ricette private restano fuori.
        </p>
        <h2>I codici a barre</h2>
        <p>
          Quando leggi un codice a barre che qui nessuno conosce, possiamo chiedere a Open Food Facts che prodotto è. Mandiamo solo il
          codice, dal nostro server: mai chi sei o cosa hai in dispensa. La foto della fotocamera resta sul tuo dispositivo.
        </p>
        <h2>La tua posizione</h2>
        <p>
          «Usa la mia posizione», in Negozio e prezzi, la chiede al browser solo quando premi il pulsante. Serve a calcolare la
          distanza dei negozi in quella ricerca e non la salviamo: il browser la arrotonda a circa 100 metri, e ai servizi di
          OpenStreetMap mandiamo solo il centro della zona, larga circa un chilometro. Teniamo solo il negozio che scegli.
          Nomi, indirizzi e posizioni di quei negozi sono dati{" "}
          <a href={OSM_ATTRIBUTION.url} target="_blank" rel="noreferrer">
            {OSM_ATTRIBUTION.text}
          </a>
          , licenza {OSM_ATTRIBUTION.licence}.
        </p>
        <p>
          Questa pagina descrive il funzionamento attuale del sito. L'informativa completa va completata prima di un eventuale
          lancio pubblico.
        </p>
      </section>
    </Reading>
  );
}
