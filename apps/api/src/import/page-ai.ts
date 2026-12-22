import type { CaptionRecipeExtraction } from "@boh/contracts";
import { type CaptionLanguage, LANGUAGE_NAMES_IT } from "@boh/domain";
import type { AiFailure } from "../ai/provider.ts";
import { fromAI, withoutInventedNumbers } from "./ai-recipe.ts";
import { buildDraft, type DraftContent, type DraftOrigin, JSONLD_ORIGIN } from "./draft.ts";

/**
 * A page of «Altri siti» without a structured recipe, read by the AI of who is importing
 * (docs/algoritmi/import.md §3.2). Nothing in the draft is ever «confirmed»: the review says to check
 * it against the page.
 */

export const AI_PAGE_ADAPTER_VERSION = "ai-page-1";
const METHOD = "ai-page";

const ORIGIN: DraftOrigin = {
  ...JSONLD_ORIGIN,
  methods: { title: METHOD, steps: METHOD, ingredients: METHOD, times: METHOD },
  missingSteps: "L'AI non ha trovato il procedimento: puoi scriverlo tu o seguirlo sulla ricetta originale.",
  missingTimes: "Non abbiamo un tempo totale: se la pagina lo dice, scrivilo tu (senza, la ricetta non passa i filtri sul tempo).",
  difficultyNote: false,
};

/** What an import says when the AI could not read the page, before «Abbiamo trovato solo titolo e foto». */
export const AI_PAGE_FAILURES: Record<AiFailure, string> = {
  key_refused: "La tua chiave AI è stata rifiutata da Anthropic: sostituiscila nelle impostazioni e importa di nuovo la pagina.",
  no_credit: "Il credito della tua chiave AI è finito: ricaricalo nella console di Anthropic e importa di nuovo la pagina.",
  rate_limited: "La tua chiave AI ha ricevuto troppe richieste in poco tempo: importa di nuovo la pagina tra qualche minuto.",
  unreachable: "L'AI non ha risposto in tempo: importa di nuovo la pagina più tardi.",
  declined: "L'AI non ha voluto leggere questa pagina.",
  invalid: "L'AI ha dato una risposta che non possiamo usare.",
};

/** null: the AI found no recipe in the page. `text` is exactly what it was given. */
export function buildPageAIDraft(answer: CaptionRecipeExtraction, text: string, language: CaptionLanguage | null, pageTitle: string): DraftContent | null {
  if (!answer.isRecipe || answer.ingredients.length === 0) return null;
  const { checked, notes } = withoutInventedNumbers(answer, text, language, []);
  const fields = fromAI(checked, language);
  const draft = buildDraft({ id: null, url: null, author: null, imageUrl: null, description: null, ...fields, title: fields.title?.trim() || pageTitle }, ORIGIN);
  for (const [field, r] of Object.entries(draft.resolutions)) {
    draft.resolutions[field] = { ...r, method: METHOD, status: r.status === "unresolved" ? "unresolved" : "inferred" };
  }
  if (language && language !== "it") {
    notes.unshift({
      field: "ingredients",
      level: "warning",
      message: `La pagina è in ${LANGUAGE_NAMES_IT[language]}: l'AI l'ha tradotta in italiano. Confronta i nomi degli ingredienti con l'originale.`,
    });
  }
  if (!language) {
    notes.unshift({
      field: "ingredients",
      level: "warning",
      message: "Non abbiamo riconosciuto la lingua della pagina: se non è in italiano, l'AI l'ha tradotta. Confronta i nomi degli ingredienti con l'originale.",
    });
  }
  // «Per quante persone» and the time are already said by the check, when it took them away.
  const said = new Set<string>(notes.map((n) => n.field).filter((f) => f === "yield" || f === "times"));
  draft.notes = [...notes, ...draft.notes.filter((n) => !said.has(n.field))];
  return draft;
}
