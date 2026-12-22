import Anthropic, { APIError } from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type { CaptionLanguage } from "@boh/domain";
import { CAPTION_AI_SYSTEM, CaptionModelOutput, captionPrompt, PAGE_AI_SYSTEM, pagePrompt, validateCaptionExtraction } from "../import/caption-ai.ts";
import type { AiFailure, AiProvider, CaptionAnswer, KeyCheck } from "./provider.ts";

/**
 * The model that reads captions and pages, only here. The cheapest current one: the person pays, and the
 * job is putting at most 12,000 characters in order (docs/algoritmi/chiavi-ai.md §5).
 */
export const CAPTION_AI_MODEL = "claude-haiku-5-5";

const BASE_URL = "https://api.anthropic.com";
const VERIFY_TIMEOUT_MS = 10_000;
/** It must end before the 60-second lease that starts when the AI is asked (AI_LEASE_MS in pipeline.ts), or another worker takes the item and the answer is lost. */
const EXTRACT_TIMEOUT_MS = 30_000;

export class AnthropicProvider implements AiProvider {
  readonly name = "anthropic";
  private readonly baseURL: string;

  /** `baseURL`: a fake server in the tests. */
  constructor(baseURL: string = BASE_URL) {
    this.baseURL = baseURL;
  }

  /** Every option is given: the SDK would fill the missing ones from the server's environment. */
  private client(apiKey: string): Anthropic {
    return new Anthropic({ apiKey, authToken: null, baseURL: this.baseURL, maxRetries: 0, logLevel: "off" });
  }

  async verify(key: string): Promise<KeyCheck> {
    try {
      await this.client(key).models.retrieve(CAPTION_AI_MODEL, undefined, { timeout: VERIFY_TIMEOUT_MS, signal: AbortSignal.timeout(VERIFY_TIMEOUT_MS) });
      return "ok";
    } catch (err) {
      const status = err instanceof APIError ? err.status : undefined;
      if (isRefusal(err)) return "refused";
      if (status === 404) return "no_model";
      return "unreachable";
    }
  }

  extractCaption(key: string, caption: string, language: CaptionLanguage | null): Promise<CaptionAnswer> {
    return this.extract(key, CAPTION_AI_SYSTEM, captionPrompt(caption, language));
  }

  extractPage(key: string, text: string, language: CaptionLanguage | null): Promise<CaptionAnswer> {
    return this.extract(key, PAGE_AI_SYSTEM, pagePrompt(text, language));
  }

  private async extract(key: string, system: string, content: string): Promise<CaptionAnswer> {
    try {
      const response = await this.client(key).messages.create(
        {
          model: CAPTION_AI_MODEL,
          max_tokens: 16_000,
          output_config: { effort: "low", format: zodOutputFormat(CaptionModelOutput) },
          system,
          messages: [{ role: "user", content }],
        },
        { timeout: EXTRACT_TIMEOUT_MS, signal: AbortSignal.timeout(EXTRACT_TIMEOUT_MS) },
      );
      // Read here and not by `messages.parse`: it throws on the broken text of a refusal, hiding why.
      if (response.stop_reason === "refusal") return { ok: false, reason: "declined" };
      const text = response.content.find((block) => block.type === "text")?.text ?? "";
      const extraction = response.stop_reason === "max_tokens" ? null : validateCaptionExtraction(parsed(text));
      return extraction ? { ok: true, extraction } : { ok: false, reason: "invalid" };
    } catch (err) {
      return { ok: false, reason: failureOf(err) };
    }
  }
}

function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** A 403 is about the key only when Anthropic itself says so: a proxy or a firewall in between answers 403 too. */
function isRefusal(err: unknown): boolean {
  return err instanceof APIError && (err.status === 401 || (err.status === 403 && err.type === "permission_error"));
}

function failureOf(err: unknown): AiFailure {
  // Anything else broke while the answer was arriving.
  if (!(err instanceof APIError)) return "unreachable";
  const { status } = err;
  // No status: timeout, abort or network.
  if (status === undefined || status >= 500) return "unreachable";
  if (isRefusal(err)) return "key_refused";
  if (status === 402 || err.type === "billing_error" || /credit balance|spend(ing)? limit/i.test(err.message)) return "no_credit";
  if (status === 429) return err.errorCode === "enforced_spend_limit_reached" ? "no_credit" : "rate_limited";
  return status === 408 || status === 403 ? "unreachable" : "invalid";
}
