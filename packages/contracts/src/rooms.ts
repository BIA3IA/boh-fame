import { z } from "zod";
import { BudgetStatus, CostGaps, Coverage } from "./pricing.ts";
import { LotQuantityState } from "./pantry.ts";
import { DataSourceType, Id, InviteToken, Limits, Quantity, Timestamp } from "./primitives.ts";
import { Difficulty } from "./recipes.ts";
import { Allergen } from "./dietary.ts";

/**
 * Group rooms (spec §14, §19.5, §20.7) and the wheel game. Everything the
 * browser sends is a request; roles, results and draws are derived on the
 * server (spec §21.6).
 */

export const RoomMode = z.enum(["vote", "wheel"]);
export type RoomMode = z.infer<typeof RoomMode>;

/** `expired` is derived from the expiry instant, never stored (spec §14.4). */
export const RoomState = z.enum(["lobby", "voting", "chosen", "closed", "expired"]);
export type RoomState = z.infer<typeof RoomState>;

export const MemberRole = z.enum(["host", "member"]);
export type MemberRole = z.infer<typeof MemberRole>;

export const MemberState = z.enum(["active", "left", "removed"]);
export type MemberState = z.infer<typeof MemberState>;

export const Diet = z.enum(["vegetariano", "vegano"]);
export type Diet = z.infer<typeof Diet>;

export const DIET_LABELS: Record<Diet, string> = { vegetariano: "Vegetariano", vegano: "Vegano" };

/**
 * Hard constraints for one room (spec §9.7): rigid in R1, copied explicitly.
 * A signed-in person's allergies and avoided foods are offered as the starting
 * copy when they create or join a room (spec §14.2), never applied silently.
 */
export const RoomConstraints = z.object({
  diet: Diet.nullable().default(null),
  excludedIngredientIds: z.array(Id).max(30).default([]),
  allergens: z.array(Allergen).max(14).default([]),
});
export type RoomConstraints = z.output<typeof RoomConstraints>;
export type RoomConstraintsInput = z.input<typeof RoomConstraints>;

const memberName = z.string().trim().min(1, "Scegli un nome da mostrare").max(Limits.memberName);
const roomName = z
  .string()
  .trim()
  .max(Limits.roomName)
  .nullable()
  .default(null)
  .transform((v) => (v ? v : null));

export const RoomBudget = z.object({
  amountCents: z.int().nonnegative().max(10_000_000),
  strict: z.boolean().default(false),
});
export type RoomBudget = z.output<typeof RoomBudget>;

/** Host-only settings (spec §14.2): portions, budget, store and represented diners. */
export const RoomSettings = z.object({
  /**
   * Diners, independent from voters (spec §14.1). `null`: as many as the room's active members,
   * following who joins; a number is the host's own count and stays (docs/decisions.md).
   */
  people: z.int().min(1).max(50).nullable().default(null),
  maxTotalMinutes: z.int().positive().max(1440).nullable().default(null),
  salesContextId: Id.nullable().default(null),
  budget: RoomBudget.nullable().default(null),
  /** Non-voting diners represented by the host (spec §14.2), without names. */
  representedGuestConstraints: RoomConstraints.default({ diet: null, excludedIngredientIds: [], allergens: [] }),
});
export type RoomSettings = z.output<typeof RoomSettings>;
export type RoomSettingsInput = z.input<typeof RoomSettings>;

/** POST /rooms (Idempotency-Key). The creator becomes the host; the invite is separate. */
export const RoomCreate = z.object({
  name: roomName,
  displayName: memberName,
  mode: RoomMode.default("vote"),
  settings: RoomSettings.default({ people: null, maxTotalMinutes: null, salesContextId: null, budget: null, representedGuestConstraints: { diet: null, excludedIngredientIds: [], allergens: [] } }),
  constraints: RoomConstraints.default({ diet: null, excludedIngredientIds: [], allergens: [] }),
});
export type RoomCreate = z.input<typeof RoomCreate>;

export const InvitePreviewRequest = z.object({ token: InviteToken });

/** What a visitor reads before joining (spec §14.3): nothing private, no member names. */
export const InvitePreview = z.object({
  roomName: z.string().nullable(),
  hostName: z.string(),
  mode: RoomMode,
  state: RoomState,
  memberCount: z.int().nonnegative(),
  maxMembers: z.int().positive(),
  expiresAt: Timestamp,
  /** Set only when this browser is already an active member. */
  memberOfRoomId: Id.nullable(),
});
export type InvitePreview = z.infer<typeof InvitePreview>;

