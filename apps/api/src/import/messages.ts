import type { ErrorCode } from "@boh/contracts";

/**
 * Plain-Italian reasons for each import outcome (spec §5.6, §8.7). No technical
 * words: every message says what happened and what the user can do.
 */
export const IMPORT_MESSAGES = {
  invalidUrl: "Questo non sembra un indirizzo web: copia il link dalla barra del browser.",
  longUrl: "Questo indirizzo è troppo lungo: prova a togliere quello che viene dopo il punto interrogativo.",
  unsafeUrl: "Possiamo aprire solo indirizzi pubblici che iniziano con https://.",
  unsupported: "Questo sito non è ancora importabile. Puoi salvare il link o inserire una tua ricetta.",
  disabled: (source: string) => `Le importazioni da ${source} sono sospese. Puoi inserire la ricetta a mano.`,
  blocked: "Il sito non ci ha lasciato leggere la pagina, e non insistiamo. Puoi salvare il link o inserire la ricetta a mano.",
  robots: "Il sito chiede ai programmi di non leggere questa pagina, e non la apriamo. Puoi salvare il link o inserire la ricetta a mano.",
  elsewhere: "Questo link porta a un altro sito: apri la pagina della ricetta e copia il suo indirizzo.",
  unreachable: "Non riusciamo a raggiungere il sito in modo sicuro. Controlla il link.",
  timeout: "Il sito non ha risposto in tempo. Riprova tra poco.",
  busy: "Il sito è occupato in questo momento. Riprova tra qualche minuto.",
  notFoundPage: "Questa pagina non esiste (più). Controlla il link.",
  notRecipe: "In questa pagina non abbiamo trovato una ricetta leggibile. Puoi inserirla a mano.",
  tooLarge: "La pagina è troppo grande per essere letta. Puoi salvare il link o inserire la ricetta a mano.",
  notHtml: "Questo link non porta a una pagina di ricetta.",
  multiple: "Questa pagina contiene più ricette: apri quella che ti interessa e incolla il suo link.",
  parse: "Abbiamo trovato la ricetta ma non riusciamo a leggerla. Puoi inserirla a mano.",
  already: "È già tra le tue ricette, uguale.",
  /** A page with only title and image that you had imported when it still had the recipe. */
  alreadyYours: "È già tra le tue ricette.",
  titleAndImage: "Abbiamo trovato solo titolo e foto: puoi salvarla come segnalibro o scriverla tu.",
  titleOnly: "Abbiamo trovato solo il titolo: puoi salvarla come segnalibro o scriverla tu.",
  titleOnlyCommit: "Di questa pagina abbiamo solo il titolo: salvala come segnalibro, oppure scrivi tu la ricetta.",
  inCatalog: "Qualcuno l'ha importata prima di te: aprila da qui.",
  repeated: "Questo link c'è già più su.",
  retrying: "Il sito non ha risposto: riproviamo tra poco.",
  internal: "Qualcosa è andato storto da parte nostra. Riprova.",
  tiktokNotVideo: "Questo link TikTok non porta a un video: apri il video e copia il link da «Condividi».",
  // Personal AI key (docs/algoritmi/chiavi-ai.md §4). The page offers «Vai alle impostazioni».
  aiKeyMissing: "Per importare da TikTok serve una tua chiave AI: aggiungila nelle impostazioni, poi riprova.",
  aiKeyUnreadable: "Non riusciamo più a leggere la tua chiave AI: scrivila di nuovo nelle impostazioni, poi riprova.",
  aiKeyRefused: "La tua chiave AI è stata rifiutata da chi te l'ha data: sostituiscila nelle impostazioni, poi riprova.",
  aiUnavailable: "L'importazione da TikTok per ora non è disponibile. Gli altri siti funzionano, e puoi inserire la ricetta a mano.",
  /** The answer was asked for (and maybe paid) and the draft could not be saved: never asked twice (§5). */
  aiAsked:
    "Abbiamo già chiesto all'AI di leggere questa ricetta, ma qualcosa da parte nostra è andato storto prima di salvare la bozza. Non gliel'abbiamo chiesto di nuovo, perché ogni lettura si paga con la tua chiave. Se vuoi riprovare, incolla di nuovo il link.",
  tiktokUnavailable: "Questo video non è disponibile: è privato, è stato rimosso, oppure il link non è giusto.",
} as const;

export interface ItemFailure {
  code: ErrorCode;
  message: string;
  /** Whether a manual "Riprova" can help. */
  retryable: boolean;
}
