import { type RefObject, useEffect } from "react";
import { useLocation } from "react-router";

/**
 * A link to one panel of Settings (`#allergie`, `#chiave-ai`). The panels fill in once they know
 * who is there: too late for the router's own scroll to the hash, so it is done again when `ready`.
 */
export function useArrival(ref: RefObject<HTMLElement | null>, id: string, ready: boolean) {
  const { hash } = useLocation();
  useEffect(() => {
    if (ready && hash === `#${id}`) ref.current?.scrollIntoView?.({ block: "start" });
  }, [ref, id, hash, ready]);
}