export const RoomJoin = z.object({
  token: InviteToken,
  displayName: memberName,
  constraints: RoomConstraints.default({ diet: null, excludedIngredientIds: [], allergens: [] }),
  /** «Usa i miei gusti per i suggerimenti» (docs/algoritmi/consigli.md §6, decision 6): off unless chosen. */
  useTaste: z.boolean().default(false),
});
export type RoomJoin = z.input<typeof RoomJoin>;

export const RoomPatch = z.object({
  expectedVersion: z.int().nonnegative(),
  name: roomName.optional(),
  mode: RoomMode.optional(),
  settings: RoomSettings.optional(),
});
export type RoomPatch = z.input<typeof RoomPatch>;

export const ConstraintsPut = z.object({ constraints: RoomConstraints });
export type ConstraintsPut = z.input<typeof ConstraintsPut>;

/** PUT /rooms/:id/me/taste: one's own «Usa i miei gusti per i suggerimenti», at any time. */
export const TastePut = z.object({ useTaste: z.boolean() });
export type TastePut = z.input<typeof TastePut>;

/** Copy chosen lots of one's own pantry into the room (spec §10.6): nothing else is read. */
export const SharedItemsPut = z.object({
  pantryId: Id.nullable(),
  lotIds: z.array(Id).max(60).default([]),
});
export type SharedItemsPut = z.input<typeof SharedItemsPut>;

export const RecipeShareCreate = z.object({ recipeId: Id });
export type RecipeShareCreate = z.infer<typeof RecipeShareCreate>;

export const RoundCreate = z.object({
  expectedVersion: z.int().nonnegative(),
  /** 3–12 recommended; 1–2 allowed once the host has seen the real number (spec §14.4). */
  recipeIds: z.array(Id).min(1).max(12),
});
export type RoundCreate = z.input<typeof RoundCreate>;

export const VoteValue = z.enum(["yes", "maybe", "no"]);
export type VoteValue = z.infer<typeof VoteValue>;

export const VOTE_LABELS: Record<VoteValue, string> = { yes: "Sì", maybe: "Forse", no: "No" };

/** PUT /rounds/:roundId/votes/:candidateId: per-vote version, 0 for the first (spec §21.4). */
export const VotePut = z.object({ value: VoteValue, expectedVoteVersion: z.int().nonnegative() });
export type VotePut = z.infer<typeof VotePut>;

export const ChooseRequest = z.object({
  roundId: Id,
  candidateId: Id,
  /** The candidate's current quote; null only when the round has no store. */
  quoteId: Id.nullable(),
  expectedVersion: z.int().nonnegative(),
});
export type ChooseRequest = z.infer<typeof ChooseRequest>;

/** Details of a 409 QUOTE_CHANGED (spec §14.6): the choice is not made. */
export const QuoteChangedDetails = z.object({
  quoteId: Id,
  previousCents: z.int().nonnegative().nullable(),
  currentCents: z.int().nonnegative().nullable(),
  deltaCents: z.int().nullable(),
  /** Budget compliance changed against the round: a new round is needed. */
  requiresNewRound: z.boolean(),
});
export type QuoteChangedDetails = z.infer<typeof QuoteChangedDetails>;

export const OutcomeKind = z.enum(["unanimous", "compromise", "shared_indecision", "not_shared", "pending"]);
export type OutcomeKind = z.infer<typeof OutcomeKind>;

export const OUTCOME_LABELS: Record<OutcomeKind, string> = {
  unanimous: "Accordo unanime",
  compromise: "Compromesso",
  shared_indecision: "Indecisione condivisa",
  not_shared: "Non condivisa da tutti",
  pending: "In attesa di voti",
};

export const CandidateResult = z.object({
  outcome: OutcomeKind,
  yes: z.int().nonnegative(),
  maybe: z.int().nonnegative(),
  no: z.int().nonnegative(),
  missing: z.int().nonnegative(),
  selectable: z.boolean(),
  rank: z.int().positive(),
});
export type CandidateResult = z.infer<typeof CandidateResult>;

