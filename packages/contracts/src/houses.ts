import { z } from "zod";
import { Id, InviteToken, Limits, Timestamp } from "./primitives.ts";

/**
 * Houses (docs/algoritmi/condivisione.md): a few people with an account who
 * share pantries and shopping lists for a long time. Not the same as a group
 * room, which lasts 72 hours and is open to guests.
 */

export const HOUSE_NAME_MAX = 60;

export const houseName = z.string().trim().min(1, "Dai un nome alla casa").max(HOUSE_NAME_MAX);
export const houseMemberName = z.string().trim().min(1, "Scegli un nome da mostrare").max(Limits.memberName);

export const HouseRole = z.enum(["admin", "member"]);
export type HouseRole = z.infer<typeof HouseRole>;

export const HouseSettings = z.object({
  /** «Anche gli altri possono invitare»: off by default. */
  membersCanInvite: z.boolean().default(false),
});
export type HouseSettings = z.infer<typeof HouseSettings>;

export const HouseSummary = z.object({
  id: Id,
  name: z.string(),
  /** Effective role: «admin» also for the implicit manager of a house without admins. */
  role: HouseRole,
  memberCount: z.int().nonnegative(),
  /** Comments new for me on the meals of its calendar from 7 days ago on (calendario.md §7.6). */
  newCalendarComments: z.int().nonnegative(),
  /** Meals of its calendar still to be decided, from today on (calendario-proposte.md §9.3). */
  mealsToDecide: z.int().nonnegative(),
  /** The one that link opens: the first waiting for the reader's vote, or the first of all. Missing from a server of before. */
  firstToDecide: z.object({ mealId: Id, date: z.iso.date() }).nullable().optional(),
});
export type HouseSummary = z.infer<typeof HouseSummary>;

export const HouseMember = z.object({
  id: Id,
  displayName: z.string(),
  /** Role as stored. The implicit manager has role "member" and `manages: true`. */
  role: HouseRole,
  /** Manages the house: an admin, or the earliest member when there is no admin (§3.1). */
  manages: z.boolean(),
  joinedAt: Timestamp,
  /** Whose link let this person in; null for the creator or when that member is gone. */
  invitedByName: z.string().nullable(),
  isMe: z.boolean(),
});
export type HouseMember = z.infer<typeof HouseMember>;

export const HouseDetail = z.object({
  id: Id,
  name: z.string(),
  settings: HouseSettings,
  version: z.int().nonnegative(),
  createdAt: Timestamp,
  maxMembers: z.int().positive(),
  me: z.object({
    memberId: Id,
    displayName: z.string(),
    role: HouseRole,
    /** True when the caller manages the house only because nobody else does (§3.1). */
    implicitManager: z.boolean(),
    canInvite: z.boolean(),
  }),
  /** Active members only, earliest first. */
  members: z.array(HouseMember),
});
export type HouseDetail = z.infer<typeof HouseDetail>;

export const HouseCreate = z.object({
  name: houseName,
  displayName: houseMemberName,
});
export type HouseCreate = z.input<typeof HouseCreate>;

export const HousePatch = z.object({
  expectedVersion: z.int().nonnegative(),
  name: houseName.optional(),
  /** Only the keys sent change: no defaults here, or `settings: {}` would switch invites off. */
  settings: z.object({ membersCanInvite: z.boolean().optional() }).optional(),
});
export type HousePatch = z.input<typeof HousePatch>;

export const HouseMemberPatch = z.object({ role: HouseRole });
export type HouseMemberPatch = z.input<typeof HouseMemberPatch>;

/**
 * POST /houses/:id/leave. The last admin names who manages after them; the
 * last person confirms that the house is deleted with everything in it (§6.3).
 */
export const HouseLeave = z.object({
  successorMemberId: Id.nullable().default(null),
  deleteHouse: z.boolean().default(false),
});
export type HouseLeave = z.input<typeof HouseLeave>;

export const INVITE_DAYS = [1, 7, 30] as const;

export const HouseInviteCreate = z.object({
  expiresInDays: z.union([z.literal(1), z.literal(7), z.literal(30)]).default(7),
  maxUses: z.int().min(1).max(5).default(1),
});
export type HouseInviteCreate = z.input<typeof HouseInviteCreate>;

/** A link still valid. The token itself is never shown again: the server does not know it. */
export const HouseInvite = z.object({
  id: Id,
  createdByName: z.string(),
  createdAt: Timestamp,
  expiresAt: Timestamp,
  maxUses: z.int().positive(),
  usesLeft: z.int().nonnegative(),
  mine: z.boolean(),
});
export type HouseInvite = z.infer<typeof HouseInvite>;

export const HouseInviteCreated = z.object({ invite: HouseInvite, token: InviteToken });
export type HouseInviteCreated = z.infer<typeof HouseInviteCreated>;

export const HouseInvitePreviewRequest = z.object({ token: InviteToken });

/** The same answer with or without an account; only «already in» differs (§5.3). */
export const HouseInvitePreview = z.object({
  houseName: z.string(),
  inviterName: z.string(),
  memberCount: z.int().nonnegative(),
  maxMembers: z.int().positive(),
  expiresAt: Timestamp,
  /** Set only when the caller is already an active member. */
  memberOfHouseId: Id.nullable(),
});
export type HouseInvitePreview = z.infer<typeof HouseInvitePreview>;

export const HouseJoin = z.object({
  token: InviteToken,
  displayName: houseMemberName,
});
export type HouseJoin = z.input<typeof HouseJoin>;

/** «Porta in casa»: a personal pantry or list becomes the house's. */
export const MoveToHouse = z.object({ houseId: Id });
export type MoveToHouse = z.infer<typeof MoveToHouse>;

/** Who owns a pantry or a list, as the reader sees it. */
export const Ownership = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("me") }),
  z.object({ kind: z.literal("house"), houseId: Id, houseName: z.string() }),
]);
export type Ownership = z.infer<typeof Ownership>;

/**
 * Someone of a house as the others see them (condivisione.md §6.2): the name they use in the
 * house, «non è più in casa» once they left, and no name at all once the account is gone.
 */
export const MemberRef = z.object({ name: z.string().nullable(), inHouse: z.boolean() });
export type MemberRef = z.infer<typeof MemberRef>;

/**
 * A private recipe shared with a house (condivisione.md §3.4, §4): every version, readable by the
 * members and usable in the house calendar until the share goes. `mine`: I shared it, so I may
 * take it back (those who manage the house may too).
 */
export const HouseRecipeShare = z.object({
  recipeId: Id,
  slug: z.string(),
  /** The recipe's current title. */
  title: z.string(),
  sharedBy: MemberRef,
  mine: z.boolean(),
  createdAt: Timestamp,
});
export type HouseRecipeShare = z.infer<typeof HouseRecipeShare>;

export const HouseRecipeShareList = z.object({ items: z.array(HouseRecipeShare) });
export type HouseRecipeShareList = z.infer<typeof HouseRecipeShareList>;
