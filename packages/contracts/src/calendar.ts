import { z } from "zod";
import { Allergen, ALLERGEN_KEYS, DietaryLimits } from "./dietary.ts";
import { MemberRef } from "./houses.ts";
import { Category } from "./recipes.ts";
import { Id, Timestamp } from "./primitives.ts";
import { RecipeSummary } from "./recipes.ts";

/**
 * The calendar (docs/algoritmi/calendario.md, appendice A.5). Step 1 is the personal
 * calendar: recipe and free meals, people, note, move, swap, copy, delete with «Annulla».
 * Step 2 adds the house calendars, their meals in «Mie», who put each meal and the recipes
 * no longer shared. Step 3 adds «A tavola»: who is at the table, «Non ci sono», the guests
 * and the warning «Qualcuno a tavola non può mangiarla». Fields of the later steps
 * (comments, cooked, lists, leftovers) arrive with them.
 */

/** The five places of a day, in this order (§3.2). */
export const MEAL_SLOTS = ["breakfast", "lunch", "snack", "dinner", "dessert"] as const;
export const MealSlot = z.enum(MEAL_SLOTS);
export type MealSlot = z.infer<typeof MealSlot>;

/** Lunch and dinner always show; the others show when they hold something or are pinned. */
export const ALWAYS_SHOWN_SLOTS: readonly MealSlot[] = ["lunch", "dinner"];
export const OPTIONAL_SLOTS = ["breakfast", "snack", "dessert"] as const;

export const MealKind = z.enum(["recipe", "free", "leftovers", "undecided"]);
export type MealKind = z.infer<typeof MealKind>;

/** The numbers of §11; the API and the page read them from here. */
export const CALENDAR_LIMITS = {
  /** Live meals in one place of a day. */
  mealsPerSlot: 3,
  /** Writes are accepted from this many days ago… */
  writeDaysBack: 14,
  /** …to this many days ahead, in Rome. */
  writeDaysAhead: 180,
  /** Days one read may cover (a month view, no more). */
  readDays: 42,
  /** Days «Riempi i giorni vuoti» fills at once (§4.3). */
  fillDays: 14,
  freeText: 80,
  note: 200,
  servingsMin: 1,
  servingsMax: 50,
  /** An open house calendar asks for changes this often (§10)… */
  housePollSeconds: 15,
  /** …and the personal one, only for someone in a house (it shows the house meals). */
  personalPollSeconds: 60,
  /** Guests at the table of one meal (condivisione.md §7.3): like a house. */
  guestsPerMeal: 6,
  /** A guest's name, optional. */
  guestName: 40,
  /** A guest's needs are cleared this many days after the meal's day; «Luca (ospite)» stays. */
  guestNeedsDays: 7,
  /** «Annulla» on the page lasts this long… */
  undoSeconds: 10,
  /** …and the server accepts the restore for this long, so a slow network doesn't lose it. */
  restoreMinutes: 10,
  /** A comment: plain text, 1–500 characters (§7.2)… */
  commentLength: 500,
  /** …the page shows how many are left from this many on (§13.4)… */
  commentCounterFrom: 400,
  /** …at most this many on a meal (deleted ones don't count)… */
  commentsPerMeal: 50,
  /** The last comment, as the closed thread of a meal shows it: cut at this many characters. */
  commentPreview: 80,
  /** …written until this many days after the meal's day; after that they are only read. */
  commentDaysAfter: 7,
  /** «Nuovi» counts the meals from this many days ago on: an old meal doesn't keep it lit (§7.6). */
  unreadDaysBack: 7,
  /** One's own deleted comment comes back with «Annulla» on the server for this long (A.1). */
  commentRestoreHours: 24,
  /** Open options in a meal to be decided (calendario-proposte.md §4.1, §10)… */
  openOptionsPerMeal: 6,
  /** …and of one person in a house meal; in the personal calendar all six. */
  openOptionsPerPerson: 4,
  /** Times a meal can go back to be decided. */
  voteRoundsPerMeal: 10,
  /** Spins of the wheel for a meal, in all its rounds and the undone ones too. */
  wheelDrawsPerMeal: 20,
  /** «Annulla» of a decision, on the server; on the page it lasts `undoSeconds`. */
  decisionUndoMinutes: 10,
  /** The only hours of the calendar, in Rome (calendario-proposte.md §5.5): «La sera prima»… */
  closeEveningBeforeHour: 20,
  /** …and «La mattina stessa». */
  closeMorningOfHour: 10,
  /** «Giovedì cena è rimasta da decidere» stays on top this many days after the meal (§5.6, §9.3). */
  leftUndecidedDays: 7,
  /** «Ho cucinato», «Segna come non cucinato» and «L'hai cucinato?»: from this many days ago… (calendario.md §9.1, §9.3) */
  cookDaysBack: 7,
  /** …to this many days ahead: who cooks the evening before. */
  cookDaysAhead: 1,
  /** Leftovers are eaten at most this many days after their meal (§5). We don't say how long they keep. */
  leftoversDays: 7,
} as const;

/** A real day (no 2026-02-30), "YYYY-MM-DD". */
export const IsoDate = z.iso.date();

const Servings = z.int().min(CALENDAR_LIMITS.servingsMin).max(CALENDAR_LIMITS.servingsMax);
const FreeText = z.string().trim().min(1, "Scrivi qualcosa").max(CALENDAR_LIMITS.freeText, `Al massimo ${CALENDAR_LIMITS.freeText} caratteri`);
/** An empty note is no note. */
const Note = z
  .string()
  .trim()
  .max(CALENDAR_LIMITS.note, `Al massimo ${CALENDAR_LIMITS.note} caratteri`)
  .nullable()
  .transform((v) => (v ? v : null));

export const CalendarSettings = z.object({
  /** Optional places shown even when empty («Mostra sempre: colazione»). */
  pinnedSlots: z.array(z.enum(OPTIONAL_SLOTS)).max(3),
  /** «Nei giorni feriali, al massimo N minuti» (§4.2): used by the suggestions and by «Riempi i giorni vuoti». */
  weekdayMaxMinutes: z.int().min(5).max(600).nullable(),
});
export type CalendarSettings = z.infer<typeof CalendarSettings>;

