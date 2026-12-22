import { z } from "zod";

/** Personal AI keys (docs/algoritmi/chiavi-ai.md): each account's own, for the TikTok imports. */

/** Who the key is from. One for now. */
export const AiProviderName = z.enum(["anthropic"]);
export type AiProviderName = z.infer<typeof AiProviderName>;

/**
 * `refused`: the provider refused it after it was saved. `unreadable`: the server can no longer
 * decrypt it (its secret changed), so it has to be typed again.
 */
export const AiKeyState = z.enum(["ok", "refused", "unreadable"]);
export type AiKeyState = z.infer<typeof AiKeyState>;

/** All the API ever says about a saved key. */
export const AiKeyInfo = z.object({
  provider: AiProviderName,
  last4: z.string().length(4),
  savedAt: z.iso.datetime(),
  state: AiKeyState,
});
export type AiKeyInfo = z.infer<typeof AiKeyInfo>;

export const AiKeyStatus = z.object({
  /** false: this server cannot keep keys (no AI_KEYS_SECRET), so there is no TikTok import. */
  available: z.boolean(),
  key: AiKeyInfo.nullable(),
});
export type AiKeyStatus = z.infer<typeof AiKeyStatus>;

/** Messages never repeat what was typed. */
export const AiKeyPut = z.strictObject({
  provider: AiProviderName,
  key: z
    .string("Incolla la chiave.")
    .trim()
    .min(20, "Questa chiave è troppo corta: incollala tutta.")
    .max(300, "Questa chiave è troppo lunga: incolla solo la chiave.")
    .regex(/^[\x21-\x7e]*$/, "La chiave non contiene spazi né accenti: incolla solo la chiave."),
});
export type AiKeyPut = z.infer<typeof AiKeyPut>;
