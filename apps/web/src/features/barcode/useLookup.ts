import type { BarcodeFood, BarcodeFoodPut, BarcodeLookup, BarcodeLookupRequest } from "@boh/contracts";
import { useMutation } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { api, ApiError } from "../../lib/api.ts";
import { usePreference } from "../../lib/preferences.ts";
import type { ScannedCode } from "./code.ts";

/** A code that was read, and what we know of it: null when we could not ask. */
export interface Scan {
  code: ScannedCode;
  lookup: BarcodeLookup | null;
}

/** With the store in use; one that is gone (404) must not stop a code from being read. */
async function withStore<T>(storeId: string | null, send: (store: { salesContextId?: string }) => Promise<T>): Promise<T> {
  if (!storeId) return send({});
  try {
    return await send({ salesContextId: storeId });
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return send({});
    throw err;
  }
}

/**
 * What a code is. It never fails: a code we can't ask about still lets you go on by hand. Only the
 * last one asked for is told. `store`: a list's own, instead of the one in use; null when it has none.
 */
export function useBarcodeLookup(onScan: (scan: Scan) => void, store?: string | null) {
  const [preferred] = usePreference("salesContextId");
  const storeId = store === undefined ? preferred : store;
  const last = useRef<ScannedCode | null>(null);
  // Whoever asked is gone: a late answer has nobody to tell.
  useEffect(
    () => () => {
      last.current = null;
    },
    [],
  );
  const lookup = useMutation({
    // Without a connection it fails at once, instead of waiting for it and answering much later.
    networkMode: "always",
    mutationFn: async (code: ScannedCode): Promise<Scan> => {
      try {
        const lookup = await withStore(storeId, (store) => api<BarcodeLookup>("/barcode-lookups", { method: "POST", body: { code: code.gtin, ...store } satisfies BarcodeLookupRequest }));
        return { code, lookup };
      } catch {
        return { code, lookup: null };
      }
    },
    onSuccess: (scan) => {
      if (last.current === scan.code) onScan(scan);
    },
  });
  return {
    pending: lookup.isPending ? last.current : null,
    ask: (code: ScannedCode) => {
      last.current = code;
      lookup.mutate(code);
    },
    forget: () => {
      last.current = null;
    },
  };
}

/** Keeps the choice for the next time, for this person only (codice-a-barre.md §4). */
export function useRememberFood() {
  const [storeId] = usePreference("salesContextId");
  return useMutation({
    mutationFn: ({ code, ...choice }: Omit<BarcodeFoodPut, "code" | "format" | "salesContextId"> & { code: ScannedCode }) =>
      withStore(storeId, (store) => api<BarcodeFood>("/barcode-foods", { method: "PUT", body: { code: code.gtin, ...choice, ...store } })),
  });
}