export const Compatibility = z.object({
  status: z.enum(["compatible", "unverified", "incompatible"]),
  notes: z.array(z.string()),
  /** What was found (allergens, excluded ingredients); missing in rounds started before allergens. */
  contains: z.array(z.string()).default([]),
});
export type Compatibility = z.infer<typeof Compatibility>;

/** Cost of a candidate from its immutable quote (the missing purchase, labelled). */
export const CandidateEstimate = z.object({
  totalCents: z.int().nonnegative().nullable(),
  estimatedTotalCents: z.int().nonnegative().nullable(),
  knownSubtotalCents: z.int().nonnegative(),
  /** As in `CostMetric`; missing in rounds started before they existed. */
  estimatedSubtotalCents: z.int().nonnegative().optional(),
  gaps: CostGaps.optional(),
  coverage: Coverage,
  budgetStatus: BudgetStatus.nullable(),
  dataMode: DataSourceType,
});
export type CandidateEstimate = z.infer<typeof CandidateEstimate>;

export const RoomRecipeCard = z.object({
  recipeId: Id.nullable(),
  recipeVersionId: Id.nullable(),
  title: z.string(),
  imageUrl: z.string().nullable(),
  imageAlt: z.string().nullable(),
  totalMinutes: z.int().nonnegative().nullable(),
  difficulty: Difficulty,
  /** Public catalog recipe (its own page) or a private one readable only inside the room. */
  isPublic: z.boolean(),
});
export type RoomRecipeCard = z.infer<typeof RoomRecipeCard>;

export const RoundCandidate = RoomRecipeCard.extend({
  id: Id,
  position: z.int().nonnegative(),
  compatibility: Compatibility,
  estimate: CandidateEstimate.nullable(),
  quoteId: Id.nullable(),
  myVote: z.object({ value: VoteValue, version: z.int().positive() }).nullable(),
  result: CandidateResult,
});
export type RoundCandidate = z.infer<typeof RoundCandidate>;

export const RoundView = z.object({
  id: Id,
  revision: z.int().positive(),
  status: z.enum(["voting", "chosen", "invalidated"]),
  createdAt: Timestamp,
  meIncluded: z.boolean(),
  snapshot: z.object({
    people: z.int().positive(),
    storeName: z.string().nullable(),
    budget: RoomBudget.nullable(),
    maxTotalMinutes: z.int().positive().nullable(),
    rulesVersion: z.string(),
    sharedItemCount: z.int().nonnegative(),
  }),
  /** In the stable order of the round; `result.rank` is the derived order. */
  candidates: z.array(RoundCandidate),
  /** Who still has ballots to fill: counts only, never values (spec §14.5). */
  progress: z.array(z.object({ memberId: Id, displayName: z.string(), voted: z.int().nonnegative(), total: z.int().nonnegative() })),
});
export type RoundView = z.infer<typeof RoundView>;

export const RoomMember = z.object({
  id: Id,
  displayName: z.string(),
  role: MemberRole,
  isMe: z.boolean(),
  /** Joined during a vote: waits for a new round (spec §14.4). */
  waiting: z.boolean(),
  joinedAt: Timestamp,
});
export type RoomMember = z.infer<typeof RoomMember>;

export const SharedItem = z.object({
  id: Id,
  ingredientId: Id,
  name: z.string(),
  state: LotQuantityState,
  quantity: Quantity.nullable(),
});
export type SharedItem = z.infer<typeof SharedItem>;

export const WheelEntryView = z.object({
  memberId: Id.nullable(),
  memberName: z.string(),
  kind: z.enum(["recipe", "text"]),
  title: z.string(),
  recipeId: Id.nullable(),
  recipeVersionId: Id.nullable(),
  isPublic: z.boolean(),
});
export type WheelEntryView = z.infer<typeof WheelEntryView>;

export const WheelDraw = z.object({
  id: Id,
  seq: z.int().positive(),
  entries: z.array(WheelEntryView),
  winnerIndex: z.int().nonnegative(),
  createdAt: Timestamp,
});
export type WheelDraw = z.infer<typeof WheelDraw>;

export const WheelPickPut = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("recipe"), recipeId: Id }),
  z.object({ kind: z.literal("text"), title: z.string().trim().min(1, "Scrivi il piatto").max(80) }),
]);
export type WheelPickPut = z.infer<typeof WheelPickPut>;