/**
 * What a rule can ask for: the recipe categories, and «pesce», which is read from the ingredients
 * (a recipe with fish and no meat), because no category says it.
 */
export const RULE_FOODS = [...Category.options, "pesce"] as const;
export const RuleFood = z.enum(RULE_FOODS);
export type RuleFood = z.infer<typeof RuleFood>;

/** The places that can have a rule: «dolce» already takes only `dolci` (§4.2). */
export const RULE_SLOTS = ["breakfast", "lunch", "snack", "dinner"] as const;
export type RuleSlot = (typeof RULE_SLOTS)[number];

const RulePlace = z.object({
  slot: z.enum(RULE_SLOTS),
  /** 0 Monday … 6 Sunday; null: every day. A day's own rule takes the place of the every-day one. */
  weekday: z.int().min(0).max(6).nullable(),
});

/** «Venerdì a cena: pesce» (§14 step 10): only recipes that are at least one of these are proposed there. */
export const CalendarRule = RulePlace.extend({ id: Id, foods: z.array(RuleFood).min(1) });
export type CalendarRule = z.infer<typeof CalendarRule>;

/** PUT /calendars/:id/rules: one rule per place and day, so saving again changes it. */
export const CalendarRulePut = RulePlace.extend({
  foods: z
    .array(RuleFood)
    .min(1, "Scegli almeno una cosa")
    .max(RULE_FOODS.length)
    .transform((foods) => RULE_FOODS.filter((f) => foods.includes(f))),
});
export type CalendarRulePut = z.input<typeof CalendarRulePut>;

export const CalendarRules = z.object({ rules: z.array(CalendarRule) });
export type CalendarRules = z.infer<typeof CalendarRules>;

export const CalendarSummary = z.object({
  id: Id,
  owner: z.discriminatedUnion("kind", [z.object({ kind: z.literal("me") }), z.object({ kind: z.literal("house"), houseId: Id, houseName: z.string() })]),
  settings: CalendarSettings,
  /** «Regole dei pasti», by place, the every-day one first. Missing from an older server. */
  rules: z.array(CalendarRule).optional(),
  /**
   * The pantry «Ho cucinato» takes from (calendario.md §9.2): the chosen one, or the only one there
   * is (`chosen: false`); null when there is none or there are several to pick from. `houseName`:
   * null for one's own. Missing from an older server, like `pantryNotice`.
   */
  pantry: z.object({ id: Id, name: z.string(), houseId: Id.nullable(), houseName: z.string().nullable(), chosen: z.boolean() }).nullable().optional(),
  /** `left_house`: the pantry it used was of a house one left; none is used until another is chosen. */
  pantryNotice: z.enum(["left_house"]).nullable().optional(),
  version: z.int(),
});
export type CalendarSummary = z.infer<typeof CalendarSummary>;

export const CalendarList = z.object({ items: z.array(CalendarSummary) });
export type CalendarList = z.infer<typeof CalendarList>;

/** PATCH /calendars/:id: pinned places, weekday max minutes and/or the pantry (null: back to the only one there is). */
export const CalendarPatch = z
  .object({
    expectedVersion: z.int().nonnegative(),
    pinnedSlots: z
      .array(z.enum(OPTIONAL_SLOTS))
      .max(3)
      .transform((v) => [...new Set(v)])
      .optional(),
    weekdayMaxMinutes: z.int().min(5).max(600).nullable().optional(),
    pantryId: Id.nullable().optional(),
  })
  .refine((v) => v.pinnedSlots !== undefined || v.weekdayMaxMinutes !== undefined || v.pantryId !== undefined, "Niente da cambiare");
export type CalendarPatch = z.input<typeof CalendarPatch>;

/** When the vote on a house meal closes by itself (calendario-proposte.md §5.5); `manual`: never. */
export const VOTE_CLOSE_RULES = ["evening_before", "morning_of", "manual"] as const;
export const VoteCloseRule = z.enum(VOTE_CLOSE_RULES);
export type VoteCloseRule = z.infer<typeof VoteCloseRule>;

/** A new option of a meal to be decided (calendario-proposte.md §4.2): a recipe or a short free text. */
const RecipeOptionInput = z.object({ kind: z.literal("recipe"), recipeId: Id });
const FreeOptionInput = z.object({ kind: z.literal("free"), text: FreeText });

/** `again` is «Riproponi»: a discarded option of the same meal, copied as a new one (§7.2). */
export const OptionInput = z.discriminatedUnion("kind", [RecipeOptionInput, FreeOptionInput, z.object({ kind: z.literal("again"), optionId: Id })]);
export type OptionInput = z.input<typeof OptionInput>;

/** POST /calendars/:id/meals (Idempotency-Key). */
export const MealCreate = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("recipe"),
    date: IsoDate,
    slot: MealSlot,
    recipeId: Id,
    /**
     * null: in a house calendar the people follow who is at the table (§3.3); in the personal
     * one, the recipe's own people when its yield is in people, otherwise 2. A number is that
     * number, by hand.
     */
    servings: Servings.nullable().default(null),
    note: Note.default(null),
  }),
  z.object({ kind: z.literal("free"), date: IsoDate, slot: MealSlot, text: FreeText, note: Note.default(null) }),
  /**
   * «Cucina anche per un altro pasto» (§5): what is left of a recipe meal of the same calendar, at most
   * `leftoversDays` after it. That meal buys and cooks for these people too.
   */
  z.object({ kind: z.literal("leftovers"), date: IsoDate, slot: MealSlot, leftoversOfMealId: Id, servings: Servings, note: Note.default(null) }),
  /** A meal to be decided, with its first options or none (at most 4 in a house, 6 in the personal calendar). */
  z.object({
    kind: z.literal("undecided"),
    date: IsoDate,
    slot: MealSlot,
    /** null: who is at the table, in a house; in the personal calendar, decided with the recipe. */
    servings: Servings.nullable().default(null),
    note: Note.default(null),
    options: z.array(z.discriminatedUnion("kind", [RecipeOptionInput, FreeOptionInput])).max(CALENDAR_LIMITS.openOptionsPerMeal).default([]),
    /** Only in a house; without it, «La sera prima» or what is still ahead (§5.5). */
    closeRule: VoteCloseRule.optional(),
  }),
]);
export type MealCreate = z.input<typeof MealCreate>;

