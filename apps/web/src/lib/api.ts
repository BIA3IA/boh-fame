import type { ApiError as ApiErrorBody, ErrorCode } from "@boh/contracts";

/** Error raised for any non-2xx answer, carrying the server's envelope (spec §20.1). */
export class ApiError extends Error {
  readonly status: number;
  readonly code: ErrorCode | "NETWORK";
  readonly fieldErrors: Record<string, string[]>;
  readonly currentVersion: number | undefined;
  readonly retryable: boolean;
  /** Machine-readable extras of some errors (QUOTE_CHANGED carries the new quote). */
  readonly details: Record<string, unknown>;
  constructor(
    status: number,
    code: ErrorCode | "NETWORK",
    message: string,
    fieldErrors: Record<string, string[]> = {},
    currentVersion?: number,
    retryable = false,
    details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.fieldErrors = fieldErrors;
    this.currentVersion = currentVersion;
    this.retryable = retryable;
    this.details = details;
  }
}

const NETWORK_MESSAGE = "Non riusciamo a raggiungere il servizio. Controlla la connessione e riprova.";

export async function api<T>(
  path: string,
  init: { method?: string; body?: unknown; signal?: AbortSignal; idempotencyKey?: string } = {},
): Promise<T> {
  const headers: Record<string, string> = { accept: "application/json" };
  if (init.body !== undefined) headers["content-type"] = "application/json";
  if (init.idempotencyKey) headers["idempotency-key"] = init.idempotencyKey;
  let res: Response;
  try {
    res = await fetch(`/api/v1${path}`, {
      method: init.method ?? "GET",
      headers,
      credentials: "same-origin",
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: init.signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") throw err;
    throw new ApiError(0, "NETWORK", NETWORK_MESSAGE, {}, undefined, true);
  }
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    // A proxy or gateway answered with something that is not our JSON.
  }
  if (!res.ok) {
    const body = (data as ApiErrorBody | null)?.error;
    if (body) throw new ApiError(res.status, body.code, body.message, body.fieldErrors ?? {}, body.currentVersion, body.retryable, body.details ?? {});
    throw new ApiError(res.status, res.status >= 500 ? "DEPENDENCY_UNAVAILABLE" : "BAD_REQUEST", NETWORK_MESSAGE, {}, undefined, res.status >= 500);
  }
  return data as T;
}

/** Fresh key per user intent; retries of the same intent reuse it (spec §21.5). */
export const newIdempotencyKey = () => crypto.randomUUID();
