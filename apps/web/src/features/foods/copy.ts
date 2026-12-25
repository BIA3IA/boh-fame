import { ALLERGEN_LABELS, type FoodUsage, type OwnFood, type OwnMergeOutcome, type OwnUnmergeOutcome } from "@boh/contracts";
import { cap, DOT, fold } from "../../lib/text.ts";

const list = new Intl.ListFormat("it", { type: "conjunction" });
const some = (n: number, one: string, many: string) => `${n}\u00a0${n === 1 ? one : many}`;

export const quoted = (food: { name: string }) => `«${cap(food.name)}»`;

/** Where a food is, in few words: under its name. */
export function whereUsed({ usage, avoided }: Pick<OwnFood, "usage" | "avoided">): string {
  const at = [
    usage.recipes > 0 ? some(usage.recipes, "ricetta", "ricette") : null,
    usage.lots > 0 ? "in dispensa" : null,
    usage.staples > 0 ? "da tenere sempre" : null,
    usage.lists > 0 ? some(usage.lists, "lista", "liste") : null,
    usage.rooms > 0 ? some(usage.rooms, "gruppo", "gruppi") : null,
    avoided ? "da evitare" : null,
  ].filter(Boolean);
  return at.length ? cap(at.join(DOT)) : "Non lo usi ancora";
}

export interface Fact {
  label: string;
  text: string;
}
const facts = (all: readonly (Fact | null)[]) => all.filter((x) => x !== null);

/** What a merge changes, one fact per place it touches; the places it doesn't touch say nothing. */
export function mergeFacts({ source, target, usage, avoided, sameStaples, addedAllergens, dimensionUnknown }: OwnMergeOutcome): Fact[] {
  const stays = quoted(target);
  const goes = quoted(source);
  const inUse = usage.recipes + usage.lots + usage.staples + usage.lists + usage.rooms > 0;
  return facts([
    inUse ? null : { label: "Dove lo usi", text: `Da nessuna parte: ${goes} sparisce e basta.` },
    usage.recipes > 0
      ? { label: "Ricette", text: `In ${some(usage.recipes, "ricetta tua", "ricette tue")} ${goes} vale come ${stays}. Il testo che hai scritto resta com'è.` }
      : null,
    usage.lots + usage.staples > 0
      ? {
          label: "Dispensa",
          text: [
            usage.lots > 0 ? `Quello che hai segnato passa a ${stays}.` : null,
            usage.staples > 0 ? `Tra quelli da tenere sempre c'è ${stays}.` : null,
            sameStaples > 0 ? "Dove li tieni sempre tutti e due, vale la scorta minima di quello che resta." : null,
            usage.inHousePantry ? "Per chi vive con te non cambia niente." : null,
          ]
            .filter(Boolean)
            .join(" "),
        }
      : null,
    usage.lists > 0
      ? {
          label: "Liste della spesa",
          text: `In ${some(usage.lists, "lista", "liste")}, al prossimo aggiornamento, leggerai ${stays}.${usage.houseLists > 0 ? " Nelle liste di casa lo leggono anche gli altri." : ""}`,
        }
      : null,
    usage.rooms > 0 ? { label: "Gruppi", text: `In ${some(usage.rooms, "gruppo", "gruppi")} quello che porti conta come ${stays}. Per gli altri non cambia niente.` } : null,
    avoided === "none"
      ? null
      : {
          label: "Da evitare",
          text: avoided === "both" ? "Li eviti già tutti e due, e resta così." : `Eviti ${avoided === "source" ? goes : stays}: dopo vale per tutti e due.`,
        },
    addedAllergens.length > 0 ? { label: "Allergeni", text: `${stays} prende quelli di ${goes}: ${list.format(addedAllergens.map((a) => ALLERGEN_LABELS[a].toLowerCase()))}.` } : null,
    dimensionUnknown && inUse ? { label: "Quantità", text: "Se uno è a peso e l'altro a pezzi, le quantità non si sommano." } : null,
  ]);
}

/** Nothing to tell before undoing: everything goes back where it was. */
export const isCleanUndo = ({ staysOnTarget, unclearLines }: OwnUnmergeOutcome) => staysOnTarget === 0 && unclearLines === 0;

/** What an undo brings back, and what it can't. */
export function undoFacts({ source, target, usage, staysOnTarget, unclearLines, avoided }: OwnUnmergeOutcome): Fact[] {
  const back = quoted(source);
  const where = whereUsed({ usage, avoided });
  return facts([
    { label: `Torna ${back}`, text: where === whereUsed({ usage: NO_USE, avoided: false }) ? "Solo il nome: non lo usi da nessuna parte." : `${where}.` },
    staysOnTarget > 0
      ? { label: `Resta a ${quoted(target)}`, text: `${some(staysOnTarget, "cosa in dispensa, cambiata", "cose in dispensa, cambiate")} dopo l'unione.` }
      : null,
    unclearLines > 0
      ? {
          label: "Da rivedere",
          text: `${some(unclearLines, "ingrediente", "ingredienti")} di ricette scritte dopo l'unione: non sappiamo di quale dei due ${unclearLines === 1 ? "si tratta" : "si tratti"}, ${unclearLines === 1 ? "sceglilo" : "sceglili"} tu nella ricetta.`,
        }
      : null,
  ]);
}

const NO_USE: FoodUsage = { recipes: 0, lots: 0, staples: 0, lists: 0, houseLists: 0, rooms: 0, inHousePantry: false };

/** The foods with every word typed somewhere in their name. */
export function matchingFoods<T extends { name: string }>(foods: readonly T[], typed: string): T[] {
  const words = fold(typed).split(/\s+/).filter(Boolean);
  return foods.filter((food) => words.every((w) => fold(food.name).includes(w)));
}