/**
 * PATCH /meals/:id. A new day or place puts the meal at the end of it unless `position`
 * says where; `position` alone reorders inside the place. `recipeId` only on a recipe
 * meal, `text` only on a free one. `servings` by hand detaches the people from the table;
 * `followTable: true` («Segui chi è a tavola») attaches them again, only in a house calendar
 * and not together with `servings`. A new day empties «Non ci sono» (§4.4). `closeRule` only on a
 * house meal to be decided; without it, a new day moves the deadline by the same rule.
 * Only on leftovers: `leftoversOfMealId` links them to another meal, `kind: "free"` makes them a free
 * entry (with `text`, or the title they have), without people.
 */
export const MealUpdate = z
  .object({
    expectedVersion: z.int().nonnegative(),
    date: IsoDate.optional(),
    slot: MealSlot.optional(),
    position: z.int().min(0).max(CALENDAR_LIMITS.mealsPerSlot - 1).optional(),
    recipeId: Id.optional(),
    servings: Servings.optional(),
    followTable: z.boolean().optional(),
    text: FreeText.optional(),
    note: Note.optional(),
    closeRule: VoteCloseRule.optional(),
    leftoversOfMealId: Id.optional(),
    kind: z.literal("free").optional(),
  })
  .refine((v) => !(v.kind === "free" && (v.leftoversOfMealId !== undefined || v.servings !== undefined || v.followTable !== undefined || v.recipeId !== undefined)), {
    message: "Una voce libera è solo un testo",
    path: ["kind"],
  })
  .refine((v) => Object.keys(v).some((k) => k !== "expectedVersion"), "Niente da cambiare")
  .refine((v) => !(v.servings !== undefined && v.followTable === true), { message: "O le persone a mano, o chi è a tavola", path: ["followTable"] });
export type MealUpdate = z.input<typeof MealUpdate>;

export const MealRef = z.object({ id: Id, expectedVersion: z.int().nonnegative() });

/** POST /meals/swap: two meals of the same calendar trade places, both or neither. */
export const MealSwap = z.object({ first: MealRef, second: MealRef }).refine((v) => v.first.id !== v.second.id, "Scegli due pasti diversi");
export type MealSwap = z.infer<typeof MealSwap>;

/**
 * POST /meals/:id/copy (Idempotency-Key): the same meal in another day and place, at its end.
 * `optionIds`, only for a meal to be decided: which open options go in the copy. Without it all
 * of them go, if they fit (4 in a house); nothing is ever left out in silence (§4.1, §7.3).
 */
export const MealCopy = z.object({
  date: IsoDate,
  slot: MealSlot,
  optionIds: z
    .array(Id)
    .max(CALENDAR_LIMITS.openOptionsPerMeal)
    .refine((v) => new Set(v).size === v.length, "Ogni opzione una volta sola")
    .optional(),
});
export type MealCopy = z.infer<typeof MealCopy>;

/**
 * What a guest can't eat (condivisione.md §7.3): only from the list of #24, the fourteen
 * allergens and catalogue ingredients, never free text about someone's health.
 */
export const GuestNeeds = z.object({
  allergens: z.array(Allergen),
  avoidedIngredients: z.array(z.object({ id: Id, name: z.string() })),
});
export type GuestNeeds = z.infer<typeof GuestNeeds>;

/** POST /meals/:id/guests (Idempotency-Key): a person without an account at the table of a house meal. */
export const MealGuestCreate = z.object({
  /** «Luca»; empty is no name, and the page says «Un ospite». */
  name: z
    .string()
    .trim()
    .max(CALENDAR_LIMITS.guestName, `Al massimo ${CALENDAR_LIMITS.guestName} caratteri`)
    .nullable()
    .default(null)
    .transform((v) => (v ? v : null)),
  allergens: z.array(Allergen).max(ALLERGEN_KEYS.length).default([]),
  avoidedIngredientIds: z.array(Id).max(DietaryLimits.avoidedIngredients).default([]),
});
export type MealGuestCreate = z.input<typeof MealGuestCreate>;

export const MealGuest = z.object({
  id: Id,
  name: z.string().nullable(),
  /** Written by who reads: only they see the needs (condivisione.md §7.3). */
  mine: z.boolean(),
  /**
   * The needs, to who wrote them only; null to everyone else, and to them too once cleared
   * (7 days after the meal) or when there were none.
   */
  needs: GuestNeeds.nullable(),
});
export type MealGuest = z.infer<typeof MealGuest>;

/** A member at a house table, by the name they use in the house. */
export const TablePerson = z.object({
  memberId: Id,
  name: z.string(),
  /** false: left or removed since, «(non è più in casa)» (§6). */
  inHouse: z.boolean(),
  /** The reader. */
  me: z.boolean(),
});
export type TablePerson = z.infer<typeof TablePerson>;

/**
 * «A tavola» of a house meal (§6, condivisione.md §7.1): the members in the house that day,
 * split into who is there and who said «Non ci sono», and the guests. Never anyone's
 * allergies or foods: only the reader's own guests carry their needs.
 */
export const MealTable = z.object({
  present: z.array(TablePerson),
  absent: z.array(TablePerson),
  guests: z.array(MealGuest),
  /** Members present plus guests: the people of a meal that follows the table. */
  size: z.int().nonnegative(),
});
export type MealTable = z.infer<typeof MealTable>;

/** PUT /meals/:id/table/:memberId (`me` for oneself): a value, not a toggle; sending it twice changes nothing. */
export const MealTablePut = z.object({ present: z.boolean() });
export type MealTablePut = z.infer<typeof MealTablePut>;

