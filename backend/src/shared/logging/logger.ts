import pino, { type DestinationStream, type Logger as PinoLogger } from 'pino';
import { PINO_REDACT_PATHS, REDACTED, sanitizeLogValue } from './redact.js';

export const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

export type LogBindings = Record<string, unknown>;

export interface AppLogger {
  debug(message: string): void;
  debug(bindings: LogBindings, message: string): void;
  info(message: string): void;
  info(bindings: LogBindings, message: string): void;
  warn(message: string): void;
  warn(bindings: LogBindings, message: string): void;
  error(message: string): void;
  error(bindings: LogBindings, message: string): void;
  fatal(message: string): void;
  fatal(bindings: LogBindings, message: string): void;
  child(bindings: LogBindings): AppLogger;
}

export type CreateLoggerOptions = {
  readonly service?: string;
  readonly level?: LogLevel;
  readonly destination?: DestinationStream;
};

export function resolveLogLevel(
  rawLevel: string | undefined,
  fallback: LogLevel = 'info',
): LogLevel {
  if (rawLevel === undefined) {
    return fallback;
  }

  const normalized = rawLevel.trim().toLowerCase();
  if ((LOG_LEVELS as readonly string[]).includes(normalized)) {
    return normalized as LogLevel;
  }

  return fallback;
}

function wrapPinoLogger(instance: PinoLogger): AppLogger {
  const logWith =
    (method: 'debug' | 'info' | 'warn' | 'error' | 'fatal') =>
    (first: string | LogBindings, second?: string): void => {
      if (typeof first === 'string') {
        instance[method](first);
        return;
      }

      instance[method](first, second);
    };

  return {
    debug: logWith('debug'),
    info: logWith('info'),
    warn: logWith('warn'),
    error: logWith('error'),
    fatal: logWith('fatal'),
    child(bindings: LogBindings): AppLogger {
      const sanitized = sanitizeLogValue(bindings) as LogBindings;
      return wrapPinoLogger(instance.child(sanitized));
    },
  };
}

export function createLogger(options: CreateLoggerOptions = {}): AppLogger {
  const level = options.level ?? resolveLogLevel(process.env['LOG_LEVEL']);
  const base: LogBindings = options.service ? { service: options.service } : {};

  const pinoOptions: pino.LoggerOptions = {
    level,
    base,
    timestamp: pino.stdTimeFunctions.isoTime,
    formatters: {
      level(label) {
        return { level: label };
      },
    },
    redact: {
      paths: [...PINO_REDACT_PATHS],
      censor: REDACTED,
    },
    hooks: {
      logMethod(inputArgs, method) {
        const sanitizedArgs = inputArgs.map((arg) => sanitizeLogValue(arg));
        return method.apply(this, sanitizedArgs as Parameters<typeof method>);
      },
    },
  };

  const instance = options.destination ? pino(pinoOptions, options.destination) : pino(pinoOptions);
  return wrapPinoLogger(instance);
}

let cachedDefaultLogger: AppLogger | null = null;

function getDefaultLogger(): AppLogger {
  cachedDefaultLogger ??= createLogger();
  return cachedDefaultLogger;
}

function forwardDefaultLog(
  method: 'debug' | 'info' | 'warn' | 'error' | 'fatal',
  first: string | LogBindings,
  second?: string,
): void {
  const target = getDefaultLogger();
  if (typeof first === 'string') {
    target[method](first);
    return;
  }

  target[method](first, second ?? '');
}

export const defaultLogger: AppLogger = {
  debug(first: string | LogBindings, second?: string): void {
    forwardDefaultLog('debug', first, second);
  },
  info(first: string | LogBindings, second?: string): void {
    forwardDefaultLog('info', first, second);
  },
  warn(first: string | LogBindings, second?: string): void {
    forwardDefaultLog('warn', first, second);
  },
  error(first: string | LogBindings, second?: string): void {
    forwardDefaultLog('error', first, second);
  },
  fatal(first: string | LogBindings, second?: string): void {
    forwardDefaultLog('fatal', first, second);
  },
  child(bindings: LogBindings): AppLogger {
    return getDefaultLogger().child(bindings);
  },
};
