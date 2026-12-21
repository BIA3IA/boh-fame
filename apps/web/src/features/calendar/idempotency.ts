import { useRef } from "react";
import { newIdempotencyKey } from "../../lib/api.ts";

/**
 * An Idempotency-Key per body: a retry of the same request reuses it, a different request
 * (another recipe, other people, the other form) gets a new one instead of a 422. `done()`
 * after a success, so adding the same thing again on purpose is a new request.
 */
export function useIdempotencyKey(): { keyFor: (body: unknown) => string; done: () => void } {
  const last = useRef<{ body: string; key: string } | null>(null);
  return {
    keyFor: (body) => {
      const json = JSON.stringify(body);
      if (last.current?.body !== json) last.current = { body: json, key: newIdempotencyKey() };
      return last.current.key;
    },
    done: () => {
      last.current = null;
    },
  };
}