/**
 * Someone at the table can't eat the recipe (§6), computed at every read, never saved.
 * `you`: what the reader can't eat in it, their own detail («Contiene: arachidi»), when they
 * are at the table. `yourGuests`: the reader's own guests who can't eat it. `someone`: a
 * member or a guest written by someone else can't, and there are at least two such people
 * at the table besides the reader, so the warning never points at one person
 * (condivisione.md §7.1). Never who, never what.
 */
export const MealWarning = z.object({
  you: z.array(z.string()).nullable(),
  yourGuests: z.array(Id),
  someone: z.boolean(),
});
export type MealWarning = z.infer<typeof MealWarning>;

/** An open shopping list a meal is in: «In lista: Spesa di sabato» (§8.3). */
export const ListedIn = z.object({ id: Id, name: z.string() });
export type ListedIn = z.infer<typeof ListedIn>;

/**
 * How a meal was decided (calendario-proposte.md §3.3). `chosen`: by hand; `vote`: by hand, the one
 * option ahead; `deadline`: the vote closed by itself; `wheel`: someone spun it; `deadline_wheel`:
 * the vote closed on a tie and the server spun it.
 */
export const DECIDED_HOW = ["chosen", "vote", "wheel", "deadline", "deadline_wheel"] as const;
export const DecidedHow = z.enum(DECIDED_HOW);
export type DecidedHow = z.infer<typeof DecidedHow>;

export const MEAL_OPTION_STATUSES = ["open", "chosen", "discarded", "withdrawn"] as const;
export const MealOptionStatus = z.enum(MEAL_OPTION_STATUSES);
export type MealOptionStatus = z.infer<typeof MealOptionStatus>;

const OptionBase = z.object({
  id: Id,
  kind: z.enum(["recipe", "free"]),
  /** The recipe's current title while the reader can open it, otherwise the saved one; the free text. */
  title: z.string(),
  /** null for a free text; `unavailable` as in a meal (§4.5). */
  recipe: z.object({ id: Id.nullable(), slug: z.string().nullable(), available: z.boolean(), unavailable: z.enum(["gone", "not_shared"]).nullable() }).nullable(),
  /** What the meal was before «Proponi un'alternativa» (§3.4). */
  wasMeal: z.boolean(),
  /** null in the personal calendar. */
  proposedBy: MemberRef.nullable(),
  mine: z.boolean(),
  /** It can win: false for a recipe that isn't there any more. */
  selectable: z.boolean(),
});

/** Ahead, tied with others for the most votes, or neither (§5.4); both take at least a vote. */
export const OptionStanding = z.enum(["leading", "tied", "none"]);
export type OptionStanding = z.infer<typeof OptionStanding>;

/** Who said «Mi va». In a house the names are shown (§5.3); never who didn't vote. */
export const OptionVoter = MemberRef.extend({
  me: z.boolean(),
  /** Who proposed the option: two people of a house may have had the same name, so the page doesn't compare names. */
  proposer: z.boolean(),
  /** false: not at the table, or not in the house any more; the vote stays and counts again when they are back. */
  counts: z.boolean(),
});
export type OptionVoter = z.infer<typeof OptionVoter>;

/** An open option of a meal to be decided, as the reader sees it. */
export const MealOption = OptionBase.extend({
  /** null in the personal calendar. */
  votes: z
    .object({
      /** Only the ones that count (§5.4). */
      count: z.int().nonnegative(),
      voters: z.array(OptionVoter),
      mine: z.boolean(),
    })
    .nullable(),
  standing: OptionStanding,
  /** Someone at the table can't eat it: the same private object as a meal's. */
  warning: MealWarning.nullable(),
  /** «Ritira»: one's own. */
  canWithdraw: z.boolean(),
  /** «Togli»: someone else's, for who manages the house. */
  canRemove: z.boolean(),
});
export type MealOption = z.infer<typeof MealOption>;

/** The open round of a meal to be decided. */
export const MealVote = z.object({
  round: z.int().positive(),
  /** One can propose and vote: until the deadline is being applied, and never after the meal's day (§5.6). */
  open: z.boolean(),
  /** null in the personal calendar: there is no deadline there. */
  closeRule: VoteCloseRule.nullable(),
  closesAt: Timestamp.nullable(),
  /** The deadline is past and the server is about to close: «Si sta decidendo…». */
  closing: z.boolean(),
  /** At the table, and no «Mi va» on any option yet (§9.5). */
  awaitingMyVote: z.boolean(),
  /** Only the open ones: in a house by votes (§5.4), otherwise in the order they were proposed. */
  options: z.array(MealOption),
});
export type MealVote = z.infer<typeof MealVote>;

/** What the wheel turns on: the options tied for the most votes, or every one that can win (§6.1). */
export const WHEEL_SCOPES = ["tied", "all"] as const;
export const WheelScope = z.enum(WHEEL_SCOPES);
export type WheelScope = z.infer<typeof WheelScope>;

/**
 * A spin of the wheel for a meal (§6.3): drawn once by the server and saved, so every page turns the
 * same wheel to the same slice. The titles are the ones of that moment; never who proposed them.
 */
export const MealWheelDraw = z.object({
  id: Id,
  /** 1, 2… in the meal, whatever the round. */
  seq: z.int().positive(),
  round: z.int().positive(),
  scope: WheelScope,
  /** The slices, clockwise from the top. */
  entries: z.array(z.object({ optionId: Id, kind: z.enum(["recipe", "free"]), title: z.string() })),
  winnerIndex: z.int().nonnegative(),
  /** Spun by the deadline, on a tie (§5.5). */
  automatic: z.boolean(),
  /** null in the personal calendar and when nobody did. */
  drawnBy: MemberRef.nullable(),
  /** Its decision was taken back: it only stays in the history. */
  undone: z.boolean(),
  createdAt: Timestamp,
});
export type MealWheelDraw = z.infer<typeof MealWheelDraw>;

