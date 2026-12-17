type Level = "debug" | "info" | "warn" | "error";
const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };

/** Structured JSON logs. Callers pass only non-private fields. */
export function createLogger(min: Level) {
  const write = (level: Level, msg: string, fields: Record<string, unknown> = {}) => {
    if (ORDER[level] < ORDER[min]) return;
    const line = JSON.stringify({ t: new Date().toISOString(), level, msg, ...fields });
    (level === "error" || level === "warn" ? process.stderr : process.stdout).write(`${line}\n`);
  };
  return {
    debug: (m: string, f?: Record<string, unknown>) => write("debug", m, f),
    info: (m: string, f?: Record<string, unknown>) => write("info", m, f),
    warn: (m: string, f?: Record<string, unknown>) => write("warn", m, f),
    error: (m: string, f?: Record<string, unknown>) => write("error", m, f),
  };
}

export type Logger = ReturnType<typeof createLogger>;

/**
 * Loggable description of an unexpected error. Database errors carry the
 * failed SQL and its bound parameters in their message (recipe text, notes,
 * emails, ids): only the class, the SQLSTATE code and the constraint/table are
 * kept. Other errors keep their message, cut before any "params:" tail.
 */
export function errorFields(err: unknown): Record<string, string> {
  if (!(err instanceof Error)) return { error: "non-error thrown" };
  const cause = (err as { cause?: unknown }).cause as { code?: unknown; constraint_name?: unknown; table_name?: unknown } | undefined;
  const pg = cause && typeof cause === "object" && typeof cause.code === "string" ? cause : (err as { code?: unknown; constraint_name?: unknown; table_name?: unknown });
  if (typeof pg.code === "string" && /^[0-9A-Z]{5}$/.test(pg.code)) {
    const out: Record<string, string> = { error: err.name, dbCode: pg.code };
    if (typeof pg.constraint_name === "string") out.constraint = pg.constraint_name;
    if (typeof pg.table_name === "string") out.table = pg.table_name;
    return out;
  }
  if (/^Failed query:/.test(err.message)) return { error: err.name };
  return { error: err.name, message: err.message.split(/\nparams:/)[0]!.slice(0, 300) };
}
