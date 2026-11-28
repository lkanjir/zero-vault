import type { ErrorRequestHandler } from 'express';
import { AppError } from '../errors/api/app-error.js';
import { getErrorDefinition } from '../errors/api/error-catalog.js';
import type { ErrorResponse } from '../errors/api/error-response.js';
import { RateLimitStoreUnavailableError } from '../errors/http/rate-limit-store-unavailable-error.js';
import { StorageError } from '../errors/storage/storage-error.js';
import { defaultLogger, type AppLogger } from '../logging/logger.js';

export function createErrorHandler(logger: AppLogger = defaultLogger): ErrorRequestHandler {
  return (error: unknown, req, res, next) => {
    if (res.headersSent) {
      next(error);
      return;
    }

    const appError = normalizeError(error);
    const definition = getErrorDefinition(appError.code);

    if (definition.status >= 500) {
      logger.error(
        {
          requestId: req.id,
          method: req.method,
          path: req.path,
          status: definition.status,
          code: appError.code,
          context: appError.options.context,
          error: appError.options.cause ?? error,
        },
        'HTTP request failed',
      );
    }

    for (const [name, value] of Object.entries(definition.headers ?? {})) {
      res.setHeader(name, value);
    }

    const response = {
      code: appError.code,
      message: definition.message,
      requestId: req.id,
      ...(appError.options.details !== undefined ? { details: appError.options.details } : {}),
    } as const satisfies ErrorResponse;

    res.status(definition.status).json(response);
  };
}

export const errorHandler: ErrorRequestHandler = createErrorHandler();

function normalizeError(error: unknown): AppError {
  if (isBodyParserError(error, 'entity.parse.failed', 400)) {
    return new AppError('invalid_json', { cause: error });
  }

  if (isBodyParserError(error, 'entity.too.large', 413)) {
    return new AppError('request_body_too_large', { cause: error });
  }

  if (error instanceof AppError) {
    return error;
  }

  if (error instanceof StorageError) {
    return new AppError('storage_unavailable', {
      cause: error,
      context: {
        storageOperation: error.context.operation,
        ...(error.context.objectKey !== undefined ? { objectKey: error.context.objectKey } : {}),
      },
    });
  }

  const rateLimitStoreError = findRateLimitStoreUnavailableError(error);
  if (rateLimitStoreError !== null) {
    return new AppError('service_unavailable', {
      cause: rateLimitStoreError.cause ?? rateLimitStoreError,
      context: {
        rateLimiter: rateLimitStoreError.limiterIdentifier,
      },
    });
  }

  return new AppError('internal_server_error', { cause: error });
}

function findRateLimitStoreUnavailableError(error: unknown): RateLimitStoreUnavailableError | null {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current !== null && current !== undefined; depth += 1) {
    if (current instanceof RateLimitStoreUnavailableError) {
      return current;
    }

    current = current instanceof Error ? current.cause : null;
  }

  return null;
}

function isBodyParserError(error: unknown, type: string, status: number): boolean {
  return (
    error instanceof Error &&
    'type' in error &&
    error.type === type &&
    'status' in error &&
    error.status === status
  );
}
