import type { Allergen, QuantityKind, Unit } from "@boh/contracts";
import { allergensInName } from "../dietary/allergens.ts";
import { namePackage, nameWithTextAfter, normalizeIngredientName, parseIngredientLine } from "../ingredient-line.ts";
import { A_FEW_RE, INDEFINITE_RE, SOME_LEADING_RE, SOME_TRAILING_RE, unitByKey } from "../units.ts";

/**
 * The matcher (docs/algoritmi/alimenti.md §6): from a recipe line to catalogue
 * ingredients, with a confidence level and whether to ask the person.
 *
 * Pure: the catalogue comes in as plain data (§6, «istantanea in memoria»),
 * already filtered by the caller to the public aliases plus the private ones
 * of the person the line is read for. No database, React or network here.
 *
 * The steps, in order, each tried only when the ones before found nothing:
 * 1. the whole name among the aliases (names and plurals included, §6.2);
 * 2. the same name without neutral words and purposes («maturi», «per friggere»), then without the
 *    qualifiers that are neutral only for that food («pistacchi non salati»), §4.1;
 * 3. a declared variety or provenance of a known ingredient (§6.3);
 * 4. an approximate search that only proposes (§6.4).
 * Then the allergen check (§6.5), which wins over all of them.
 */

/** Bumped whenever the same line and catalogue can give a different result (§6.6). */
export const MATCHER_VERSION = 5;

export type MatchMethod = "alias" | "variety" | "fuzzy" | "person";
/** §6.5: a level, not a percentage. «certa» is a person's choice, never the matcher's. */
export type Confidence = "certa" | "alta" | "media" | "nessuna";
export type AliasKind = "sinonimo" | "plurale" | "abbreviazione" | "regionale" | "refuso";
export type AliasSource = "seed" | "operatore" | "utente" | "wikidata";

export interface CatalogIngredient {
  id: string;
  name: string;
  /** «uova» for «uovo» (§4.2): matched like an alias. */
  plural?: string | null;
  /** Family (§3.2): a declared variety may be written after the parent's name. */
  parentId?: string | null;
  /** null = not reviewed: for the allergen check it has none it can vouch for. */
  allergens?: readonly Allergen[] | null;
  mayContain?: readonly Allergen[] | null;
  /** Declared varieties and provenances (§6.3), a closed list: «cuore di bue», «di Tropea». */
  varieties?: readonly string[] | null;
  /** Carried for the callers (lists, §7.3); matching does not use it. */
  department?: string | null;
}

export interface CatalogAlias {
  alias: string;
  ingredientId: string;
  /** §4.3: for quality and the seed only, they never change the match. */
  kind?: AliasKind | null;
  source?: AliasSource | null;
}

export interface MatcherCatalog {
  ingredients: readonly CatalogIngredient[];
  aliases: readonly CatalogAlias[];
}

export interface Candidate {
  id: string;
  /** Only to order the candidates (§6.5): never shown, never a threshold for matching. */
  score: number;
}

/** The allergen check of §6.5: the words name an allergen the candidate has neither certain nor «may contain». */
export interface AllergenWarning {
  ingredientId: string;
  allergens: Allergen[];
}

export interface NameMatch {
  /** The ingredient matched without asking; null when the line asks or nothing was found. */
  ingredientId: string | null;
  status: "inferred" | "unresolved";
  confidence: Exclude<Confidence, "certa">;
  /** How `ingredientId` (or the proposal) was found; null when nothing was. */
  method: MatchMethod | null;
  /** Ordered: the proposal first, then the others. */
  candidates: Candidate[];
  /** «media»: the candidate already selected, one tap to confirm (§6.7). Never with a warning. */
  proposed: string | null;
  ask: boolean;
  /** Words moved out of the name: neutral words, the purpose, the variety (§4.1, §6.3). */
  notes: string[];
  warning: AllergenWarning | null;
  /** Allergens named by the words of the line (§7.1): they stay on the line whatever is chosen. */
  wordAllergens: Allergen[];
}

/** A line as the reader left it (`parseIngredientLine`, `IngredientLineInput`). */
export interface LineInput {
  rawText: string;
  name: string;
  quantityKind: QuantityKind;
  quantityMin: string | null;
  quantityMax: string | null;
  unit: Unit | null;
  unitText: string | null;
  preparationNote: string | null;
  optional: boolean;
}

export interface LineItem extends NameMatch {
  /** The name looked up, after the matcher's own reading. */
  name: string;
  quantityKind: QuantityKind;
  quantityMin: string | null;
  quantityMax: string | null;
  unit: Unit | null;
  unitText: string | null;
  preparationNote: string | null;
  optional: boolean;
}

export interface LineMatch {
  /** «not-food»: a heading, a tool, a serving note (§9.1, «non alimenti»). Its items are empty. */
  kind: "food" | "not-food";
  /** One per food: two or more when the line holds several (§6.1, «dividere una riga»). */
  items: LineItem[];
}

export interface MatcherIndex {
  readonly byId: ReadonlyMap<string, CatalogIngredient>;
  readonly byKey: ReadonlyMap<string, readonly string[]>;
  readonly byCompact: ReadonlyMap<string, readonly string[]>;
  readonly children: ReadonlyMap<string, readonly string[]>;
  readonly fuzzy: readonly FuzzyEntry[];
}

interface FuzzyEntry {
  id: string;
  plain: string;
  tokens: string[];
}

// ---------------------------------------------------------------------------
// Keys

/**
 * The comparison key (§4.1): `normalizeIngredientName`, plus «di» before a vowel
 * written as an elision, so «olio di oliva» meets «olio d'oliva» and
 * «spicchio di aglio» meets «spicchio d'aglio». Only for comparing: the text
 * of the line stays as written.
 */
export function matchKey(name: string): string {
  return normalizeIngredientName(name)
    .replace(/\bdi\s+(?=[aeiouàèéìòù])/g, "d'")
    .replace(/\s+/g, " ")
    .trim();
}

