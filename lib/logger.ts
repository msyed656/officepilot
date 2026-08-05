/**
 * Minimal structured logger.
 *
 * Deliberately dependency-free for Phase 1. It emits one JSON object per line
 * in production (parseable by any log aggregator) and something readable in
 * development. The call signature intentionally matches pino's
 * `log(context, message)` shape, so swapping in pino later is an import
 * change rather than a rewrite of every call site.
 */

type LogLevel = "debug" | "info" | "warn" | "error";

type LogContext = Record<string, unknown>;

const LEVEL_ORDER: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

const minLevel: LogLevel =
  process.env.NODE_ENV === "production" ? "info" : "debug";

function emit(level: LogLevel, context: LogContext, message: string) {
  if (LEVEL_ORDER[level] < LEVEL_ORDER[minLevel]) return;

  const record = {
    level,
    time: new Date().toISOString(),
    msg: message,
    ...context,
  };

  const line =
    process.env.NODE_ENV === "production"
      ? JSON.stringify(record)
      : `[${level.toUpperCase()}] ${message}${
          Object.keys(context).length ? ` ${JSON.stringify(context)}` : ""
        }`;

  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
}

/** Accepts `(message)` or `(context, message)`. */
function makeLevel(level: LogLevel) {
  return (contextOrMessage: LogContext | string, maybeMessage?: string) => {
    if (typeof contextOrMessage === "string") {
      emit(level, {}, contextOrMessage);
    } else {
      emit(level, contextOrMessage, maybeMessage ?? "");
    }
  };
}

export const logger = {
  debug: makeLevel("debug"),
  info: makeLevel("info"),
  warn: makeLevel("warn"),
  error: makeLevel("error"),
};
