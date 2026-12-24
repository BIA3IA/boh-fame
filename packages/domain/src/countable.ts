/**
 * Foods a bare number counts (docs/algoritmi/alimenti.md §6.1): «cipolle 2» are two onions, «burro 80»
 * is not eighty butters. The reader has no catalogue (it also runs in the browser, before a save), so
 * the names are written here: those of the seed foods that are counted or have a weight per piece.
 * A test keeps the two lists equal. Any other food keeps its number in the note, without an amount.
 */
const split = (list: string) => list.split("|").map((s) => s.replace(/\s+/g, " ").trim());

export const COUNTABLE_FOODS: readonly string[] = split(`
  aglio | aglio fresco | albicocca | albicocche | albume | albumi | alloro | ananas | anice stellato | arance |
  arancia | arancia non trattata | avocado | bacca di ginepro | bacca di vaniglia | baccelli di vaniglia |
  baccello di vaniglia | bacche di ginepro | baguette | banana | banane | barbabietola | barbabietola rossa |
  barbabietole | barbabietole precotte | barbabietole rosse | batata | broccoletti | broccoli | broccolo | bun |
  buns | burrata | bustina di tè | bustine di tè | cachi | caco | carciofi | carciofo | carota | carote |
  cavolfiore | cavolfiore bianco | cavolfiori | cavolo bianco | cavolo cappuccio | cavolo cappuccio bianco |
  cavolo verza | cetrioli | cetriolo | chiara d'uovo | chiare d'uovo | chiodi di garofano | chiodo di garofano |
  cipolla | cipolla bianca | cipolla di tropea | cipolla dorata | cipolla fresca | cipolla rossa | cipolle |
  cipolle dorate | cipolle rosse | cipolline fresche | cipollotti | cipollotti freschi | cipollotto | cipollotto
  fresco | clementina | clementine | cocco | cocco fresco | cosce di pollo | coscia di pollo | costa di sedano |
  coste di sedano | cotechini | cotechino | crosta di parmigiano | crosta di parmigiano reggiano | croste di
  parmigiano | croste di parmigiano reggiano | dadi da brodo | dado | dado da brodo | dado vegetale | faraona |
  faraona intera | faraone | fette di formaggio | fichi | fichi freschi | fico | filone | filone di pane | finocchi | finocchio |
  fiordilatte | fiore di zucca | fiori di zucca | fiori di zucchina | fiori di zucchine | foglia di alloro |
  foglie di alloro | foglie di verza | formaggio a fette | formaggio fuso a fette | formaggio per toast | fusi di pollo | fuso di pollo | ginepro | indivia scarola | insalata |
  insalata scarola | kaki | kiwi | lattuga | lattuga romana | lattughe | lime | limetta | limette | limone |
  limone non trattato | limoni | limoni non trattati | loti | luganega | mandarini | mandarino | manghi | mango |
  mango maturo | mela | melagrana | melagrane | melanzana | melanzane | mele | mele golden | mele renette |
  melograni | melograno | melone | melone cantalupo | melone retato | meloni | michette | mozzarella | mozzarella
  di bufala | mozzarella di bufala campana | mozzarella fiordilatte | mozzarelle | nettarina | nettarine | noce di cocco | noci
  di cocco | ossibuchi | ossibuchi di vitello | ossobuchi | ossobuco | ossobuco di vitello | pane arabo | pane per
  hamburger | pane pita | panini | panini per hamburger | panino | pastinaca | pastinache | patata | patata
  americana | patata dolce | patate | patate a pasta gialla | patate americane | patate dolci | patate novelle |
  peperoncini freschi | peperoncino | peperoncino fresco | peperone | peperoni | pera | pere | pesca | pesca
  nettarina | pesca noce | pesche | pesche nettarine | pesche noci | petonciani | petonciano | piadina | piadina
  romagnola | piadine | piadine messicane | pita | polli | polli interi | pollo | pollo intero | pollo ruspante |
  pomodori | pomodori ciliegino | pomodori da insalata | pomodori datterini | pomodori di pachino | pomodori
  maturi | pomodori pachino | pomodori ramati | pomodorini | pomodorini ciliegino | pomodorini datterini |
  pomodorino | pomodoro | pomodoro di pachino | pomodoro pachino | pomodoro ramato | pompelmi | pompelmo | porri |
  porro | prugna | prugne | prugne fresche | radicchio | radicchio rosso | rapa rossa | rape rosse | ravanelli |
  ravanello | rosetta | rosette | salsicce | salsicce di francoforte | salsiccia | salsiccia di maiale | salsiccia
  luganega | scalogna | scalogne | scalogni | scalogno | scarola | scarole | sedano | sedano di verona | sedano
  rapa | sfilatino | sottiletta | sottilette | sovracosce di pollo | sovracoscia di pollo | spicchio d'aglio | stinchi di maiale | stinco di
  maiale | susina | susine | tortilla | tortilla di frumento | tortillas | tuorli | tuorli d'uovo | tuorlo |
  tuorlo d'uovo | tè | tè nero | tè verde | uova | uova di quaglia | uova grandi | uova intere | uova medie | uovo
  | uovo di quaglia | uovo intero | vaniglia | verza | verze | wrap | wurstel | wurstel di maiale | wurstel di
  pollo | würstel | zampone | zucchina | zucchine | burger bun | burger buns | cosce e sovracosce di pollo | cotechino precotto | pane da hamburger |
  pane per burger | panini da hamburger | panini per burger | sovracosce e cosce di pollo | uova sbattute | uovo sbattuto
`);

