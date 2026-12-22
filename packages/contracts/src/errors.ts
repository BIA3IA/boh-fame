import { z } from "zod";

export const ErrorCode = z.enum([
  "BAD_REQUEST",
  "VALIDATION_FAILED",
  "SESSION_REQUIRED",
  /** The feature needs an account; guests and visitors without a session get it. */
  "ACCOUNT_REQUIRED",
  "FORBIDDEN",
  "NOT_FOUND",
  "VERSION_CONFLICT",
  "GONE",
  "RATE_LIMITED",
  "DEPENDENCY_UNAVAILABLE",
  "INTERNAL",
  // Import (spec §8.7)
  "UNSUPPORTED_SOURCE",
  "SOURCE_DISABLED",
  "FETCH_BLOCKED",
  "FETCH_TIMEOUT",
  "RECIPE_NOT_FOUND",
  "MULTIPLE_RECIPES",
  "PARSE_ERROR",
  "NEEDS_REVIEW",
  "ALREADY_IMPORTED",
  /** 409: the same recipe is already public (same source page, or same title); details carry its id. */
  "DUPLICATE_RECIPE",
  /** Batch item only: the same link appears earlier in the same paste (docs/algoritmi/import.md §4.1). */
  "DUPLICATE_IN_BATCH",
  /**
   * Batch item only: the page has no recipe we can read, only a title (and maybe an image) in
   * its metadata (docs/algoritmi/import.md §3.1, step 5). The item offers «Salva il link».
   */
  "TITLE_ONLY",
  /**
   * Batch item only, on a `cancelled` one: «Non la voglio» after reading it (docs/algoritmi/import.md
   * §4.3), so not one stopped in the queue. It stays when the draft is gone.
   */
  "DISCARDED",
  /**
   * Batch item only, on a `cancelled` one: «Toglila» on an import that failed (docs/algoritmi/import.md
   * §4.3). It never comes back among the ones to check.
   */
  "DISMISSED",
  // Video added to a TikTok draft (docs/algoritmi/import.md §7)
  /** 413: over VideoLimits.maxBytes. */
  "VIDEO_TOO_LARGE",
  /** 415: not an MP4, MOV or WebM file (checked on the first bytes), or no audio track. */
  "VIDEO_UNSUPPORTED",
  /** 422: longer than VideoLimits.maxSeconds. */
  "VIDEO_TOO_LONG",
  // Personal AI key (docs/algoritmi/chiavi-ai.md §4): TikTok imports need the person's own
  /** No account, no saved key, or one the server can no longer read. */
  "AI_KEY_REQUIRED",
  /** The provider refused the saved key: it has to be replaced. */
  "AI_KEY_REFUSED",
  /** 503: this server cannot keep keys (no AI_KEYS_SECRET). */
  "AI_UNAVAILABLE",
  // Rooms / quotes
  "QUOTE_CHANGED",
  "ROOM_FULL",
  "IDEMPOTENCY_CONFLICT",
  // Limits (spec §13.6)
  "LIMIT_REACHED",
  // Houses (docs/algoritmi/condivisione.md)
  /** 409: the house already has its maximum number of people; the invite keeps its use. */
  "HOUSE_FULL",
  /** 409: this person is already in the maximum number of houses. */
  "HOUSE_LIMIT",
  /** 409: another active member already uses this name (case and accents ignored). */
  "NAME_TAKEN",
  /** 409: the change would leave nobody managing the house. */
  "LAST_ADMIN",
  /** 409: the last person leaving must confirm that the house goes too. */
  "LAST_MEMBER",
  /** 409, offline tick replay: someone else touched the tick meanwhile; details carry the row. */
  "CHECK_CONFLICT",
  // Calendar (docs/algoritmi/calendario.md §11, A.4)
  /** 409: the place of that day already holds three meals; it can change, so not a 422. */
  "SLOT_FULL",
  /** 422: the day is outside the window in which meals are written (14 days back, 180 ahead). */
  "DATE_OUT_OF_RANGE",
  /** 409: the meal already has 50 comments (§7.2); it can change when one is deleted. */
  "COMMENTS_FULL",
  /** 422: more than 7 days after the meal's day its comments are only read (§7.2). */
  "COMMENTS_CLOSED",
  /** 409: the meal already has six guests at the table; it can change, so not a 422. */
  "GUESTS_FULL",
  // Catalogue operator queue and user proposals (docs/algoritmi/alimenti.md §3.4, §10 step 9a)
  /** 409: the public alias already exists for this ingredient. */
  "ALIAS_EXISTS",
  /** 409: the caller already proposed a private ingredient with the same name. */
  "INGREDIENT_EXISTS",
  /** 422: these two foods can't be merged this way round (alimenti.md §3.6); details carry the reason. */
  "MERGE_REFUSED",
  /** 409: the meal is still to be decided (`undecided`) and cannot be changed in this way. */
  "MEAL_UNDECIDED",
  /** 409: the meal is already cooked: its day, recipe and servings no longer change (calendario.md §4.4); details carry it. */
  "MEAL_COOKED",
  // Meals to be decided (docs/algoritmi/calendario-proposte.md §10)
  /** 409: six options are open already, or four of one's own in a house. */
  "OPTIONS_FULL",
  /** 409: the meal is already decided, or its day has passed; details carry the meal as it is now. */
  "VOTE_CLOSED",
  /** 409: the meal went back to be decided ten times. */
  "ROUND_LIMIT",
  /** 409: the wheel was spun twenty times for this meal (§6.4). */
  "WHEEL_LIMIT",
  /** 422: the option's recipe is gone or no longer shared, so it can't be chosen or proposed again. */
  "RECIPE_UNAVAILABLE",
]);
export type ErrorCode = z.infer<typeof ErrorCode>;

/** Error envelope (spec §20.1). */
export const ApiError = z.object({
  error: z.object({
    code: ErrorCode,
    message: z.string(),
    fieldErrors: z.record(z.string(), z.array(z.string())).default({}),
    currentVersion: z.int().optional(),
    /** Machine-readable extra data, e.g. the new quote of a QUOTE_CHANGED (spec §14.6). */
    details: z.record(z.string(), z.unknown()).optional(),
    retryable: z.boolean(),
    requestId: z.string(),
  }),
});
export type ApiError = z.infer<typeof ApiError>;
