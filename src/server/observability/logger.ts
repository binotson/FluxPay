/**
 * Minimal structured JSON logger with secret redaction.
 * One JSON object per line on stdout/stderr — compatible with any log drain.
 */

type Level = "debug" | "info" | "warn" | "error";
const LEVELS: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };

const SENSITIVE_KEY =
  /pass(word)?|secret|token|authorization|cookie|private_?key|api_?key|pin|cvv|card_?number|otp|signature/i;

const MAX_DEPTH = 6;

export function redact(value: unknown, depth = 0): unknown {
  if (depth > MAX_DEPTH) return "[truncated]";
  if (value === null || value === undefined) return value;
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Error) return serializeError(value, depth);
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SENSITIVE_KEY.test(k) ? "[redacted]" : redact(v, depth + 1);
    }
    return out;
  }
  return value;
}

/**
 * Errors keep their diagnostic fields (Postgres code, constraint, routine) and
 * cause chain, but never query parameters: Drizzle appends "params: …" to its
 * messages, and those can contain personal data.
 */
function stripParams(message: string): string {
  const i = message.indexOf("\nparams:");
  return i >= 0 ? `${message.slice(0, i)} [params redacted]` : message;
}

function serializeError(err: Error, depth: number): Record<string, unknown> {
  const e = err as Error & Record<string, unknown>;
  const out: Record<string, unknown> = { name: err.name, message: stripParams(err.message) };
  for (const k of ["code", "constraint", "routine", "severity", "kind", "status"]) {
    if (typeof e[k] === "string" || typeof e[k] === "number") out[k] = e[k];
  }
  if (err.stack) out.stack = stripParams(err.stack).split("\n").slice(0, 8).join("\n");
  if (e.cause !== undefined && depth < MAX_DEPTH) out.cause = redact(e.cause, depth + 1);
  return out;
}

function threshold(): number {
  const lvl = (process.env.LOG_LEVEL as Level | undefined) ?? "info";
  return LEVELS[lvl] ?? LEVELS.info;
}

/**
 * Wall-clock timestamp derived from the performance clock. Next.js (Cache
 * Components) treats `new Date()` during prerendering as an unstable value,
 * but `performance.now()` is the sanctioned telemetry clock, so logging from
 * inside a Server Component never triggers a prerender error.
 */
function timestamp(): string {
  return new Date(performance.timeOrigin + performance.now()).toISOString();
}

function write(level: Level, msg: string, context: Record<string, unknown>) {
  if (LEVELS[level] < threshold()) return;
  const line = JSON.stringify({
    level,
    time: timestamp(),
    msg,
    ...(redact(context) as Record<string, unknown>),
  });
  if (level === "error" || level === "warn") process.stderr.write(line + "\n");
  else process.stdout.write(line + "\n");
}

export interface Logger {
  debug(msg: string, ctx?: Record<string, unknown>): void;
  info(msg: string, ctx?: Record<string, unknown>): void;
  warn(msg: string, ctx?: Record<string, unknown>): void;
  error(msg: string, ctx?: Record<string, unknown>): void;
  child(bindings: Record<string, unknown>): Logger;
}

export function createLogger(bindings: Record<string, unknown> = {}): Logger {
  return {
    debug: (m, c = {}) => write("debug", m, { ...bindings, ...c }),
    info: (m, c = {}) => write("info", m, { ...bindings, ...c }),
    warn: (m, c = {}) => write("warn", m, { ...bindings, ...c }),
    error: (m, c = {}) => write("error", m, { ...bindings, ...c }),
    child: (b) => createLogger({ ...bindings, ...b }),
  };
}

export const logger = createLogger({ service: "fluxpay" });