/** Varieties and places of those foods: «cipolle di Tropea 2», «peperoni gialli 2». */
export const COUNTABLE_VARIETIES: readonly string[] = split(`
  a pasta bianca | a pasta gialla | abate | annurca | annurche | bianca | bianche | bianco | bianco piacentino |
  bourbon | calabrese | camone | cantalupo | cappuccina | chiara | chiare | ciliegini | ciliegino | conference |
  corno di toro | coscia | costa d'amalfi | costoluti | costoluto | cuore di bue | datterini | datterino | decana
  | del piennolo | della sila | di amalfi | di avezzano | di calabria | di cannara | di castelfranco | di certaldo
  | di chioggia | di giarratana | di pachino | di paestum | di romagna | di senise | di sicilia | di siracusa | di
  sorrento | di sulmona | di treviso | di tropea | di vessalico | di voghiera | dorata | dorate | friggitelli |
  friggitello | fuji | gala | gentile | gialla | gialle | gialli | giallo | golden | granny smith | iceberg |
  insalatari | insalataro | jalapeño | kaiser | lunga | lunghe | mammola | mammole | moro | navel | nera | nere |
  novella | novelle | ovale | ovali | ovali nere | pachino | perlina | perline | piccadilly | pink lady | precoce
  | ramata | ramate | ramati | ramato | ratte | renetta | renette | retato | roma | romana | romanesca |
  romanesche | romaneschi | romanesco | rosa | rossa | rosse | rossi | rosso | rosso di nubia | rosso di sulmona |
  royal gala | san marzano | sanguinella | sanguinelle | saturnia | scura | scure | smith | spinosi | spinoso |
  stark | tabacchiera | tabacchiere | tardivo | tarocco | tonda | tonde | trevisano | trocadero | trombetta |
  trombette | variegato | verde | verdi | viola | violetta | violette | violetti | violetto | washington |
  williams
`);

/** «Di» before a vowel as an elision, as in the matcher's key. */
const key = (s: string) => s.replace(/\bdi\s+(?=[aeiouàèéìòù])/g, "d'");
/** «Peperoncini» alone is not a name in the seed: like the singular, it may be fresh or dried, and the line asks. */
const NAMES: ReadonlySet<string> = new Set([...COUNTABLE_FOODS.map(key), "peperoncini"]);
/** What may follow the name without making another food. Never «in polvere», «secco», «sott'olio». */
const TAIL_RE = new RegExp(
  String.raw`\s+(?:` +
    [
      ...COUNTABLE_VARIETIES.map(key),
      String.raw`(?:ross|giall|bianc|ner|dorat|ramat)(?:o|a|i|e|hi|he)`, String.raw`verd[ei]`, "viola",
      String.raw`(?:molto\s+)?(?:piccol[oaie]|medi[oaie]?|grand[ei]|gross[oaie]|matur[oaie]|fresc(?:o|a|hi|he)|inter[oaie]|pulit[oaie]|sbucciat[oaie])`,
      String.raw`non\s+trattat[oaie]`, String.raw`biologic(?:o|a|i|he)`, "bio", String.raw`(?:categoria|cat\.?)\s+a`,
      String.raw`da\s+(?:grattugiare|pulire|sbucciare|denocciolare|spremere)`, String.raw`(?:di\s+)?bourbon`,
    ].join("|") +
    ")$",
);

/** `name` as `normalizeIngredientName` leaves it. The whole name must be known: «cipolla in polvere» is not counted. */
export function isCountableFood(name: string): boolean {
  let rest = key(name);
  for (;;) {
    if (NAMES.has(rest)) return true;
    const shorter = rest.replace(TAIL_RE, "");
    if (shorter === rest) return false;
    rest = shorter;
  }
}
