/**
 * Operation ids that survive a reload of the same tab (spec §21.5): the same
 * intent retried after a timeout or a refresh sends the same id, so the server
 * applies it once. A new intent gets a new id.
 */
const PREFIX = "bohfame.op.";

export function operationId(scope: string): string {
  try {
    const existing = window.sessionStorage.getItem(PREFIX + scope);
    if (existing) return existing;
    const id = crypto.randomUUID();
    window.sessionStorage.setItem(PREFIX + scope, id);
    return id;
  } catch {
    return crypto.randomUUID();
  }
}

/** The intent is done (success, or deliberately abandoned): the next one gets a fresh id. */
export function finishOperation(scope: string): void {
  try {
    window.sessionStorage.removeItem(PREFIX + scope);
  } catch {
    /* nothing to clean */
  }
}

/** Per-tab seed for Sorprendimi (spec §13.5). */
export function sessionSeed(): string {
  return operationId("surprise-seed");
}