/** Expected number of draws so a double tap or a retry never spins twice. */
export const WheelDrawCreate = z.object({ expectedDraws: z.int().nonnegative() });
export type WheelDrawCreate = z.infer<typeof WheelDrawCreate>;

export const RoomListAdd = z.object({ drawId: Id });
export type RoomListAdd = z.infer<typeof RoomListAdd>;

export const RoomView = z.object({
  id: Id,
  name: z.string().nullable(),
  mode: RoomMode,
  state: RoomState,
  /** Container version for host settings and the final choice (votes have their own). */
  version: z.int().nonnegative(),
  createdAt: Timestamp,
  expiresAt: Timestamp,
  maxMembers: z.int().positive(),
  me: z.object({
    memberId: Id,
    role: MemberRole,
    displayName: z.string(),
    constraints: RoomConstraints,
    /** One's own «Usa i miei gusti per i suggerimenti»: nobody else reads it. */
    useTaste: z.boolean(),
    sharedItems: z.array(SharedItem),
  }),
  members: z.array(RoomMember),
  settings: z.object({
    /** Diners now: the host's number, or the active members when `peopleFixed` is false. */
    people: z.int().positive(),
    peopleFixed: z.boolean(),
    maxTotalMinutes: z.int().positive().nullable(),
    salesContextId: Id.nullable(),
    storeName: z.string().nullable(),
    budget: RoomBudget.nullable(),
    /** Host only; null for members. */
    representedGuestConstraints: RoomConstraints.nullable(),
  }),
  /** Aggregated hard constraints, host only, never attributed to names (spec §14.2). */
  constraintsSummary: z
    .object({ diet: Diet.nullable(), excluded: z.array(z.object({ id: Id, name: z.string() })), allergens: z.array(Allergen), membersWithConstraints: z.int().nonnegative() })
    .nullable(),
  /** Names of the ingredients in `me.constraints` and (host) `settings.representedGuestConstraints`. */
  ingredientNames: z.record(Id, z.string()),
  /** What members explicitly shared from their pantries, aggregated without names. */
  sharedAvailability: z.array(z.object({ ingredientId: Id, name: z.string(), quantity: Quantity.nullable(), unknownQuantity: z.boolean() })),
  sharedRecipes: z.array(RoomRecipeCard.extend({ mine: z.boolean() })),
  inviteActive: z.boolean(),
  round: RoundView.nullable(),
  /** Why the last round stopped counting, in plain Italian. */
  notice: z.string().nullable(),
  chosen: RoomRecipeCard.extend({ candidateId: Id }).nullable(),
  wheel: z.object({
    picks: z.array(WheelEntryView.extend({ isMine: z.boolean() })),
    /** Newest first, the last 20: every spin and re-spin stays visible to all. */
    draws: z.array(WheelDraw),
  }),
  list: z.object({ id: Id, itemCount: z.int().nonnegative(), checkedCount: z.int().nonnegative(), recipeTitles: z.array(z.string()) }).nullable(),
});
export type RoomView = z.infer<typeof RoomView>;

export const RoomCreated = z.object({ room: RoomView, inviteToken: InviteToken });
export type RoomCreated = z.infer<typeof RoomCreated>;

export const InviteRotated = z.object({ inviteToken: InviteToken });
export type InviteRotated = z.infer<typeof InviteRotated>;

export const RoomSummary = z.object({
  id: Id,
  name: z.string().nullable(),
  mode: RoomMode,
  state: RoomState,
  role: MemberRole,
  memberCount: z.int().nonnegative(),
  expiresAt: Timestamp,
});
export type RoomSummary = z.infer<typeof RoomSummary>;

/** POST /rooms/:id/suggestions: candidates from the room's settings, host only. */
export const SuggestionsRequest = z.object({ query: z.string().trim().max(100).default("") });
export type SuggestionsRequest = z.input<typeof SuggestionsRequest>;

export const Suggestion = RoomRecipeCard.extend({
  compatibility: Compatibility,
  extras: z.int().nonnegative(),
  estimateCents: z.int().nonnegative().nullable(),
});
export type Suggestion = z.infer<typeof Suggestion>;

export const SuggestionsResponse = z.object({ items: z.array(Suggestion), incompatibleCount: z.int().nonnegative() });
export type SuggestionsResponse = z.infer<typeof SuggestionsResponse>;
