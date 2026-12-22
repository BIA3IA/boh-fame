import type { AiProviderName, CaptionRecipeExtraction } from "@boh/contracts";
import type { CaptionLanguage } from "@boh/domain";

/** Why the AI did not read a caption or a page (docs/algoritmi/chiavi-ai.md §5). The only thing logs may say. */
export type AiFailure = "key_refused" | "no_credit" | "rate_limited" | "unreachable" | "declined" | "invalid";

export type CaptionAnswer = { ok: true; extraction: CaptionRecipeExtraction } | { ok: false; reason: AiFailure };

/** `no_model`: the key is good but may not use the model we need. */
export type KeyCheck = "ok" | "refused" | "no_model" | "unreachable";

/**
 * One AI provider. The key is always the caller's argument: an implementation keeps none, never
 * throws and never logs what the provider answered.
 */
export interface AiProvider {
  readonly name: AiProviderName;
  /** Tries the key without spending anything. */
  verify(key: string): Promise<KeyCheck>;
  extractCaption(key: string, caption: string, language: CaptionLanguage | null): Promise<CaptionAnswer>;
  /** The visible text of a page without a structured recipe (docs/algoritmi/import.md §3.2). */
  extractPage(key: string, text: string, language: CaptionLanguage | null): Promise<CaptionAnswer>;
}