export const MealDecision = z.object({
  round: z.int().positive(),
  how: DecidedHow,
  at: Timestamp,
  /** null in the personal calendar and when nobody did: the deadline. */
  by: MemberRef.nullable(),
  /** «3 voti su 3», as it was then: votes for the chosen option, and members at the table. null without votes. */
  tally: z.object({ votes: z.int().nonnegative(), members: z.int().nonnegative() }).nullable(),
  /** «Annulla» until then; null when the meal changed after the decision. */
  undoUntil: Timestamp.nullable(),
  /** Which decision «Annulla» takes back (A.9). */
  decidedVersion: z.int().nonnegative(),
});
export type MealDecision = z.infer<typeof MealDecision>;

/**
 * Why leftovers no longer count for the meal they come from (§5): it is gone (or no longer a recipe), it
 * is now after them, more than seven days before, back to be decided, or skipped.
 */
export const LeftoversProblem = z.enum(["gone", "after", "too_far", "undecided", "skipped"]);
export type LeftoversProblem = z.infer<typeof LeftoversProblem>;

export const Meal = z.object({
  id: Id,
  calendarId: Id,
  date: IsoDate,
  slot: MealSlot,
  position: z.int(),
  kind: MealKind,
  /** The recipe's current title while it is available, otherwise the saved one; the free text. */
  title: z.string(),
  /**
   * null for a free meal. `available: false`: deleted (`id` null, «non più disponibile») or no
   * longer readable where the meal is: in a house calendar a private recipe whose share went
   * («non più condivisa», §3.3), in the personal one a recipe that stopped being public.
   */
  recipe: z
    .object({
      id: Id.nullable(),
      available: z.boolean(),
      unavailable: z.enum(["gone", "not_shared"]).nullable(),
      slug: z.string().nullable(),
      yieldInServings: z.boolean(),
      imageUrl: z.string().nullable(),
      imageAlt: z.string().nullable(),
      categories: z.array(Category),
    })
    .nullable(),
  /** Never null for a recipe or for leftovers: there is always a default (§3.3). null for a free meal. */
  servings: z.int().nullable(),
  followTable: z.boolean(),
  note: z.string().nullable(),
  /** Who put it, in a house calendar (condivisione.md §6.1); null in the personal one. */
  createdBy: MemberRef.nullable(),
  /**
   * Comments live on both personal and house meals. Personal unread is always zero.
   * Nullable for compatibility with clients from before step C.
   */
  comments: z
    .object({
      count: z.int().nonnegative(),
      unread: z.int().nonnegative(),
      unreadWritten: z.int().nonnegative(),
      open: z.boolean(),
      /**
       * «Giulia: compro io il pesce» under a thread still closed (calendario-giornaliero.md §6.1): the
       * newest comment one can still read, on one line and cut short; null when there is none, never
       * one taken away or deleted. Missing from an older server.
       */
      last: z.object({ author: z.lazy(() => MealCommentAuthor), body: z.string() }).nullable().optional(),
    })
    .nullable(),
  /** «A tavola», for a house meal (in its calendar and in «Mie»); null for a personal one. */
  table: MealTable.nullable(),
  /** A recipe meal of a house that someone at the table can't eat; null when nothing to say. */
  warning: MealWarning.nullable(),
  /** The open options of a meal to be decided; null for every other meal. */
  vote: MealVote.nullable(),
  /** How the meal was decided, until its recipe or text is changed by hand (calendario-proposte.md §3.3). */
  decided: MealDecision.nullable(),
  /** «Opzioni scartate (3)»: read with GET /meals/:id/options/history. */
  discardedCount: z.int().nonnegative(),
  /**
   * How many times the wheel was spun for this meal, and the last one, undone or not: a page left
   * open turns when it finds a new one (§6.3). null: never. Missing from an older server.
   */
  wheel: z.object({ draws: z.int().positive(), last: MealWheelDraw }).nullable().optional(),
  /**
   * «Cucinato da Giulia» (calendario.md §9.1): when and, in a house, by whom; null while not cooked.
   * `inMyHistory`: the reader has this cooking in their own Storico. Missing from an older server.
   */
  cooked: z.object({ at: Timestamp, by: MemberRef.nullable(), inMyHistory: z.boolean() }).nullable().optional(),
  /** «No» to «L'hai cucinato?» (§9.3): «saltato». Missing from an older server. */
  skipped: z.boolean().optional(),
  /** Leftovers only (§5): the live meal they come from; null for the others and once it is gone. Missing from an older server. */
  leftoversOf: z
    .object({
      id: Id,
      date: IsoDate,
      slot: MealSlot,
      title: z.string(),
      /** Cooked already: the shopping doesn't change any more. */
      cooked: z.boolean(),
      /** Whether its recipe can still be read there, and so bought. */
      available: z.boolean(),
    })
    .nullable()
    .optional(),
  /** Leftovers only: why that meal is not bought and cooked for them too; null while it is. */
  leftoversProblem: LeftoversProblem.nullable().optional(),
  /** A recipe meal: the leftovers it is cooked for too, in order. */
  leftovers: z.array(z.object({ id: Id, date: IsoDate, slot: MealSlot, servings: z.int() })).optional(),
  /** A recipe meal: its people plus those of its leftovers or, once cooked, the people it was cooked for. */
  cookFor: z.int().nullable().optional(),
  /** House meals shown in «Mie» are read-only there: they change in the house calendar (§3.1). */
  readOnly: z.boolean(),
  /** The house of a house meal, in its calendar and in «Mie»; null for a personal meal. */
  houseId: Id.nullable(),
  houseName: z.string().nullable(),
  /** The open lists it is in, among those the reader can see. Missing from an older server. */
  inLists: z.array(ListedIn).optional(),
  version: z.int(),
  createdAt: Timestamp,
  updatedAt: Timestamp,
});
export type Meal = z.infer<typeof Meal>;

/**
 * Every day of the range, with its meals by place and position. In the personal calendar the
 * meals of the houses one is at the table of come after one's own in each place, read-only.
 */
