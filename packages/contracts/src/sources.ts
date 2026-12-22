import { z } from "zod";
import { Id, Timestamp } from "./primitives.ts";

/** Recipe source registry (spec §8.3). Permissions are separate flags, never one boolean. */
export const SourceStatus = z.enum(["disabled", "evaluating", "enabled", "degraded"]);
export type SourceStatus = z.infer<typeof SourceStatus>;

export const SourcePermissions = z.object({
  fetchAllowed: z.boolean(),
  storePrivateAllowed: z.boolean(),
  publishMetadataAllowed: z.boolean(),
  publishInstructionsAllowed: z.boolean(),
  publishImagesAllowed: z.boolean(),
  sendToAIAllowed: z.boolean(),
});
export type SourcePermissions = z.infer<typeof SourcePermissions>;

/** Default for an unverified source: everything off (spec §8.3). */
export const DENY_ALL_PERMISSIONS: SourcePermissions = {
  fetchAllowed: false,
  storePrivateAllowed: false,
  publishMetadataAllowed: false,
  publishInstructionsAllowed: false,
  publishImagesAllowed: false,
  sendToAIAllowed: false,
};

export const SourceLimits = z.object({
  rateLimitPerMinute: z.int().positive(),
  timeoutMs: z.int().positive(),
  maxResponseBytes: z.int().positive(),
});
export type SourceLimits = z.infer<typeof SourceLimits>;

/** The registry's entry for every site without one of its own (docs/sources.md#web): its hosts are a rule, not a list. */
export const ANY_SITE_SOURCE_KEY = "web";

export const RecipeSource = z.object({
  id: Id,
  key: z.string(),
  name: z.string(),
  allowedHosts: z.array(z.string()),
  status: SourceStatus,
  permissions: SourcePermissions,
  limits: SourceLimits,
  rightsReference: z.string().nullable(),
  reviewedAt: Timestamp.nullable(),
  parserVersion: z.string().nullable(),
});
export type RecipeSource = z.infer<typeof RecipeSource>;

export const PriceProviderStatus = SourceStatus;

export const PriceProvider = z.object({
  id: Id,
  key: z.string(),
  name: z.string(),
  status: PriceProviderStatus,
  /** demo providers are never a production fallback (spec §24.5). */
  isDemo: z.boolean(),
  capabilities: z.array(z.string()),
  lastSuccessAt: Timestamp.nullable(),
  notes: z.string().nullable(),
});
export type PriceProvider = z.infer<typeof PriceProvider>;

export const SourceRegistry = z.object({
  recipeSources: z.array(RecipeSource),
  priceProviders: z.array(PriceProvider),
});
export type SourceRegistry = z.infer<typeof SourceRegistry>;
