import type { AiKeyStatus } from "@boh/contracts";
import type { ReactNode } from "react";
import { useLocation } from "react-router";
import { ButtonLink } from "../../components/ui/Button.tsx";

/** The person's own AI key (docs/algoritmi/chiavi-ai.md): what other pages need to know of it. */

export const AI_KEY_HASH = "chiave-ai";

/** Refusals that Settings can put right; AI_UNAVAILABLE is not one of them. */
export const needsAiKey = (code: string | null | undefined) => code === "AI_KEY_REQUIRED" || code === "AI_KEY_REFUSED";

export const aiKeyWorks = (status: AiKeyStatus | undefined) => status?.available === true && status.key?.state === "ok";

/** Where the way to Settings was pressed, so that Settings can offer the way back. */
export type AiKeyFrom = { aiKeyFrom?: string };

export function AiKeyLink({ label, className = "fill-narrow", children = "Vai alle impostazioni" }: { label?: string; className?: string; children?: ReactNode }) {
  const { pathname, search } = useLocation();
  return (
    <ButtonLink to={`/impostazioni#${AI_KEY_HASH}`} state={{ aiKeyFrom: pathname + search } satisfies AiKeyFrom} variant="secondary" className={className} aria-label={label}>
      {children}
    </ButtonLink>
  );
}