export const CalendarDays = z.object({
  calendar: CalendarSummary,
  from: IsoDate,
  to: IsoDate,
  /** Today in Rome, and the window in which meals can be written (§11). */
  today: IsoDate,
  writableFrom: IsoDate,
  writableTo: IsoDate,
  days: z.array(
    z.object({
      date: IsoDate,
      meals: z.array(Meal),
      /**
       * House calendars: how many members are at the table that day (in by then, not yet gone),
       * the people of a new meal that follows the table (§3.3). `null` in the personal calendar.
       */
      tableSize: z.int().nonnegative().nullable(),
    }),
  ),
  /**
   * House calendars (§7.6): the comments new for the reader on the meals from 7 days ago on, in
   * any week, and the first meal holding some (for «Vedi»). null in the personal calendar.
   */
  unreadComments: z.object({ total: z.int().nonnegative(), written: z.int().nonnegative(), first: z.object({ mealId: Id, date: IsoDate }).nullable() }).nullable(),
  /** This calendar's meals of the last 7 days still to be decided, in any week, the latest first (calendario-proposte.md §5.6). */
  leftUndecided: z.array(z.object({ mealId: Id, date: IsoDate, slot: MealSlot })),
  /**
   * «Lunedì: carbonara. L'hai cucinato?» (calendario.md §9.3): this calendar's recipe meals of the
   * last 7 days neither cooked nor skipped, in any week, the latest first. Missing from an older server.
   */
  toConfirm: z.array(z.object({ mealId: Id, date: IsoDate, slot: MealSlot, title: z.string() })).optional(),
  /**
   * The meals of a house to be decided from today on, in any week (§9.5): how many, how many wait for
   * the reader's vote, and the first of those, or the first of all when none does. null in the
   * personal calendar; missing from a server of before.
   */
  toDecide: z.object({ total: z.int().nonnegative(), awaiting: z.int().nonnegative(), first: z.object({ mealId: Id, date: IsoDate }).nullable() }).nullable().optional(),
});
export type CalendarDays = z.infer<typeof CalendarDays>;

export const CalendarDaysQuery = z.object({ from: IsoDate, to: IsoDate });

/** POST /meals/swap answers both meals as they are now. */
export const MealSwapResult = z.object({ first: Meal, second: Meal });
export type MealSwapResult = z.infer<typeof MealSwapResult>;

// ---------------------------------------------------------------------------
// Meals to be decided (docs/algoritmi/calendario-proposte.md, A.3, A.5; steps 4a, 4b and 4c)
// ---------------------------------------------------------------------------

/** POST /meals/:id/options (Idempotency-Key). */
export const OptionCreate = z.object({ option: OptionInput });
export type OptionCreate = z.input<typeof OptionCreate>;

/** 201 with a new option; 200 with `created: false` and the one that was already there (§4.4). Also for «Annulla» of a withdrawal. */
export const OptionResult = z.object({ optionId: Id, created: z.boolean(), meal: Meal });
export type OptionResult = z.infer<typeof OptionResult>;

/** POST /meals/:id/alternatives (Idempotency-Key): «Proponi un'alternativa» on a recipe or free meal (§3.4). */
export const AlternativeCreate = z.object({ expectedVersion: z.int().nonnegative(), option: OptionInput, closeRule: VoteCloseRule.optional() });
export type AlternativeCreate = z.input<typeof AlternativeCreate>;

/** PUT /meals/:id/options/:optionId/vote: «Mi va», a value and not a toggle, for oneself (§5.2). */
export const OptionVotePut = z.object({ approve: z.boolean() });
export type OptionVotePut = z.infer<typeof OptionVotePut>;

/** POST /meals/:id/decision: «Scegli questa», in the round the page showed. */
export const DecisionCreate = z.object({ optionId: Id, expectedRound: z.int().positive() });
export type DecisionCreate = z.infer<typeof DecisionCreate>;

/**
 * POST /meals/:id/wheel/draws (Idempotency-Key): «Gira la ruota». `expectedDraws`: how many spins the
 * page knew of, so two people spinning together get one draw (§6.3).
 */
export const MealWheelDrawCreate = z.object({ expectedRound: z.int().positive(), expectedDraws: z.int().nonnegative(), scope: WheelScope });
export type MealWheelDrawCreate = z.infer<typeof MealWheelDrawCreate>;

/** The spin decides the meal: both come back together. Also in the details of the 409 of who came second. */
export const MealWheelDrawResult = z.object({ draw: MealWheelDraw, meal: Meal });
export type MealWheelDrawResult = z.infer<typeof MealWheelDrawResult>;

/** DELETE /meals/:id/decision: which decision to take back. */
export const DecisionUndoQuery = z.object({
  round: z.string().regex(/^\d{1,2}$/).transform(Number),
  decidedVersion: z.string().regex(/^\d{1,9}$/).transform(Number),
});

/** An option that is not open any more. */
export const HistoricalOption = OptionBase.extend({
  status: z.enum(["chosen", "discarded", "withdrawn"]),
  closedAt: Timestamp,
  /** Who withdrew it or, with `removed`, who manages the house and took it away. */
  withdrawnBy: MemberRef.nullable(),
  removed: z.boolean(),
  /** Who had said «Mi va», counted or not; null in the personal calendar. */
  voters: z.array(MemberRef).nullable(),
});
export type HistoricalOption = z.infer<typeof HistoricalOption>;

/** GET /meals/:id/options/history: «Opzioni scartate», the latest round first (§7.1). */
export const OptionHistory = z.object({
  rounds: z.array(
    z.object({
      round: z.int().positive(),
      closedAt: Timestamp,
      how: DecidedHow,
      decidedBy: MemberRef.nullable(),
      chosenOptionId: Id.nullable(),
      options: z.array(HistoricalOption),
      /** «I giri della ruota», the first first. Missing from an older server. */
      draws: z.array(MealWheelDraw).optional(),
    }),
  ),
  /** Withdrawn in the round still open and kept because someone else had voted for them (§4.3). */
  currentWithdrawn: z.array(HistoricalOption),
  /** The spins of the round still open, all undone. Missing from an older server. */
  currentDraws: z.array(MealWheelDraw).optional(),
});
export type OptionHistory = z.infer<typeof OptionHistory>;

