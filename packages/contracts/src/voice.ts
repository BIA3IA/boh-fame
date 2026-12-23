import { z } from "zod";

/**
 * «Una voce personale» for the steps (docs/algoritmi/voce-cucina.md). `Voice*` is what the outside
 * generator and the site say to each other; `RecipeVoices` is what the cook page reads.
 */

export const VOICE_LIMITS = {
  /** Audio handed out in one request, in estimated seconds. */
  secondsPerRequest: 10 * 60,
  /** …and in one day of Rome. */
  secondsPerDay: 20 * 60,
  /** All the audio together. */
  totalBytes: 300 * 1024 * 1024,
  /** One file. */
  fileBytes: 1024 * 1024,
  fileSeconds: 120,
  reservationMinutes: 60,
  /** After this many failures a text is not asked for again. */
  failures: 3,
  /** Calendar meals of the next days, and requests of the last ones. */
  windowDays: 14,
} as const;

export const VoiceVersion = z.string().regex(/^[A-Za-z0-9._-]{1,40}$/, "Da 1 a 40 lettere, numeri, punti, trattini");
export type VoiceVersion = z.infer<typeof VoiceVersion>;

export const VoiceKey = z.string().regex(/^[0-9a-f]{64}$/);
export type VoiceKey = z.infer<typeof VoiceKey>;

/** POST /voice/next */
export const VoiceNextBody = z.strictObject({ voiceVersion: VoiceVersion });
export type VoiceNextBody = z.infer<typeof VoiceNextBody>;

/** Key, text and order, nothing about the recipe or the people. No texts: 204, without a body. */
export const VoiceText = z.object({ key: VoiceKey, text: z.string(), order: z.int().positive() });
export type VoiceText = z.infer<typeof VoiceText>;
export const VoiceNextResult = z.object({ texts: z.array(VoiceText) });
export type VoiceNextResult = z.infer<typeof VoiceNextResult>;

/** PUT /voice/audio/:key: the same answer when it was already there. */
export const VoiceSaved = z.object({ key: VoiceKey, saved: z.literal(true) });
export type VoiceSaved = z.infer<typeof VoiceSaved>;

/** POST /voice/failures/:key */
export const VoiceFailed = z.object({ key: VoiceKey, failures: z.int().nonnegative(), stopped: z.boolean() });
export type VoiceFailed = z.infer<typeof VoiceFailed>;

/** POST /recipes/:id/voice: the recordings of its steps, newest version first. */
export const RecipeVoices = z.object({ voices: z.array(z.object({ version: VoiceVersion, keys: z.array(VoiceKey) })) });
export type RecipeVoices = z.infer<typeof RecipeVoices>;
