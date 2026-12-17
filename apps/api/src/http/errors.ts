import type { ErrorCode } from "@boh/contracts";
import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { z } from "zod";

type ErrorExtra = { fieldErrors?: Record<string, string[]>; currentVersion?: number; retryable?: boolean; details?: Record<string, unknown> };

export class AppError extends Error {
  readonly status: ContentfulStatusCode;
  readonly code: ErrorCode;
  readonly extra: ErrorExtra;
  constructor(status: ContentfulStatusCode, code: ErrorCode, message: string, extra: ErrorExtra = {}) {
    super(message);
    this.name = "AppError";
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

export const notFound = () =>
  new AppError(404, "NOT_FOUND", "Non abbiamo trovato quello che cercavi, oppure non è tuo.");

export const versionConflict = (currentVersion: number) =>
  new AppError(409, "VERSION_CONFLICT", "I dati sono stati aggiornati nel frattempo. Ricarica le modifiche prima di salvare.", {
    currentVersion,
    retryable: true,
  });

export function errorBody(c: Context, err: AppError) {
  return {
    error: {
      code: err.code,
      message: err.message,
      fieldErrors: err.extra.fieldErrors ?? {},
      ...(err.extra.currentVersion !== undefined ? { currentVersion: err.extra.currentVersion } : {}),
      ...(err.extra.details ? { details: err.extra.details } : {}),
      retryable: err.extra.retryable ?? false,
      requestId: c.get("requestId") ?? "unknown",
    },
  };
}

export function zodFieldErrors(error: z.ZodError): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const issue of error.issues) {
    const key = issue.path.length ? issue.path.join(".") : "_";
    (out[key] ??= []).push(issue.message);
  }
  return out;
}