// ---------------------------------------------------------------------------
// Comments on the meals of a house calendar (§7, A.1, A.3)
// ---------------------------------------------------------------------------

/**
 * `text`: what someone wrote; `moved` and `recipe_changed` are lines of the system on a move or
 * a new recipe (§7.4); then the lines of a meal to be decided (`calendario-proposte.md` §9.5) and
 * a neutral `"system"` for any kind written by a later version.
 */
export const MEAL_COMMENT_KINDS = [
  "text",
  "moved",
  "recipe_changed",
  "vote_opened",
  "meal_undecided",
  "option_added",
  "decided",
  "vote_unresolved",
  "decision_undone",
  "system",
] as const;
export const MealCommentKind = z.enum(MEAL_COMMENT_KINDS);
export type MealCommentKind = z.infer<typeof MealCommentKind>;

/**
 * Plain text (§7.2): new lines stay, more empty lines in a row become one, spaces at the ends go;
 * then 1–500 characters. Web addresses stay text: the page never turns them into links.
 */
export function normalizeCommentBody(raw: string): string {
  return raw
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/\s+$/u, ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const CommentBody = z
  .string()
  .transform(normalizeCommentBody)
  .pipe(z.string().min(1, "Scrivi qualcosa").max(CALENDAR_LIMITS.commentLength, `Al massimo ${CALENDAR_LIMITS.commentLength} caratteri`));

/** POST /meals/:id/comments (Idempotency-Key). */
export const MealCommentCreate = z.object({ body: CommentBody });
export type MealCommentCreate = z.input<typeof MealCommentCreate>;

/** PATCH /meal-comments/:id: only who wrote it, while the meal can still be commented (§7.3). */
export const MealCommentUpdate = z.object({ expectedVersion: z.int().nonnegative(), body: CommentBody });
export type MealCommentUpdate = z.input<typeof MealCommentUpdate>;

/**
 * PUT /meals/:id/comments/read. `lastCommentId`: the newest comment the page showed, so one that
 * arrived after it stays new; without it, everything up to now is read.
 */
export const MealCommentsRead = z.object({ lastCommentId: Id.optional() });
export type MealCommentsRead = z.infer<typeof MealCommentsRead>;

const Place = z.object({ date: IsoDate, slot: MealSlot });

const VoteRound = z.int().positive();
/** Why the deadline decided nothing (§5.5). `tie`: before the wheel, or with its spins used up. */
export const VoteUnresolvedReason = z.enum(["no_votes", "unavailable", "tie"]);
export type VoteUnresolvedReason = z.infer<typeof VoteUnresolvedReason>;
/**
 * What a line of the system about a meal to be decided says (calendario-proposte.md §9.5, A.5).
 * Titles are the ones of that moment; who did it is the comment's author, never repeated here.
 */
export const MealVoteEvent = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("vote_opened"), round: VoteRound, optionId: Id, title: z.string() }),
  z.object({ kind: z.literal("meal_undecided"), round: VoteRound }),
  z.object({ kind: z.literal("option_added"), round: VoteRound, optionId: Id, title: z.string() }),
  z.object({
    kind: z.literal("decided"),
    round: VoteRound,
    optionId: Id,
    title: z.string(),
    how: DecidedHow,
    /** null without votes: before step 4b. */
    votes: z.int().nonnegative().nullable(),
    tableMembers: z.int().nonnegative().nullable(),
    /** Decided by the wheel: between how many options. */
    slices: z.int().positive().nullable().optional(),
  }),
  z.object({ kind: z.literal("vote_unresolved"), round: VoteRound, reason: VoteUnresolvedReason }),
  z.object({ kind: z.literal("decision_undone"), round: VoteRound }),
]);
export type MealVoteEvent = z.infer<typeof MealVoteEvent>;

export const MealCommentAuthor = z.object({ name: z.string().nullable(), me: z.boolean(), inHouse: z.boolean().nullable() });
export type MealCommentAuthor = z.infer<typeof MealCommentAuthor>;

export const MealComment = z.object({
  id: Id,
  mealId: Id,
  kind: MealCommentKind,
  /** Who wrote it (`text`) or who moved or changed the meal (the lines of the system). */
  author: MealCommentAuthor.nullable(),
  /** null for the lines of the system and for a comment taken away (§7.3). */
  body: z.string().nullable(),
  /** `moved`: from where to where, and whether everyone is back at the table (§4.4). */
  moved: z.object({ from: Place, to: Place, tableReset: z.boolean() }).nullable(),
  /** `recipe_changed`: the title of the recipe before. */
  previousTitle: z.string().nullable(),
  /** The lines about proposals and decisions; null for the others, and for a payload this version can't read. */
  vote: MealVoteEvent.nullable(),
  /** Taken away by who manages the house: «Commento tolto da Bianca». */
  removed: z.object({ by: MemberRef.nullable() }).nullable(),
  edited: z.boolean(),
  createdAt: Timestamp,
  /** Written by someone else after the reader last opened these comments (§7.6). */
  unread: z.boolean(),
  /** One's own, live, while the meal can be commented. */
  canEdit: z.boolean(),
  /** One's own and live: «Elimina». */
  canDelete: z.boolean(),
  /** Someone else's, for who manages the house: «Togli». */
  canRemove: z.boolean(),
  version: z.int(),
});
export type MealComment = z.infer<typeof MealComment>;

/** GET /meals/:id/comments: oldest first. */
export const MealCommentList = z.object({
  items: z.array(MealComment),
  /** Comments shown with their text (live, not taken away): «Commenti (3)». */
  count: z.int().nonnegative(),
  /** One can still write: until 7 days after the meal's day (§7.2). */
  open: z.boolean(),
  /** 50 comments already (taken-away ones count, deleted ones don't): «Questo pasto ha già 50 commenti». */
  full: z.boolean(),
});
export type MealCommentList = z.infer<typeof MealCommentList>;

