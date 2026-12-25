import type { Context } from "hono";
import type { z } from "zod";
import { AppError, notFound, zodFieldErrors } from "./errors.ts";

const MAX_JSON_BYTES = 256 * 1024;

/** Parse and validate a JSON body: 400 when unreadable, 422 when semantically invalid (spec §20.1). */
export async function jsonBody<S extends z.ZodType>(c: Context, schema: S): Promise<z.infer<S>> {
  const type = c.req.header("content-type") ?? "";
  if (!type.toLowerCase().startsWith("application/json")) {
    throw new AppError(400, "BAD_REQUEST", "Il corpo della richiesta deve essere JSON.");
  }
  const text = await c.req.text();
  if (text.length > MAX_JSON_BYTES) throw new AppError(400, "BAD_REQUEST", "Richiesta troppo grande.");
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new AppError(400, "BAD_REQUEST", "Il corpo della richiesta non è JSON valido.");
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new AppError(422, "VALIDATION_FAILED", "Alcuni campi non sono validi.", { fieldErrors: zodFieldErrors(parsed.error) });
  }
  return parsed.data;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Malformed ids are answered like missing ones, so they reveal nothing. */
export const uuidParam = (c: Context, name: string): string => uuidOrMissing(c.req.param(name));

/** The same for an id in the query or in the body, where who asks must not tell a foreign one from a made-up one. */
export function uuidOrMissing(value: string | undefined): string {
  if (!value || !UUID_RE.test(value)) throw notFound();
  return value.toLowerCase();
}
