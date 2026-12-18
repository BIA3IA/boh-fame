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
  // Video added to a TikTok draft (docs/algoritmi/import.md §7)
  /** 413: over VideoLimits.maxBytes. */
  "VIDEO_TOO_LARGE",
  /** 415: not an MP4, MOV or WebM file (checked on the first bytes), or no audio track. */
  "VIDEO_UNSUPPORTED",
  /** 422: longer than VideoLimits.maxSeconds. */
  "VIDEO_TOO_LONG",
  // Rooms / quotes
  "QUOTE_CHANGED",
  "ROOM_FULL",
  "IDEMPOTENCY_CONFLICT",
  // Limits (spec §13.6)
  "LIMIT_REACHED",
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