/** POST /calendars/:id/suggestions: three proposals for a day and place (calendario.md §4.1, A.3). */
export const CalendarSuggestionsRequest = z.object({
  date: IsoDate,
  slot: MealSlot,
  /** 0 for the first three, 1 for «Altre tre», and so on. */
  draw: z.int().min(0).max(50).default(0),
  /**
   * The recipes already shown in this round, oldest first, where some may have been picked
   * meanwhile (the options of a meal to be decided): «Altre tre» then goes on from what was seen.
   */
  seen: z.array(Id).max(200).optional(),
  /**
   * Optional meal being replaced («Cambia»): in a house calendar the engine uses that meal's
   * own table (absences and guests) instead of everyone active in the house (§4.2).
   */
  mealId: Id.optional(),
});
export type CalendarSuggestionsRequest = z.input<typeof CalendarSuggestionsRequest>;

export const CalendarSuggestionReason = z.object({
  /** `expiry`: pantry lot expiring near the meal's day; `occasion`, `taste`, `meal`, `season` from the engine. */
  kind: z.enum(["expiry", "occasion", "taste", "meal", "season"]),
  text: z.string(),
});
export type CalendarSuggestionReason = z.infer<typeof CalendarSuggestionReason>;

export const CalendarSuggestion = z.object({
  recipe: RecipeSummary,
  /** Null when no factor pushed the recipe above 1 (consigli.md §8). */
  reason: CalendarSuggestionReason.nullable(),
});
export type CalendarSuggestion = z.infer<typeof CalendarSuggestion>;

export const CalendarSuggestionsResponse = z.object({
  date: IsoDate,
  slot: MealSlot,
  draw: z.int().nonnegative(),
  /**
   * True when more eligible recipes exist than fit in one page (`poolSize > items.length`):
   * «Altre tre» cycles endlessly in rounds (like Sorprendimi), restarting cleanly after showing
   * the whole pool, so when `hasMore` is true the next draw always changes by at least one recipe.
   */
  hasMore: z.boolean(),
  /** Number of eligible recipes the draws cycle through. */
  poolSize: z.int().nonnegative(),
  items: z.array(CalendarSuggestion),
  /** No recipe, but there would be some without the rule of this place. Missing from an older server. */
  ruleExcludes: z.boolean().optional(),
});
export type CalendarSuggestionsResponse = z.infer<typeof CalendarSuggestionsResponse>;

/**
 * POST /calendars/:id/fill/preview: «Riempi i giorni vuoti» (calendario.md §4.3). One proposal for
 * each empty place of the days asked; nothing is saved and nothing is remembered. With
 * `regenerate` only that place is drawn again, around the proposals kept on the page.
 */
const FillPlaceKey = z.object({ date: IsoDate, slot: MealSlot });
const FILL_PLACES_MAX = CALENDAR_LIMITS.fillDays * MEAL_SLOTS.length;
const differentPlaces = (places: ReadonlyArray<{ date: string; slot: string }>) => new Set(places.map((p) => `${p.date} ${p.slot}`)).size === places.length;

export const CalendarFillPreviewRequest = z.object({
  from: IsoDate,
  to: IsoDate,
  slots: z.array(MealSlot).min(1, "Scegli almeno un pasto").max(MEAL_SLOTS.length),
  regenerate: FillPlaceKey.extend({
    /** Which redraw of this place it is: 1 the first time. */
    step: z.int().min(1).max(500),
    /** What this place already showed, oldest first: the last one is on screen. */
    seen: z.array(Id).max(500).default([]),
    /** The other proposals on the page: they stay as they are and count for variety. */
    kept: z.array(FillPlaceKey.extend({ recipeId: Id })).max(FILL_PLACES_MAX).default([]),
    /** «Cerca anche tra quelle più lunghe»: this place only, without the limit of minutes of weekdays. */
    anyTime: z.boolean().default(false),
  }).optional(),
});
export type CalendarFillPreviewRequest = z.input<typeof CalendarFillPreviewRequest>;

export const CalendarFillPlace = FillPlaceKey.extend({
  /** Null: no recipe for this place with these rules. */
  suggestion: CalendarSuggestion.nullable(),
  /** No recipe, but there would be some without the limit of minutes of weekdays. */
  longerExist: z.boolean(),
  /** No recipe, but there would be some without the rule of this place. Missing from an older server. */
  ruleExcludes: z.boolean().optional(),
});
export type CalendarFillPlace = z.infer<typeof CalendarFillPlace>;

export const CalendarFillPreview = z.object({
  /** The empty places, in order. With `regenerate`, that one, or none if it was filled meanwhile. */
  places: z.array(CalendarFillPlace),
});
export type CalendarFillPreview = z.infer<typeof CalendarFillPreview>;

/** POST /calendars/:id/fill: puts the chosen proposals where it is still empty, and says what it skipped. */
export const CalendarFillRequest = z.object({
  items: z
    .array(
      FillPlaceKey.extend({
        recipeId: Id,
        /** Null as for a new meal: in a house whoever is at the table, otherwise the recipe's own number. */
        servings: Servings.nullable().default(null),
      }),
    )
    .min(1)
    .max(FILL_PLACES_MAX)
    .refine(differentPlaces, "Un posto può comparire una volta sola"),
});
export type CalendarFillRequest = z.input<typeof CalendarFillRequest>;

export const CalendarFillResult = z.object({
  created: z.array(FillPlaceKey.extend({ mealId: Id })),
  skipped: z.array(
    FillPlaceKey.extend({
      /**
       * `occupied`: someone put a meal there meanwhile. `not_for_table`: the recipe no longer suits
       * who is at the table, never whom or why. `gone`: the recipe is no longer there for this calendar.
       */
      reason: z.enum(["occupied", "not_for_table", "gone"]),
      /** Who put the meal, in a house and when it was someone else. */
      by: z.string().nullable(),
    }),
  ),
});
export type CalendarFillResult = z.infer<typeof CalendarFillResult>;