/** Without spaces and apostrophes: «extra vergine» meets «extravergine», «fior di latte» «fiordilatte». */
export const compactKey = (key: string) => key.replace(/[\s']+/g, "");

/** The second key of §4.1, only for the approximate search: no accents. */
const plainKey = (key: string) => key.normalize("NFD").replace(/\p{M}/gu, "");

const STOP_WORDS = new Set(["di", "d'", "da", "e", "in", "con", "al", "alla", "allo", "ai", "alle", "del", "della", "dello", "dei", "delle", "per", "il", "la", "lo", "i", "gli", "le", "un", "una", "uno", "a"]);
const tokensOf = (plain: string) => plain.split(/[\s']+/).filter((t) => t.length > 1 && !STOP_WORDS.has(t));

export function buildMatcherIndex(catalog: MatcherCatalog): MatcherIndex {
  const byId = new Map(catalog.ingredients.map((i) => [i.id, i]));
  const byKey = new Map<string, string[]>();
  const byCompact = new Map<string, string[]>();
  const add = (map: Map<string, string[]>, key: string, id: string) => {
    if (!key) return;
    const list = map.get(key) ?? [];
    if (!list.includes(id)) list.push(id);
    map.set(key, list);
  };
  const written: Array<[string, string]> = [];
  for (const i of catalog.ingredients) {
    written.push([i.name, i.id]);
    if (i.plural) written.push([i.plural, i.id]);
  }
  for (const a of catalog.aliases) if (byId.has(a.ingredientId)) written.push([a.alias, a.ingredientId]);
  const fuzzy: FuzzyEntry[] = [];
  const seen = new Set<string>();
  for (const [text, id] of written) {
    const key = matchKey(text);
    add(byKey, key, id);
    add(byCompact, compactKey(key), id);
    const plain = plainKey(key);
    if (!seen.has(`${id} ${plain}`)) {
      seen.add(`${id} ${plain}`);
      fuzzy.push({ id, plain, tokens: tokensOf(plain) });
    }
  }
  // A stable order for ambiguous aliases: by name, as the API always listed them.
  const byName = (a: string, b: string) => byId.get(a)!.name.localeCompare(byId.get(b)!.name, "it") || a.localeCompare(b);
  for (const list of [...byKey.values(), ...byCompact.values()]) list.sort(byName);
  const children = new Map<string, string[]>();
  for (const i of catalog.ingredients) if (i.parentId && byId.has(i.parentId)) add(children, i.parentId, i.id);
  return { byId, byKey, byCompact, children, fuzzy };
}

// ---------------------------------------------------------------------------
// Step 1 and 2: aliases, neutral words, purposes

function lookup(index: MatcherIndex, key: string): readonly string[] {
  if (!key) return [];
  return index.byKey.get(key) ?? index.byCompact.get(compactKey(key)) ?? [];
}

/**
 * Neutral words (§4.1): they do not change the ingredient and go to the note.
 * A short list written by hand; a doubtful word stays out. Never «tritato»,
 * «grattugiato», «secco», «fresco», «intero»: they change what you buy.
 */
const NEUTRAL_RE = new RegExp(
  String.raw`(?:^|\s)(` +
    [
      // state
      String.raw`a\s+temperatura\s+ambiente`, String.raw`matur[oaie]`, String.raw`fredd[oaie]`, String.raw`tiepid[oaie]`, String.raw`cald[oaie]`,
      String.raw`fus[oaie]`, String.raw`morbid[oaie]`, String.raw`ammorbidit[oaie]`, String.raw`sgocciolat[oaie]`, String.raw`sbriciolat[oaie]`,
      String.raw`lavat[oaie]`, String.raw`mondat[oaie]`, String.raw`pulit[oaie]`,
      // cut
      String.raw`a\s+cubetti`, String.raw`a\s+dadi`, String.raw`a\s+dadini`, String.raw`a\s+fettine`, String.raw`a\s+rondelle`, String.raw`a\s+pezzetti`, String.raw`sbucciat[oaie]`,
      // size
      String.raw`piccol[oaie]`, String.raw`medi[oaie]?`, String.raw`grand[ei]`,
      // what is left to do at home, how much: «carciofi da pulire», «parmigiano da grattugiare», «un cucchiaio raso»
      String.raw`da\s+(?:grattugiare|pulire|mondare|lavare|sbucciare|pelare|sgusciare|denocciolare|snocciolare|tritare|affettare|tagliare|sgocciolare|spremere)`,
      String.raw`ras[oaie]`, String.raw`colm[oaie]`, String.raw`abbondant[ei]`, "circa", String.raw`a\s+scelta`,
      // quality marks
      "dop", "igp", "bio", String.raw`biologic[oaih]e?`,
    ].join("|") +
    String.raw`)(?=\s|$)`,
  "gi",
);

/** A purpose at the end of the name (§6.1): «per friggere», «per la spianatoia». */
const PURPOSE_RE = /\s+(per\s+\S.*)$/i;

/** A serving purpose before the food: «Per servire parmigiano grattugiato». */
const LEADING_PURPOSE_RE = /^(per\s+(?:servire|decorare|guarnire|finire|completare|spolverizzare|spolverare))\s+(\S.*)$/i;

/**
 * Purposes that never change what you buy (§4.1): cooking, greasing, a part
 * of the recipe. A closed list: any other purpose («per decorare», «per la
 * glassa», «per tramezzini») may point to another product (icing sugar, sandwich
 * bread), so the food is proposed and the person confirms.
 */
const HARMLESS_PURPOSE_RE = new RegExp(
  String.raw`^per\s+(?:(?:il|la|lo|l'|i|gli|le)\s*)?(?:` +
    [
      // cooking and greasing
      "friggere", "frittura", "ungere", "imburrare", "oliare", "spennellare", "cuocere", "cottura", "lessare", "bollire", "rosolare", "soffriggere",
      "soffritto", "condire", "condimento", "insaporire", "salare", "marinare", "marinatura", "impanare", "panatura", "infarinare", "mantecare", "sfumare",
      // the work surface and the tins
      "spianatoia", String.raw`piano(?:\s+di\s+lavoro)?`, "stampo", "stampi", "teglia", "teglie", "tortiera", "placca", "pentola", "padella", String.raw`acqua(?:\s+della\s+pasta)?`,
      // parts of the recipe
      "impasto", "ripieno", "farcia", "farcitura", "base", "sugo", "salsa", "crema", "brodo", "pasta", "frolla", "pastella", "besciamella", "fondo",
      "sciroppo", "bagna", "condimento", "emulsione", "marinata", "dressing",
    ].join("|") +
    String.raw`)\b`,
  "i",
);

/**
 * «Per decorare» and «per guarnire» may point to another product only for what also comes as a
 * decoration (sugar, chocolate, cream, cocoa). These foods are bought as they are.
 */
const GARNISH_RE = /^per\s+(?:la\s+)?(?:decorare|decorazione|guarnire|guarnizione)$/i;
/**
 * Two foods that a purpose does not change: coarse salt, whatever it salts («per le vongole» purges
 * them), and the mozzarella a recipe puts on a pizza. Not an alias: on a shelf «mozzarella per pizza» is a drier product.
 */
const sameFor = (head: string, purpose: string) => /^sale\s+grosso$/i.test(head) || (/^(?:mozzarella|fiordilatte)$/i.test(head) && /^per\s+(?:la\s+)?pizza$/i.test(purpose));
const GARNISH_FOODS_RE = new RegExp(
  String.raw`^(?:(?:foglie|foglioline|scorza|granella)\s+(?:di\s+|d'))?(?:` +
    [
      "basilico", "prezzemolo", "menta", "rosmarino", "salvia", "timo", String.raw`erba\s+cipollina`, "aneto", "maggiorana",
      String.raw`limon[ei]`, String.raw`aranc(?:ia|e)`, "lime", "fragole", "lamponi", "mirtilli", "more", "ribes", "melagrana", "kiwi", "pomodorini",
      "noci", "nocciole", "mandorle", "pistacchi", "pinoli", "capperi", "olive",
    ].join("|") +
    String.raw`|semi\s+di\s+\p{L}+)(?=\s|$)`,
  "iu",
);

/**
 * Qualifiers at the end of the name that leave the food as it is only for some foods (§4.1):
 * «pistacchi non salati» are pistachios, but «ceci al naturale» are a can and «latte condensato
 * non zuccherato» is another milk. So each rule names its foods, a closed list written by hand,
 * and the food that remains must be an alias by itself. «Salati» alone is never here: salted
 * butter and salted pistachios are other foods, and the «non» is part of the qualifier.
 * The patterns read the comparison key, where «di arachidi» is «d'arachidi».
 */
const NO_SALT = String.raw`non\s+salat[oaie]|senza\s+sale(?:\s+aggiunto)?`;
const NO_SUGAR = String.raw`non\s+zuccherat[oaie]|senza\s+zuccher[oi](?:\s+aggiunt[oi])?`;
const NUTS = String.raw`(?:granella\s+(?:di\s+|d'))?(?:noci|nocciole|noccioline|mandorle|pistacchi|anacardi|arachidi|pinoli|pecan|macadamia)(?!\s+(?:di\s|d'))`;
const SEEDS = String.raw`semi\s+di\s+(?:zucca|girasole|sesamo|lino|papavero)|sesamo`;
/** Bought fresh unless written otherwise. Never pasta, tuna, chilli, porcini, beans, pecorino, oregano: fresh is another food there. */
const FRESH_HERBS = String.raw`basilico|prezzemolo|rosmarino|salvia|timo|menta|erba\s+cipollina|maggiorana|aneto|alloro|finocchietto`;
const FRESH = [
  FRESH_HERBS,
  String.raw`pomodor[oi]|pomodorin[oi]|spinaci|asparagi|zucchin[ae]|melanzan[ae]|peperon[ei]|carot[ae]|sedano|cipollott[oi]|carciof[oi]|funghi\s+champignon|champignon|rucola|insalata|lattuga`,
  String.raw`limon[ei]|aranc(?:ia|e)|lime|fragol[ae]|lampon[ei]|mirtill[oi]|more|cilieg(?:ia|ie|e)|albicocc(?:a|he)|pesc(?:a|he)|fic(?:o|hi)|uva|ananas|mango|melon[ei]`,
  String.raw`ricotta|mozzarella|mascarpone|stracchino|crescenza|robiola|burrata|stracciatella`,
  String.raw`uov[oa]|gamber[oi]|gamberett[oi]|gamberon[ei]|cozze|vongole|calamar[oi]|seppi[ae]|polp[oi]|salmone|branzin[oi]|orat[ae]|trot[ae]|capesante|scampi`,
].join("|");
const SLICED = String.raw`salmone\s+affumicato|prosciutto\s+(?:cotto|crudo)|speck|pancetta(?:\s+\p{L}+)?|guanciale|bresaola|mortadella|salame|lardo|scamorza(?:\s+affumicata)?|provola(?:\s+affumicata)?|mozzarella|fontina|emmental(?:er)?|edamer|provolone|asiago|cheddar(?:\s+rosso)?|gouda|maasdam|leerdammer|fontal|groviera|gruyere`;
/** The crumb of the loaf: one buys the bread and grates it at home. «Pane grattugiato» is another food, breadcrumbs. */
const CRUMB = String.raw`(?:pane\s+(?:raffermo\s+)?)?mollica`;
/** Ground or in seeds, the catalogue has one food for them. Never garlic, onion, ginger, chilli, mustard: ground is another food there. */
const GROUND_SPICES = String.raw`curcuma|cumino|cannella|paprika|noce\s+moscata|pepe|cardamomo|chiod[oi]\s+di\s+garofano|anice\s+stellato|semi\s+di\s+(?:cumino|finocchio)|origano|curry`;
const HARD_CHEESE = String.raw`parmigiano(?:\s+reggiano)?|grana(?:\s+padano)?|pecorino(?:\s+\p{L}+)?|provolone|caciocavallo|asiago|ricotta\s+salata`;
const PASTA = String.raw`pasta|spaghett(?:i|oni)|penne|pennette|rigatoni|mezze\s+maniche|mezze\s+penne|paccheri|tortiglioni|maccheroni|fusilli|conchiglie|conchiglioni|ditali|ditaloni|ditalini|bucatini`;
const FOOD_QUALIFIERS: ReadonlyArray<{ foods: RegExp; tail: RegExp }> = (
  [
    [`${NUTS}|${SEEDS}`, String.raw`${NO_SALT}|al\s+naturale|natural[ei]|tostat[ei]|non\s+tostat[ei]|crud[ei]|sgusciat[ei]|pelat[ei]|spellat[ei]|inter[ei]`],
    [String.raw`burro|margarina`, String.raw`${NO_SALT}|al\s+naturale`],
    [String.raw`burro\s+d'arachidi|crema\s+d'arachidi`, NO_SUGAR],
    [String.raw`ricotta|pane|crackers?|grissini|fette\s+biscottate|brodo|dado|passata|polpa\s+di\s+pomodoro|(?:pomodori\s+)?pelati`, NO_SALT],
    [String.raw`acqua$`, String.raw`${NO_SALT}|naturale|non\s+(?:gassata|frizzante)`],
    [String.raw`yogurt`, String.raw`${NO_SUGAR}|(?:al\s+)?naturale`],
    [String.raw`corn\s*flakes|fiocchi\s+di\s+mais`, String.raw`${NO_SUGAR}|al\s+naturale`],
    [String.raw`cacao|panna|(?:latte|bevanda)\s+(?:di\s+|d')(?:soia|mandorla|riso|avena|cocco)`, NO_SUGAR],
    [String.raw`limon[ei]|aranc[ei]|arancia|lime|pompelm[oi]|mandarin[oi]|clementin[ae]`, String.raw`non\s+trattat[oaie]`],
    [String.raw`pancetta|scamorza|provola`, String.raw`non\s+affumicat[oa]`],
    [FRESH, String.raw`fresc(?:o|a|hi|he)`],
    [FRESH_HERBS, String.raw`(?:tritat|spezzettat|sminuzzat)[oaie](?:\s+(?:finemente|a\s+mano))?`],
    [SLICED, String.raw`a\s+fette(?:\s+sottili)?|affettat[oa]|(?:in\s+un\s+)?pezzo\s+(?:intero|unico)|in\s+una\s+sola\s+fetta`],
    [HARD_CHEESE, String.raw`(?:in|a)\s+scaglie|(?:di\s+)?(?:stagionatura(?:\s+media)?|media\s+stagionatura)`],
    [String.raw`mozzarella|fiordilatte|pane`, String.raw`(?:preferibilmente\s+)?del\s+giorno\s+prima`],
    [String.raw`farina`, String.raw`(?:con\s+)?w\s*=?\s*\d{2,3}(?:\s*[-/]\s*\d{2,3})?`],
    [String.raw`cioccolat[oa]`, String.raw`(?:(?:al|min\.?|minimo)\s+)*\d{2}\s*%(?:\s+(?:di\s+)?cacao)?`],
    [PASTA, String.raw`rigat[ei]|gross[ei]|quadrati|n(?:\.|°|r\.?)?\s*\d{1,3}`],
    [String.raw`pane`, String.raw`raffermo`],
    [CRUMB, String.raw`grattugiata|fresca`],
    // Not «pane senza crosta»: that is often the packaged one, with other traces.
    [String.raw`pancarr[eèé]|pan\s+carr[eèé]|pane\s+(?:in\s+cassetta|raffermo|casereccio|toscano)`, String.raw`senza\s+(?:la\s+)?crosta`],
    [GROUND_SPICES, String.raw`in\s+polvere|macinat[oaie]`],
    [String.raw`olive|prugne`, String.raw`(?:denocciolat|snocciolat)[ei]`],
    [String.raw`pangrattato|pan\s+grattato`, String.raw`grossolano|fine`],
    [String.raw`cotechino|zampone`, String.raw`precotto`],
    [String.raw`salame|salsicc(?:ia|e)|paprika`, String.raw`non\s+piccant[ei]`],
  ] as const
).map(([foods, tail]) => ({ foods: new RegExp(String.raw`^(?:${foods})(?=\s|$)`, "iu"), tail: new RegExp(String.raw`\s+(?:e\s+)?(${tail})$`, "iu") }));

/** The food left when its harmless qualifiers go, one at a time from the end; null when no alias is left. */
function withoutFoodQualifiers(index: MatcherIndex, key: string): { ids: readonly string[]; key: string; removed: string[] } | null {
  const removed: string[] = [];
  let rest = key;
  for (;;) {
    let cut: RegExpExecArray | null = null;
    for (const { foods, tail } of FOOD_QUALIFIERS) {
      const m = tail.exec(rest);
      if (m && foods.test(rest.slice(0, m.index))) {
        cut = m;
        break;
      }
    }
    if (!cut) return null;
    removed.unshift(cut[1]!);
    rest = rest.slice(0, cut.index);
    const ids = lookup(index, rest);
    if (ids.length) return { ids, key: rest, removed };
  }
}

interface Found {
  ids: readonly string[];
  method: MatchMethod;
  name: string;
  notes: string[];
  /** Found by dropping a purpose that may change the product: proposed, not matched (§6.5, «media»). */
  weak?: boolean;
}

function withoutNeutral(key: string): { key: string; removed: string[] } {
  const removed: string[] = [];
  const rest = key.replace(NEUTRAL_RE, (m, w: string) => {
    removed.push(w.trim());
    return " ";
  });
  return { key: rest.replace(/\s+/g, " ").trim(), removed };
}

/** Steps 1 and 2 of the module comment: exact, then without purpose and neutral words. */
function findByAlias(index: MatcherIndex, name: string): Found | null {
  const key = matchKey(name);
  const exact = lookup(index, key);
  if (exact.length) return { ids: exact, method: "alias", name, notes: [] };
  // Only when the whole phrase is not an alias: «olio per friggere» is one.
  const leading = LEADING_PURPOSE_RE.exec(key);
  if (leading) {
    const found = findByAlias(index, leading[2]!);
    return found && { ...found, notes: [leading[1]!, ...found.notes] };
  }
  const purpose = PURPOSE_RE.exec(key);
  const head = purpose ? key.slice(0, purpose.index).trim() : key;
  const notes = purpose ? [purpose[1]!.trim()] : [];
  const weak = !!purpose && !HARMLESS_PURPOSE_RE.test(purpose[1]!.trim()) && !sameFor(head, purpose[1]!.trim()) && !(GARNISH_RE.test(purpose[1]!.trim()) && GARNISH_FOODS_RE.test(head));
  if (purpose) {
    const ids = lookup(index, head);
    if (ids.length) return { ids, method: "alias", name: head, notes, weak };
  }
  const neutral = withoutNeutral(head);
  if (neutral.removed.length && neutral.key) {
    const ids = lookup(index, neutral.key);
    if (ids.length) return { ids, method: "alias", name: neutral.key, notes: [...neutral.removed, ...notes], weak };
  }
  const qualified = withoutFoodQualifiers(index, neutral.key);
  if (qualified) return { ids: qualified.ids, method: "alias", name: qualified.key, notes: [...neutral.removed, ...qualified.removed, ...notes], weak };
  return null;
}

// ---------------------------------------------------------------------------
// Step 3: declared varieties and provenances

const varietyKey = (v: string) => matchKey(v).replace(/^tipo\s+/, "").replace(/^(?:di\s|del\s|della\s|dello\s|dei\s|delle\s|d')\s*/, "");

/**
 * «pomodori cuore di bue» → pomodoro, if «cuore di bue» is declared for it;
 * «cipolla di Tropea» → cipolla rossa, if «di Tropea» is declared for that child
 * of «cipolla». Never a generic «di X»: only the closed lists of the catalogue,
 * and never a tail that names an allergen (§6.3).
 */
function findByVariety(index: MatcherIndex, name: string): Found | null {
  const key = matchKey(name);
  const words = key.split(" ");
  for (let cut = words.length - 1; cut >= 1; cut--) {
    const head = words.slice(0, cut).join(" ");
    const tail = words.slice(cut).join(" ");
    const heads = findByAlias(index, head);
    if (!heads || heads.ids.length !== 1) continue;
    if (allergensInName(tail).contains.length) continue;
    const h = heads.ids[0]!;
    // «tipo Roma maturi»: the neutral words may follow the variety too.
    const wanted = varietyKey(withoutNeutral(tail).key);
    if (!wanted) continue;
    const owners = [h, ...(index.children.get(h) ?? [])].filter((id) =>
      (index.byId.get(id)!.varieties ?? []).some((v) => varietyKey(v) === wanted),
    );
    if (owners.length === 1) return { ids: owners, method: "variety", name: head, notes: [...heads.notes, tail] };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Step 4: approximate search, which only proposes

/** Optimal string alignment distance (one swap counts as one typo). Three rows are all it reads. */
function editDistance(a: string, b: string): number {
  let before = new Uint16Array(b.length + 1);
  let above = new Uint16Array(b.length + 1);
  let row = new Uint16Array(b.length + 1);
  for (let j = 1; j <= b.length; j++) above[j] = j;
  for (let i = 1; i <= a.length; i++) {
    const c = a.charCodeAt(i - 1);
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const d = b.charCodeAt(j - 1);
      let v = Math.min(above[j]! + 1, row[j - 1]! + 1, above[j - 1]! + (c === d ? 0 : 1));
      if (i > 1 && j > 1 && c === b.charCodeAt(j - 2) && a.charCodeAt(i - 2) === d) v = Math.min(v, before[j - 2]! + 1);
      row[j] = v;
    }
    [before, above, row] = [above, row, before];
  }
  return above[b.length]!;
}

/**
 * One typo per five letters at most, and none in words of up to five letters:
 * «penna» is not «panna», «pesci» is not «pesca».
 */
const SHORT_WORD = 5;
function tokenClose(a: string, b: string): boolean {
  if (a === b) return true;
  const typos = Math.floor(Math.max(a.length, b.length) / 5);
  // The lengths alone may already say no: the distance is the slow part.
  return Math.min(a.length, b.length) > SHORT_WORD && Math.abs(a.length - b.length) <= typos && editDistance(a, b) <= typos;
}

/**
 * The minimum score of a proposal. Set on the development corpus (§6.5: the
 * thresholds come from the corpus, not by eye): «zuchine», «parmiggiano»,
 * «pattate», «funghi champignons» pass; «pesche» (not «pesce»), «tonno fresco»
 * (not tonno sott'olio), «farina di riso» (not di mais) do not.
 */
export const FUZZY_THRESHOLD = 0.8;
const MAX_CANDIDATES = 3;

/** A name ready to be compared with another by `nameSimilarity`. */
export interface ComparableName {
  plain: string;
  tokens: string[];
}
export const comparableName = (name: string): ComparableName => {
  const plain = plainKey(matchKey(name));
  return { plain, tokens: tokensOf(plain) };
};

/**
 * 0–1: letters in common, or word pieces in common, whichever is more. Only to compare with
 * FUZZY_THRESHOLD: names whose lengths alone keep them under it count no letters.
 */
export function nameSimilarity(a: ComparableName, b: ComparableName): number {
  const longest = Math.max(a.plain.length, b.plain.length);
  const reachable = longest > SHORT_WORD && Math.min(a.plain.length, b.plain.length) / longest >= FUZZY_THRESHOLD;
  const letters = reachable ? 1 - editDistance(a.plain, b.plain) / longest : 0;
  // Word pieces in common: every word of both sides must meet one on the other.
  const matched = b.tokens.filter((t) => a.tokens.some((q) => tokenClose(q, t))).length;
  const words = a.tokens.length && b.tokens.length ? matched / Math.max(a.tokens.length, b.tokens.length) : 0;
  return Math.max(letters, words);
}

function fuzzyCandidates(index: MatcherIndex, name: string): Candidate[] {
  const wanted = comparableName(name);
  if (wanted.plain.length < 4) return [];
  const best = new Map<string, number>();
  for (const e of index.fuzzy) {
    const score = nameSimilarity(wanted, e);
    if (score >= FUZZY_THRESHOLD && score > (best.get(e.id) ?? 0)) best.set(e.id, score);
  }
  return [...best]
    .map(([id, score]) => ({ id, score }))
    .sort((a, b) => b.score - a.score || index.byId.get(a.id)!.name.localeCompare(index.byId.get(b.id)!.name, "it"))
    .slice(0, MAX_CANDIDATES);
}

// ---------------------------------------------------------------------------
// One name

function allergensOf(i: Pick<CatalogIngredient, "allergens" | "mayContain"> | undefined): Set<Allergen> {
  return new Set([...(i?.allergens ?? []), ...(i?.mayContain ?? [])]);
}

/**
 * Whether choosing `chosen` for a line with `lineText` may be remembered as a private alias
 * (docs/algoritmi/alimenti.md §3.4, §6.5): never after an allergen warning (the line names an
 * allergen that the chosen food has neither certain nor «may contain») and never for a
 * declared-free phrase («pasta senza glutine»).
 */
export function canLearnPrivateAlias(
  lineText: string,
  chosen: Pick<CatalogIngredient, "allergens" | "mayContain">,
): boolean {
  const words = allergensInName(lineText);
  if (words.declaredFree.length > 0) return false;
  const has = allergensOf(chosen);
  return words.contains.every((a) => has.has(a));
}

export interface NameOptions {
  /** The text whose words carry allergens (§7.1): the raw line. Defaults to the name. */
  text?: string;
  /** An optional line asks only for an allergen warning, until it is used (§6.5). */
  optional?: boolean;
}

/** Steps 1–4 and the allergen check for one name. */
export function matchName(index: MatcherIndex, name: string, options: NameOptions = {}): NameMatch {
  return decide(index, findByAlias(index, name) ?? findByVariety(index, name), name, options);
}

/** The confidence table of §6.5 for what the steps found (or the approximate search), then the allergen check. */
function decide(index: MatcherIndex, found: Found | null, name: string, options: NameOptions): NameMatch {
  const words = allergensInName(options.text ?? name);
  const wordAllergens = [...words.contains, ...words.mayContain];
  let result: NameMatch;
  if (found && found.ids.length === 1 && found.weak) {
    // «zucchero per decorare»: probably sugar, maybe icing sugar. Proposed, the person confirms.
    result = {
      ingredientId: null, status: "unresolved", confidence: "media", method: found.method,
      candidates: [{ id: found.ids[0]!, score: 1 }], proposed: found.ids[0]!, ask: true, notes: found.notes, warning: null, wordAllergens,
    };
  } else if (found && found.ids.length === 1) {
    result = {
      ingredientId: found.ids[0]!, status: "inferred", confidence: "alta", method: found.method,
      candidates: [{ id: found.ids[0]!, score: 1 }], proposed: null, ask: false, notes: found.notes, warning: null, wordAllergens,
    };
  } else if (found) {
    // One alias, several ingredients («panna»): nobody guesses, the person picks (§6.5).
    result = {
      ingredientId: null, status: "unresolved", confidence: "nessuna", method: null,
      candidates: found.ids.map((id) => ({ id, score: 1 })), proposed: null, ask: true, notes: found.notes, warning: null, wordAllergens,
    };
  } else {
    const candidates = fuzzyCandidates(index, name);
    result = candidates.length
      ? {
          ingredientId: null, status: "unresolved", confidence: "media", method: "fuzzy",
          candidates, proposed: candidates[0]!.id, ask: true, notes: [], warning: null, wordAllergens,
        }
      : {
          ingredientId: null, status: "unresolved", confidence: "nessuna", method: null,
          candidates: [], proposed: null, ask: false, notes: [], warning: null, wordAllergens,
        };
  }
  // «Pasta senza glutine»: only the cook can pick the gluten-free ingredient, so the line asks
  // even with nothing to propose (§7.1; docs/decisions.md, «Catalogo, passo 5»).
  const declaredFree = words.declaredFree.length > 0;
  if (declaredFree && !result.ask) result = { ...result, ingredientId: null, status: "unresolved", confidence: "nessuna", ask: true };
  return checkAllergens(index, result, words.contains, (options.optional ?? false) && !declaredFree);
}

/**
 * §6.5: when the words name an allergen the candidate has neither certain nor
 * «may contain», the line always asks, even if optional or certain by alias,
 * and nothing is selected in advance. Otherwise an optional line does not ask.
 *
 * Only the words that name an allergen warn («burro di arachidi»). Trace words
 * («olio di semi», «acqua della pasta») stay on the line's allergens (§7.1)
 * but do not make it ask: they are habits of production, not a different food.
 */
function checkAllergens(index: MatcherIndex, r: NameMatch, named: readonly Allergen[], optional: boolean): NameMatch {
  const candidate = r.ingredientId ?? r.proposed;
  if (candidate) {
    const has = allergensOf(index.byId.get(candidate));
    const missing = named.filter((a) => !has.has(a));
    if (missing.length) {
      return { ...r, ingredientId: null, status: "unresolved", proposed: null, ask: true, warning: { ingredientId: candidate, allergens: missing } };
    }
  }
  if (optional && r.ask && !r.warning) return { ...r, ask: false };
  return r;
}

// ---------------------------------------------------------------------------
// One line

/**
 * Not an ingredient (§9.1, «non alimenti»): headings without a colon, serving
 * notes, tools. The reader already skips «Per la crema:» and blank lines.
 */
const HEADING_RE = /^(?:ingredienti\b|dosi\b|preparazione\b|procedimento\b|note?\s*:|attrezzatura\b|attrezzi\b|strumenti\b|utensili\b|occorrente\b|per\s+\d+\s+(?:persone|porzioni)\b)/i;
/** A heading without a colon: «Per la crema», «Per servire». Short, no food after it. */
const PURPOSE_HEADING_RE = /^per\s+(?:(?:servire|decorare|guarnire|friggere|finire|completare)|(?:il|la|lo|l'|i|gli|le)\s*[\p{L}']+(?:\s+[\p{L}']+)?)\s*:?$/iu;
/** A tool as the thing the line is about: «1 teglia da 24 cm», «carta forno». Not «burro per la teglia». */
const TOOL_RE = /^(?:teglia|teglie|stampo|stampi|tortiera|pirofila|carta\s+(?:da\s+)?forno|carta\s+stagnola|pellicola|frusta|mattarello|sac\s+[àa]\s+poche|spago|stuzzicadenti|coppapasta|pentola|padella|ciotola)\b/i;

function isNotFood(line: LineInput): boolean {
  const text = line.rawText.trim();
  if (!/\p{L}/u.test(text)) return true;
  if (HEADING_RE.test(text) || TOOL_RE.test(line.name.trim()) || TOOL_RE.test(text.replace(/^[-•*·]\s*/, ""))) return true;
  return PURPOSE_HEADING_RE.test(text) && line.quantityKind === "unspecified";
}

function item(line: LineInput, name: string, m: NameMatch, over: Partial<LineItem> = {}): LineItem {
  const notes = [line.preparationNote, ...m.notes].filter(Boolean);
  return {
    ...m,
    name,
    quantityKind: line.quantityKind,
    quantityMin: line.quantityMin,
    quantityMax: line.quantityMax,
    unit: line.unit,
    unitText: line.unitText,
    preparationNote: notes.join(", ") || null,
    optional: line.optional,
    ...over,
  };
}

/** The name with everything the reader removed put back, for lines with no number: «olio, sale e pepe». */
function wholeName(line: LineInput): string {
  return line.rawText
    .replace(/^[-•*·]\s*/, "")
    .replace(/\(?\b(?:facoltativ[oaie]|opzional[ei])\b\)?/gi, " ")
    .replace(INDEFINITE_RE, " ")
    .replace(SOME_LEADING_RE, "")
    .replace(SOME_TRAILING_RE, "")
    .replace(A_FEW_RE, "")
    .replace(/^(?:di|d')\s*/i, "")
    .replace(/\s+([,.;])/g, "$1")
    .replace(/\s+/g, " ")
    .replace(/[.;:]+$/, "")
    .trim();
}

const CONJUNCTION_RE = /\s*,\s*|\s+e\s+(?!mezz[oa]\b)/i;

/**
 * §6.1, «dividere una riga», with strict rules: never when the whole phrase is
 * an alias («pasta e fagioli» would stay one line); «e» and commas only with
 * q.b. or no quantity, and only when every part is an ingredient found
 * without asking. Otherwise the line is not split.
 */
function splitByConjunction(index: MatcherIndex, line: LineInput): LineItem[] | null {
  if (line.quantityKind !== "to_taste" && line.quantityKind !== "unspecified") return null;
  const whole = wholeName(line);
  if (!CONJUNCTION_RE.test(whole) || lookup(index, matchKey(whole)).length) return null;
  const parts = whole.split(CONJUNCTION_RE).map((p) => p.trim()).filter(Boolean);
  if (parts.length < 2) return null;
  const items: LineItem[] = [];
  for (const part of parts) {
    const m = matchName(index, part, { text: part, optional: line.optional });
    if (m.status !== "inferred") return null;
    items.push(item({ ...line, preparationNote: null }, part, m));
  }
  return items;
}

/** «2 uova + 1 tuorlo»: «+» only when every part has its own quantity (§6.1). */
function splitByPlus(index: MatcherIndex, line: LineInput): LineItem[] | null {
  if (!/\s\+\s/.test(line.rawText)) return null;
  const parts = line.rawText.split(/\s+\+\s+/).map((p) => parseIngredientLine(p));
  if (parts.length < 2 || parts.some((p) => p.quantityKind !== "exact" && p.quantityKind !== "range")) return null;
  return parts.map((p) => {
    const optional = line.optional || p.optional;
    return item({ ...p, optional }, p.name, matchName(index, p.name, { text: p.rawText, optional }));
  });
}

/**
 * «1 kg di cozze e vongole», «500 g di macinato di manzo e maiale»: two foods
 * with one quantity, so the line is not split (§6.1). It asks, with the foods
 * it found as candidates and none selected: how much of each is the cook's call.
 */
function joinedFoods(index: MatcherIndex, line: LineInput, m: NameMatch): NameMatch | null {
  if (m.status === "inferred" || !CONJUNCTION_RE.test(line.name)) return null;
  const ids = new Set<string>();
  for (const part of line.name.split(CONJUNCTION_RE)) {
    const found = findByAlias(index, part.trim());
    for (const id of found?.ids ?? []) ids.add(id);
  }
  if (ids.size === 0) return null;
  return { ...m, confidence: "nessuna", method: null, proposed: null, ask: true, candidates: [...ids].map((id) => ({ id, score: 1 })) };
}

/** Cans and jars: «1 lattina di ceci» are cooked chickpeas (§5.3; docs/decisions.md, «Catalogo, passo 5»). */
const CAN_RE = /\b(?:barattol[oi]|lattin[ae]|scatol[ae]|in\s+scatola)\b/i;

function inCan(index: MatcherIndex, line: LineInput): Found | null {
  if (!CAN_RE.test(line.rawText)) return null;
  for (const suffix of ["in scatola", "cotti", "cotte", "lessati"]) {
    const found = findByAlias(index, `${line.name} ${suffix}`);
    if (found?.ids.length === 1) return { ...found, name: line.name };
  }
  return null;
}

/**
 * A unit word that is also a food (§5.1): «1 noce di cocco» is a coconut if
 * «noce di cocco» is an alias, «1 noce di burro» is butter. The food wins only
 * when the whole phrase is an alias; then the line counts pieces.
 */
function unitWordAsFood(index: MatcherIndex, line: LineInput): { name: string; found: Found } | null {
  const def = line.unitText ? unitByKey(line.unitText) : null;
  if (!def?.alsoFood) return null;
  for (const word of [def.singular, def.plural]) {
    const name = `${word} di ${line.name}`;
    const found = findByAlias(index, name);
    if (found) return { name, found };
  }
  return null;
}

/**
 * «2 filetti di acciuga», «2 cm di zenzero»: a unit the reader does not read
 * yet (`UNITS_NOT_YET_READ`) stays in the name. The alias may hold it («filetti
 * di acciuga»), else the food is the rest; the line still counts that unit,
 * not whole fish or whole roots.
 */
function unreadUnit(line: LineInput): { unitText: string; rest: string } | null {
  if (line.unit !== "piece") return null;
  const m = /^(filett[oi]|cm)\s+(?:di\s+|d')(.+)$/i.exec(line.name);
  return m ? { unitText: m[1]!.toLowerCase() === "cm" ? "cm" : "filetto", rest: m[2]! } : null;
}

/**
 * «Ricotta di pecora (salata, siciliana)»: the reader puts the parenthesis in the note, but here it
 * says which food it is. Only when name and parenthesis together are an alias as they are, of one food,
 * and never for a job done at home: «pomodori (pelati)» are not the canned ones.
 */
const DONE_AT_HOME_RE = /(?:pelat|grattugiat|tritat|macinat|lessat|cott|frullat)[oaie]/i;
function withParenthesis(index: MatcherIndex, line: LineInput): Found | null {
  const inside = /\(([^()]+)\)/.exec(line.rawText)?.[1];
  if (!inside || !line.name || DONE_AT_HOME_RE.test(inside)) return null;
  const name = `${line.name} ${inside}`.replace(/[,;\s]+/g, " ").trim();
  const ids = lookup(index, matchKey(name));
  return ids.length === 1 ? { ids, method: "alias", name, notes: [] } : null;
}

/** Written after the quantity, it still says which food it is: «tonno 200 g fresco» is not the canned one. */
const DECIDING_AFTER_RE = /(?:^|\s)(fresc(?:o|a|hi|he))(?=\s|$)/i;

/**
 * The name looked up for a line whose text goes on after the quantity (§6.1): name and words
 * together when they are one food («pasta 250 g fresca», «peperoncino 1 fresco»), else the name
 * alone («aglio 3 spicchi tritati»), unless the words decide the food: then the line asks. A way of
 * preparing that would change the food («pomodori 400 g pelati»: canned, or peeled at home?) is
 * proposed, and the line asks; «fresco» alone says what to buy, and is trusted.
 */
function matchLineName(index: MatcherIndex, line: LineInput, options: NameOptions): NameMatch {
  const bracketed = withParenthesis(index, line);
  if (bracketed) return decide(index, bracketed, bracketed.name, options);
  const whole = nameWithTextAfter(line);
  if (!whole) return matchName(index, line.name, options);
  const found = findByAlias(index, whole) ?? findByVariety(index, whole);
  if (!found && !DECIDING_AFTER_RE.test(whole.slice(line.name.length))) return matchName(index, line.name, options);
  const base = findByAlias(index, line.name) ?? findByVariety(index, line.name);
  const fresh = DECIDING_AFTER_RE.exec(whole.slice(line.name.length))?.[1];
  const trusted = fresh ? findByAlias(index, `${line.name} ${fresh}`) : null;
  const same = (ids: readonly string[] | undefined) => found?.ids.every((id) => ids?.includes(id));
  const changed = !!found && !!base && !same(base.ids) && !same(trusted?.ids);
  const m = decide(index, changed ? { ...found, weak: true } : found, whole, options);
  if (changed) m.candidates.push(...base.ids.filter((id) => !found.ids.includes(id)).map((id) => ({ id, score: 0.9 })));
  // The reader already put these words in the note.
  return { ...m, notes: m.notes.filter((n) => !whole.slice(line.name.length).toLowerCase().includes(n.toLowerCase())) };
}

/** The name under which a person's choice for the line is remembered (§3.4): with the words after the quantity. */
export const aliasNameOf = (line: Pick<LineInput, "rawText" | "name">): string => nameWithTextAfter(line) ?? line.name;

const fromFound = (index: MatcherIndex, line: LineInput, found: Found) => decide(index, found, found.name, { text: line.rawText, optional: line.optional });

/** The whole matcher for one line: its reading, the split, every name, the allergen check. */
export function matchLine(index: MatcherIndex, line: LineInput): LineMatch {
  if (isNotFood(line)) return { kind: "not-food", items: [] };
  const plus = splitByPlus(index, line);
  if (plus) return { kind: "food", items: plus };
  const split = splitByConjunction(index, line);
  if (split) return { kind: "food", items: split };

  const options = { text: line.rawText, optional: line.optional };
  const asFood = unitWordAsFood(index, line);
  if (asFood) {
    const m = fromFound(index, line, asFood.found);
    return { kind: "food", items: [item(line, asFood.name, m, { unit: "piece", unitText: null })] };
  }
  const unread = unreadUnit(line);
  let m = matchLineName(index, line, options);
  let name = line.name;
  if (unread && m.status !== "inferred" && !m.warning) {
    const rest = matchName(index, unread.rest, options);
    if (rest.status === "inferred" || rest.warning) [m, name] = [rest, unread.rest];
  }
  // A line saved before the reader knew it: «pasta sfoglia 1 rotolo rettangolare», with its 230 g.
  const packed = m.status !== "inferred" && !m.warning ? namePackage(line.name) : null;
  if (packed) {
    const rest = matchName(index, packed.name, options);
    if (rest.status === "inferred" || rest.warning) [m, name] = [{ ...rest, notes: [...rest.notes, packed.pack] }, packed.name];
  }
  const counted = unread && m.status === "inferred" ? { unit: null, unitText: unread.unitText } : {};
  if (m.status === "inferred" || m.warning) return { kind: "food", items: [item(line, name, m, counted)] };
  const can = inCan(index, line);
  if (can) return { kind: "food", items: [item(line, line.name, fromFound(index, line, can))] };
  const joined = joinedFoods(index, line, m);
  return { kind: "food", items: [item(line, line.name, joined ?? m)] };
}
